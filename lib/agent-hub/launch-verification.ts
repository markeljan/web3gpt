import type { Address, Hash, Hex } from "viem"
import { decodeEventLog, decodeFunctionData, isAddressEqual } from "viem"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { NO_AGENT } from "@/lib/agent-hub/config"
import { predictLaunchAddress } from "@/lib/agent-hub/launch-address"
import type { VerifiedWalletDeployment } from "@/lib/solidity/wallet-deployment"
import { WalletDeploymentMismatchError } from "@/lib/solidity/wallet-deployment"

/**
 * Checks a launch through the W3GPT Agent Hub against the chain, the same way
 * `verifyWalletDeployment` checks a plain deployment.
 *
 * A hub launch is a call, not a contract creation, so the receipt carries no
 * contract address. What is recorded must still come from the chain alone:
 *
 *  1. the transaction succeeded and was sent to the hub;
 *  2. it called `launch`, and the init code it passed starts with the bytecode
 *     this server compiled (the rest is the constructor arguments);
 *  3. the hub itself logged the launch, for the wallet that sent the
 *     transaction, at the address CREATE2 gives for that wallet, salt and init
 *     code.
 *
 * Only a direct call from the user's wallet is accepted. A launch relayed
 * through a smart account is real on-chain, but its calldata is not the hub
 * call, so it cannot be matched to an artifact here.
 */

export type HubLaunchEvidence = {
  receipt: {
    logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[]
    status: "success" | "reverted"
    transactionHash: Hash
  }
  transaction: { from: Address; input: Hex; to: Address | null }
}

export type VerifiedHubLaunch = VerifiedWalletDeployment & {
  /** The agent the launch is attributed to, as a decimal string, or null for none. */
  agentId: string | null
  launchId: string
}

const decodeLaunchCall = (input: Hex) => {
  try {
    const call = decodeFunctionData({ abi: agentHubAbi, data: input })
    return call.functionName === "launch" ? call.args : null
  } catch {
    return null
  }
}

/** The `Launched` events `hubAddress` emitted in this receipt. Logs from other contracts are ignored. */
export const findLaunchedEvents = (logs: HubLaunchEvidence["receipt"]["logs"], hubAddress: Address) =>
  logs.flatMap((log) => {
    if (!isAddressEqual(log.address, hubAddress)) {
      return []
    }
    try {
      const event = decodeEventLog({
        abi: agentHubAbi,
        data: log.data,
        eventName: "Launched",
        topics: log.topics as [Hex, ...Hex[]],
      })
      return [event.args]
    } catch {
      return []
    }
  })

export function verifyHubLaunch(
  { receipt, transaction }: HubLaunchEvidence,
  {
    artifactBytecode,
    claimedContractAddress,
    hubAddress,
  }: { artifactBytecode: Hash; claimedContractAddress?: string; hubAddress: Address }
): VerifiedHubLaunch {
  if (receipt.status !== "success") {
    throw new WalletDeploymentMismatchError("Launch transaction reverted")
  }
  if (!(transaction.to && isAddressEqual(transaction.to, hubAddress))) {
    throw new WalletDeploymentMismatchError("Transaction was not sent to the W3GPT Agent Hub")
  }

  const call = decodeLaunchCall(transaction.input)
  if (!call) {
    throw new WalletDeploymentMismatchError("Transaction did not call launch on the W3GPT Agent Hub")
  }
  const [agentId, salt, initCode] = call
  const bytecode = artifactBytecode.toLowerCase()
  if (!initCode.toLowerCase().startsWith(bytecode)) {
    throw new WalletDeploymentMismatchError("Transaction did not deploy the compiled contract")
  }

  const expectedAddress = predictLaunchAddress({ hubAddress, initCode, launcher: transaction.from, salt })
  const launched = findLaunchedEvents(receipt.logs, hubAddress).find(
    (event) => isAddressEqual(event.launcher, transaction.from) && isAddressEqual(event.deployed, expectedAddress)
  )
  if (!launched?.viaFactory) {
    throw new WalletDeploymentMismatchError("The W3GPT Agent Hub did not record this launch")
  }

  if (claimedContractAddress && claimedContractAddress.toLowerCase() !== launched.deployed.toLowerCase()) {
    throw new WalletDeploymentMismatchError("Contract address does not match the launch")
  }

  return {
    agentId: agentId === NO_AGENT ? null : agentId.toString(),
    contractAddress: launched.deployed,
    deployerAddress: transaction.from,
    encodedConstructorArgs: initCode.toLowerCase().slice(bytecode.length),
    launchId: launched.launchId.toString(),
  }
}
