import type { Abi, Account, Address, Chain, Hash, Hex, PublicActions, Transport, WalletClient } from "viem"
import { encodeDeployData, toHex } from "viem"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { NO_AGENT } from "@/lib/agent-hub/config"
import { predictLaunchAddress } from "@/lib/agent-hub/launch-address"

// The transactions a wallet sends to deploy a contract, with or without the
// W3GPT Agent Hub. Kept apart from the React hook that calls it
// (lib/hooks/use-wallet-deploy.ts) so the exact calls can be run against a test
// chain: test/metis-wallet-launch.test.ts drives them end to end.

/**
 * How to deploy on a chain where the hub is live, as decided by
 * `/api/wallet-deploy/prepare`. `factory`: the hub creates the contract and
 * records the launch in one transaction. `direct`: an ordinary deployment,
 * which the wallet then records in the hub with a second transaction.
 */
export type AgentHubPlan = {
  address: Address
  /** The chat agent's on-chain id, or null when the launch is not attributed to an agent. */
  agentId: string | null
  launchPath: "direct" | "factory"
}

/** A wallet client that can also read its chain (`walletClient.extend(publicActions)`). */
export type LaunchClient = WalletClient<Transport, Chain, Account> & PublicActions<Transport, Chain, Account>

const randomSalt = (): Hex => toHex(crypto.getRandomValues(new Uint8Array(32)))

/**
 * The agent to credit and the fee it charges, read from the hub just before
 * sending: `launch` and `recordLaunch` require exactly the fee. An agent the
 * hub does not list is not credited, so a stale link can never make the launch
 * revert.
 */
export const resolveHubAgent = async (client: LaunchClient, plan: AgentHubPlan) => {
  if (!plan.agentId) {
    return { fee: 0n, onchainAgentId: NO_AGENT }
  }
  const onchainAgentId = BigInt(plan.agentId)
  const agent = await client.readContract({
    abi: agentHubAbi,
    address: plan.address,
    args: [onchainAgentId],
    functionName: "getAgent",
  })
  return agent.listed ? { fee: agent.launchFee, onchainAgentId } : { fee: 0n, onchainAgentId: NO_AGENT }
}

/** Sends the creating transaction. With the hub's factory the address is known before the receipt. */
export const sendDeployment = async (
  client: LaunchClient,
  {
    abi,
    account,
    args,
    bytecode,
    plan,
    salt = randomSalt(),
  }: { abi: Abi; account: Address; args: unknown[]; bytecode: Hex; plan: AgentHubPlan | null; salt?: Hex }
): Promise<{ deployHash: Hash; expectedAddress?: Address }> => {
  if (plan?.launchPath !== "factory") {
    return { deployHash: await client.deployContract({ abi, account, args, bytecode, value: 0n }) }
  }
  const { fee, onchainAgentId } = await resolveHubAgent(client, plan)
  const initCode = encodeDeployData({ abi, args, bytecode })
  const deployHash = await client.writeContract({
    abi: agentHubAbi,
    account,
    address: plan.address,
    args: [onchainAgentId, salt, initCode],
    functionName: "launch",
    value: fee,
  })
  return {
    deployHash,
    expectedAddress: predictLaunchAddress({ hubAddress: plan.address, initCode, launcher: account, salt }),
  }
}

/**
 * Records a direct deployment in the hub: the second transaction of the
 * `direct` path. The hub works the contract's address out from the wallet and
 * the nonce of the deploying transaction, so only the wallet that deployed a
 * contract can record it. Throws when the transaction is declined or reverts.
 */
export const recordDirectLaunch = async (
  client: LaunchClient,
  { account, deployHash, plan }: { account: Address; deployHash: Hash; plan: AgentHubPlan }
): Promise<Hash> => {
  const [{ nonce }, { fee, onchainAgentId }] = await Promise.all([
    client.getTransaction({ hash: deployHash }),
    resolveHubAgent(client, plan),
  ])
  const recordHash = await client.writeContract({
    abi: agentHubAbi,
    account,
    address: plan.address,
    args: [onchainAgentId, BigInt(nonce)],
    functionName: "recordLaunch",
    value: fee,
  })
  const receipt = await client.waitForTransactionReceipt({ hash: recordHash })
  if (receipt.status !== "success") {
    throw new Error("The transaction reverted")
  }
  return recordHash
}
