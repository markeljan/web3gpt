import { beforeEach, describe, expect, mock, test } from "bun:test"
import type { Abi, Address, Chain, Hex } from "viem"
import {
  createWalletClient,
  custom,
  encodeAbiParameters,
  encodeDeployData,
  encodeFunctionData,
  getAddress,
  parseEther,
  publicActions,
} from "viem"
import { metis, polygonAmoy } from "viem/chains"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { CANONICAL_AGENT_HUBS } from "@/lib/agent-hub/config"
import type { AgentHubPlan, LaunchClient } from "@/lib/agent-hub/wallet-launch"
import { recordDirectLaunch, sendDeployment } from "@/lib/agent-hub/wallet-launch"
import { FakeRedis } from "@/test/helpers/fake-redis"
import { MetisChain } from "@/test/helpers/metis-chain"

// A wallet deployment on Metis from compile to record, with nothing skipped:
// the real prepare route compiles the contract (for Metis's EVM), the wallet's
// transactions are built by the same code the browser runs
// (lib/agent-hub/wallet-launch.ts) and executed on a Metis-like chain with the
// committed hub build, and the real finalize route reads them back.

const HUB = CANONICAL_AGENT_HUBS[metis.id]
const account = (label: string): Address => getAddress(`0x${label.padStart(40, "0")}`)
const FUNDER = account("f00d")
const ALICE = account("a11ce")
const BOB = account("b0b")
const CAROL = account("ca201")
const ONE = 10n ** 18n
const FEE = parseEther("0.05")
const CID = "bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"

const TOKEN_SOURCE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract MetisToken {
    string public name;
    string public symbol;
    uint256 public totalSupply;
    address public immutable owner;
    mapping(address => uint256) public balanceOf;

    event Transfer(address indexed from, address indexed to, uint256 value);

    constructor(string memory name_, string memory symbol_, uint256 supply, address owner_) {
        name = name_;
        symbol = symbol_;
        owner = owner_;
        totalSupply = supply;
        balanceOf[owner_] = supply;
        emit Transfer(address(0), owner_, supply);
    }

    function transfer(address to, uint256 value) external returns (bool) {
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }
}
`

const OWNED_SOURCE = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

contract Owned {
    address public owner;
    string public note;

    constructor(string memory note_) {
        owner = msg.sender;
        note = note_;
    }
}
`

const redis = new FakeRedis()
const chains = new Map<number, MetisChain>()

mock.module("server-only", () => ({}))
mock.module("@/lib/redis", () => ({ redis }))
mock.module("@/lib/auth", () => ({ getSession: () => Promise.resolve(null) }))
mock.module("@vercel/analytics/server", () => ({ track: () => Promise.resolve() }))
mock.module("@/lib/data/ipfs", () => ({
  IPFS_UPLOAD_TIMEOUT_MS: 30_000,
  ipfsUploadDir: () => Promise.resolve(CID),
  ipfsUploadFile: () => Promise.resolve(CID),
}))
mock.module("@/lib/solidity/deployment-transport", () => ({
  getDeploymentRpcUrls: () => [],
  getDeploymentTransport: (chain: Chain) =>
    custom(
      {
        request: (request: { method: string; params?: unknown }) => {
          const target = chains.get(chain.id)
          if (!target) {
            throw new Error(`chain ${chain.id} is unreachable`)
          }
          return target.request(request)
        },
      },
      { retryCount: 0 }
    ),
}))

const { resetAgentHubLiveCache } = await import("@/lib/agent-hub/client")
const { getPlatform } = await import("@/lib/agent-hub/platform")
const { getChainById } = await import("@/lib/config")
const { storeOnchainAgentLink } = await import("@/lib/data/onchain-agents")
const { POST: draftRoute } = await import("@/app/api/metis/agents/draft/route")
const { POST: claimRoute } = await import("@/app/api/metis/agents/claim/route")
const { POST: prepareRoute } = await import("@/app/api/wallet-deploy/prepare/route")
const { POST: finalizeRoute } = await import("@/app/api/wallet-deploy/finalize/route")

type Json = Record<string, unknown>
type Prepared = {
  abi: Abi
  agentHub: AgentHubPlan | null
  artifactId: string
  bytecode: Hex
  compilerVersion: string
  evmVersion: string | null
  standardJsonInput: string
}

let requests = 0
const post = async (route: (request: Request) => Promise<Response>, body: unknown) => {
  requests += 1
  const response = await route(
    new Request("https://w3gpt.ai/api/test", {
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        "x-real-ip": `10.1.${Math.floor(requests / 250)}.${requests % 250}`,
      },
      method: "POST",
    })
  )
  return { body: (await response.json()) as Json, status: response.status }
}

const prepare = async (body: Json): Promise<Prepared> => {
  const prepared = await post(prepareRoute, body)
  if (prepared.status !== 200) {
    throw new Error(`prepare failed: ${JSON.stringify(prepared.body)}`)
  }
  return prepared.body as unknown as Prepared
}

const startChain = async ({ deployHub = true }: { deployHub?: boolean } = {}): Promise<MetisChain> => {
  const chain = await MetisChain.create(metis.id)
  await Promise.all([FUNDER, ALICE, BOB, CAROL].map((address) => chain.evm.fund(address, 1000n * ONE)))
  await chain.installHubPrerequisites(HUB, FUNDER)
  if (deployHub) {
    await chain.deployHub(HUB, FUNDER)
  }
  chains.set(metis.id, chain)
  return chain
}

/** The connected wallet as the browser has it: a wallet client that can read, on the app's Metis chain. */
const walletFor = (chain: MetisChain, address: Address): LaunchClient => {
  const viemChain = getChainById(metis.id)
  if (!viemChain) {
    throw new Error("Metis Andromeda is not a supported chain")
  }
  return createWalletClient({
    account: address,
    chain: viemChain,
    transport: custom({ request: chain.request }, { retryCount: 0 }),
  }).extend(publicActions) as LaunchClient
}

/** Publishes an agent owned by `owner` through the real flow and returns its ids. */
const publishAgent = async (chain: MetisChain, owner: Address, fee: bigint) => {
  const draft = await post(draftRoute, {
    chainId: metis.id,
    description: "Writes tokens for Metis",
    instructions: "You write small, safe token contracts for Metis Andromeda.",
    name: "Token Smith",
    ownerAddress: owner,
  })
  const agentId = draft.body.agentId as string
  const registered = await chain.transact({
    data: encodeFunctionData({
      abi: agentHubAbi,
      args: [draft.body.agentUri as string, fee],
      functionName: "registerAgent",
    }),
    from: owner,
    to: HUB.address,
  })
  const claim = await post(claimRoute, { agentId, chainId: metis.id, txHash: registered.hash })
  expect(claim.status).toBe(200)
  return { agentId, onchainAgentId: claim.body.onchainAgentId as string }
}

const hubAgent = (wallet: LaunchClient, onchainAgentId: bigint) =>
  wallet.readContract({ abi: agentHubAbi, address: HUB.address, args: [onchainAgentId], functionName: "getAgent" })

const TOKEN_ARGS = ["Metis Token", "MTK", 1_000_000n * ONE, BOB] as const

beforeEach(() => {
  redis.clear()
  chains.clear()
  resetAgentHubLiveCache()
})

describe("launching through the hub's factory", () => {
  test("one transaction deploys the contract, credits the agent and is recorded from the chain", async () => {
    const chain = await startChain()
    const { agentId } = await publishAgent(chain, ALICE, FEE)
    const wallet = walletFor(chain, BOB)

    // 1. Compile for Metis. The constructor never reads its caller, so the factory may create it.
    const prepared = await prepare({
      agentId,
      chainId: metis.id,
      contractName: "MetisToken",
      sourceCode: TOKEN_SOURCE,
    })
    expect(prepared.agentHub).toEqual({ address: HUB.address, agentId: "0", launchPath: "factory" })
    expect(prepared.evmVersion).toBe("shanghai")
    expect(JSON.parse(prepared.standardJsonInput).settings.evmVersion).toBe("shanghai")

    // 2. The wallet sends what the browser would send.
    const bobBefore = await chain.evm.balanceOf(BOB)
    const { deployHash, expectedAddress } = await sendDeployment(wallet, {
      abi: prepared.abi,
      account: BOB,
      args: [...TOKEN_ARGS],
      bytecode: prepared.bytecode,
      plan: prepared.agentHub,
    })
    const receipt = await wallet.waitForTransactionReceipt({ hash: deployHash })
    expect(receipt.status).toBe("success")
    // A launch is a call to the hub, so the receipt names no contract: the address is the predicted one.
    expect(receipt.contractAddress).toBeFalsy()
    expect(receipt.to?.toLowerCase()).toBe(HUB.address.toLowerCase())
    if (!expectedAddress) {
      throw new Error("the factory path must predict the address")
    }
    expect(await chain.evm.codeOf(expectedAddress)).not.toBe("0x")

    // 3. The server reads the launch back and records it.
    const finalized = await post(finalizeRoute, {
      artifactId: prepared.artifactId,
      chainId: metis.id,
      contractAddress: expectedAddress,
      deployHash,
    })
    expect(finalized.status).toBe(200)
    expect(finalized.body).toMatchObject({
      contractAddress: expectedAddress,
      // The wallet, not the hub, is the deployer of record.
      deployerAddress: BOB,
      hubLaunch: { agentId: "0", launchId: "0" },
    })
    expect(finalized.body.explorerUrl).toContain(expectedAddress)
    const constructorInputs = prepared.abi.find((item) => item.type === "constructor")?.inputs ?? []
    expect(finalized.body.verifyContractConfig).toMatchObject({
      compilerVersion: prepared.compilerVersion,
      contractAddress: expectedAddress,
      contractName: "MetisToken",
      deployHash,
      // Explorer verification needs exactly the constructor arguments the chain saw.
      encodedConstructorArgs: encodeAbiParameters(constructorInputs, [...TOKEN_ARGS]).slice(2),
    })

    // The contract works on Metis's EVM, and belongs to who the constructor was told.
    const token = { abi: prepared.abi, address: expectedAddress } as const
    expect(await wallet.readContract({ ...token, functionName: "name" })).toBe("Metis Token")
    expect(await wallet.readContract({ ...token, functionName: "symbol" })).toBe("MTK")
    expect(await wallet.readContract({ ...token, functionName: "owner" })).toBe(BOB)
    expect(await wallet.readContract({ ...token, args: [BOB], functionName: "balanceOf" })).toBe(1_000_000n * ONE)

    // The fee left the launcher and is the agent's to withdraw.
    expect(await chain.evm.balanceOf(BOB)).toBe(bobBefore - FEE)
    expect(await hubAgent(wallet, 0n)).toMatchObject({ balance: FEE, earned: FEE, launchers: 1n, launches: 1n })

    // W3GPT's own records name the wallet and the contract.
    expect(await redis.hgetall<Json>(`deployment:${CID}`)).toMatchObject({
      chainId: metis.id,
      contractAddress: expectedAddress,
      contractName: "MetisToken",
      deployerAddress: BOB,
      deployHash,
    })
    expect(await redis.hgetall<Json>(`verification:${deployHash}`)).toMatchObject({ contractAddress: expectedAddress })

    // The platform shows the launch under the agent.
    redis.advance(21_000)
    const platform = await getPlatform(metis.id)
    expect(platform?.totals).toEqual({ agents: 1, launchers: 1, launches: 1, value: FEE.toString() })
    expect(platform?.launches[0]).toMatchObject({
      agentId: "0",
      agentName: "Token Smith",
      deployed: expectedAddress,
      launcher: BOB,
      viaFactory: true,
    })

    // One artifact, one recording.
    const again = await post(finalizeRoute, { artifactId: prepared.artifactId, chainId: metis.id, deployHash })
    expect(again.status).toBe(404)
  })

  test("a launch in a chat without an on-chain agent is recorded without attribution", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, BOB)
    const prepared = await prepare({ chainId: metis.id, contractName: "MetisToken", sourceCode: TOKEN_SOURCE })
    expect(prepared.agentHub).toEqual({ address: HUB.address, agentId: null, launchPath: "factory" })

    const { deployHash, expectedAddress } = await sendDeployment(wallet, {
      abi: prepared.abi,
      account: BOB,
      args: [...TOKEN_ARGS],
      bytecode: prepared.bytecode,
      plan: prepared.agentHub,
    })
    const finalized = await post(finalizeRoute, {
      artifactId: prepared.artifactId,
      chainId: metis.id,
      contractAddress: expectedAddress,
      deployHash,
    })
    expect(finalized.status).toBe(200)
    expect(finalized.body.hubLaunch).toEqual({ agentId: null, launchId: "0" })
  })

  test("a stale link to an identity the hub does not list never makes the launch fail", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, BOB)
    await storeOnchainAgentLink({
      agentId: "agent_stale",
      agentUri: "https://w3gpt.ai/api/agents/agent_stale/registration",
      chainId: metis.id,
      linkedAt: 1,
      onchainAgentId: "7",
      owner: ALICE,
      txHash: `0x${"00".repeat(32)}`,
    })
    const prepared = await prepare({
      agentId: "agent_stale",
      chainId: metis.id,
      contractName: "MetisToken",
      sourceCode: TOKEN_SOURCE,
    })
    expect(prepared.agentHub?.agentId).toBe("7")

    const { deployHash, expectedAddress } = await sendDeployment(wallet, {
      abi: prepared.abi,
      account: BOB,
      args: [...TOKEN_ARGS],
      bytecode: prepared.bytecode,
      plan: prepared.agentHub,
    })
    expect((await wallet.waitForTransactionReceipt({ hash: deployHash })).status).toBe("success")
    const finalized = await post(finalizeRoute, {
      artifactId: prepared.artifactId,
      chainId: metis.id,
      contractAddress: expectedAddress,
      deployHash,
    })
    expect(finalized.body.hubLaunch).toEqual({ agentId: null, launchId: "0" })
  })

  test("only a launch of the compiled contract is recorded", async () => {
    const chain = await startChain()
    const { agentId } = await publishAgent(chain, ALICE, FEE)
    const wallet = walletFor(chain, BOB)
    const prepared = await prepare({ agentId, chainId: metis.id, contractName: "MetisToken", sourceCode: TOKEN_SOURCE })
    const finalize = (hash: Hex, contractAddress?: Address) =>
      post(finalizeRoute, { artifactId: prepared.artifactId, chainId: metis.id, contractAddress, deployHash: hash })
    const hubCall = (call: Parameters<typeof encodeFunctionData<typeof agentHubAbi>>[0], value = 0n) =>
      chain.transact({ data: encodeFunctionData(call), from: BOB, to: HUB.address, value })

    // A launch of some other code.
    const otherCode = encodeDeployData({ abi: [], bytecode: "0x6001600c60003960016000f300" })
    const other = await hubCall(
      { abi: agentHubAbi, args: [0n, `0x${"01".repeat(32)}`, otherCode], functionName: "launch" },
      FEE
    )
    expect(other.result.ok).toBe(true)
    const wrongCode = await finalize(other.hash)
    expect(wrongCode.status).toBe(400)
    expect(wrongCode.body.error).toBe("Transaction did not deploy the compiled contract")

    // A hub transaction that launches nothing.
    const tip = await hubCall({ abi: agentHubAbi, args: [0n], functionName: "tip" }, 1n)
    expect((await finalize(tip.hash)).body.error).toBe("Transaction did not call launch on the W3GPT Agent Hub")

    // A launch that reverted (the agent's fee was not paid).
    const initCode = encodeDeployData({ abi: prepared.abi, args: [...TOKEN_ARGS], bytecode: prepared.bytecode })
    const unpaid = await hubCall({
      abi: agentHubAbi,
      args: [0n, `0x${"02".repeat(32)}`, initCode],
      functionName: "launch",
    })
    expect(unpaid.result.ok).toBe(false)
    expect((await finalize(unpaid.hash)).body.error).toBe("Launch transaction reverted")

    // The right launch with the wrong address claimed.
    const { deployHash, expectedAddress } = await sendDeployment(wallet, {
      abi: prepared.abi,
      account: BOB,
      args: [...TOKEN_ARGS],
      bytecode: prepared.bytecode,
      plan: prepared.agentHub,
    })
    expect((await finalize(deployHash, CAROL)).body.error).toBe("Contract address does not match the launch")
    expect(await redis.hgetall(`deployment:${CID}`)).toBeNull()

    // Refusals keep the artifact: the real launch is still recorded, with the address the chain gives.
    const finalized = await finalize(deployHash)
    expect(finalized.status).toBe(200)
    expect(finalized.body.contractAddress).toBe(expectedAddress)
  })
})

describe("deploying directly and recording the launch", () => {
  test("a constructor that reads its caller is deployed by the wallet, then recorded with a second transaction", async () => {
    const chain = await startChain()
    const { agentId } = await publishAgent(chain, ALICE, FEE)
    const wallet = walletFor(chain, CAROL)

    const prepared = await prepare({ agentId, chainId: metis.id, contractName: "Owned", sourceCode: OWNED_SOURCE })
    expect(prepared.agentHub).toEqual({ address: HUB.address, agentId: "0", launchPath: "direct" })
    const plan = prepared.agentHub as AgentHubPlan

    const { deployHash, expectedAddress } = await sendDeployment(wallet, {
      abi: prepared.abi,
      account: CAROL,
      args: ["gm Metis"],
      bytecode: prepared.bytecode,
      plan,
    })
    expect(expectedAddress).toBeUndefined()
    const receipt = await wallet.waitForTransactionReceipt({ hash: deployHash })
    const created = receipt.contractAddress
    if (!created) {
      throw new Error("a direct deployment must create a contract")
    }

    const finalized = await post(finalizeRoute, {
      artifactId: prepared.artifactId,
      chainId: metis.id,
      contractAddress: created,
      deployHash,
    })
    expect(finalized.status).toBe(200)
    expect(finalized.body).toMatchObject({ contractAddress: created, deployerAddress: CAROL, hubLaunch: null })

    // Through a factory `owner` would have been the hub. Deployed directly, it is the wallet.
    expect(await wallet.readContract({ abi: prepared.abi, address: created, functionName: "owner" })).toBe(CAROL)
    expect(await wallet.readContract({ abi: prepared.abi, address: created, functionName: "note" })).toBe("gm Metis")

    // Not on the hub yet: the second transaction records it and pays the agent.
    expect((await hubAgent(wallet, 0n)).launches).toBe(0n)
    await recordDirectLaunch(wallet, { account: CAROL, deployHash, plan })
    expect(
      await wallet.readContract({
        abi: agentHubAbi,
        address: HUB.address,
        args: [created],
        functionName: "launchIdOf",
      })
    ).toEqual([true, 0n])
    expect(await hubAgent(wallet, 0n)).toMatchObject({ balance: FEE, launchers: 1n, launches: 1n })

    redis.advance(21_000)
    const platform = await getPlatform(metis.id)
    expect(platform?.launches[0]).toMatchObject({ agentId: "0", deployed: created, launcher: CAROL, viaFactory: false })

    // The same deployment cannot be recorded twice, and nobody else can record it.
    await expect(recordDirectLaunch(wallet, { account: CAROL, deployHash, plan })).rejects.toThrow()
    await expect(recordDirectLaunch(walletFor(chain, BOB), { account: BOB, deployHash, plan })).rejects.toThrow()
    expect((await hubAgent(wallet, 0n)).launches).toBe(1n)
  })
})

describe("where there is no hub", () => {
  test("Metis without the hub deployed is an ordinary deployment, still compiled for Metis", async () => {
    const chain = await startChain({ deployHub: false })
    const wallet = walletFor(chain, BOB)
    const prepared = await prepare({ chainId: metis.id, contractName: "MetisToken", sourceCode: TOKEN_SOURCE })
    expect(prepared.agentHub).toBeNull()
    expect(prepared.evmVersion).toBe("shanghai")

    const { deployHash, expectedAddress } = await sendDeployment(wallet, {
      abi: prepared.abi,
      account: BOB,
      args: [...TOKEN_ARGS],
      bytecode: prepared.bytecode,
      plan: prepared.agentHub,
    })
    expect(expectedAddress).toBeUndefined()
    const { contractAddress } = await wallet.waitForTransactionReceipt({ hash: deployHash })
    const finalized = await post(finalizeRoute, {
      artifactId: prepared.artifactId,
      chainId: metis.id,
      contractAddress,
      deployHash,
    })
    expect(finalized.status).toBe(200)
    expect(finalized.body).toMatchObject({ contractAddress, deployerAddress: BOB, hubLaunch: null })
  })

  test("other chains are untouched: no hub, cancun", async () => {
    const prepared = await prepare({ chainId: polygonAmoy.id, contractName: "MetisToken", sourceCode: TOKEN_SOURCE })
    expect(prepared.agentHub).toBeNull()
    expect(prepared.evmVersion).toBe("cancun")

    const unknown = await post(prepareRoute, { chainId: 424_242, contractName: "MetisToken", sourceCode: TOKEN_SOURCE })
    expect(unknown.status).toBe(400)
  })
})
