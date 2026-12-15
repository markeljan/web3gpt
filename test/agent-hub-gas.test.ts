import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Address } from "viem"
import { createWalletClient, custom, encodeDeployData, getAddress, parseEther, publicActions } from "viem"
import { metis } from "viem/chains"
import { compileSolidity } from "@/contracts/build"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { CANONICAL_AGENT_HUBS, NO_AGENT } from "@/lib/agent-hub/config"
import { contractGasLimit, deploymentGasLimit, GAS_HEADROOM_PERCENT, withGasHeadroom } from "@/lib/agent-hub/gas"
import type { AgentHubPlan, LaunchClient } from "@/lib/agent-hub/wallet-launch"
import { recordDirectLaunch, sendDeployment } from "@/lib/agent-hub/wallet-launch"
import { MetisChain } from "@/test/helpers/metis-chain"

// The first registration on Metis Andromeda failed (15 December 2026, transaction
// 0xc4ba6c09b312c725f987838081b508ba3578fe95466d9fb088a0ce069a3e301d): the app left the gas
// limit to the wallet, the wallet chose 38,597, and the call ran out of gas inside the Identity
// Registry. The chain's own estimate for it was 318,375. These tests put a wallet that chooses
// that badly in front of the same code the browser runs, on a chain that estimates the way a
// node does (the least gas the transaction succeeds with).

const HUB = CANONICAL_AGENT_HUBS[metis.id]
/** The limit the wallet chose on Andromeda. */
const WALLET_CHOICE = 38_597n
const URI = "https://w3gpt.ai/api/agents/agent_test/registration"
const FEE = parseEther("0.01")

const account = (label: string): Address => getAddress(`0x${label.padStart(40, "0")}`)
const FUNDER = account("f00d")
const ALICE = account("a11ce")
const BOB = account("b0b")
const ONE = 10n ** 18n

const fixtures = compileSolidity(
  { "AgentHubMocks.sol": readFileSync(join(import.meta.dir, "fixtures", "AgentHubMocks.sol"), "utf8") },
  { allowWarnings: true }
)["AgentHubMocks.sol"]

/** A chain with the hub on it, and a wallet that picks 38,597 gas for whatever carries no limit. */
const startChain = async (): Promise<MetisChain> => {
  const chain = await MetisChain.create(metis.id)
  await Promise.all([FUNDER, ALICE, BOB].map((address) => chain.evm.fund(address, 1000n * ONE)))
  await chain.installHubPrerequisites(HUB, FUNDER)
  await chain.deployHub(HUB, FUNDER)
  chain.walletGasLimit = WALLET_CHOICE
  return chain
}

/** The connected wallet as the browser has it: a wallet client that can also read its chain. */
const walletFor = (chain: MetisChain, address: Address): LaunchClient =>
  createWalletClient({
    account: address,
    chain: metis,
    transport: custom({ request: chain.request }, { retryCount: 0 }),
  }).extend(publicActions) as LaunchClient

const registration = (owner: Address) =>
  ({
    abi: agentHubAbi,
    account: owner,
    address: HUB.address,
    args: [URI, FEE],
    functionName: "registerAgent",
  }) as const

const agentCount = (wallet: LaunchClient) =>
  wallet.readContract({ abi: agentHubAbi, address: HUB.address, functionName: "agentCount" })

const launchCount = (wallet: LaunchClient) =>
  wallet.readContract({ abi: agentHubAbi, address: HUB.address, functionName: "launchCount" })

describe("the headroom", () => {
  test("adds a quarter to the chain's estimate", () => {
    expect(GAS_HEADROOM_PERCENT).toBe(25n)
    expect(withGasHeadroom(318_375n)).toBe(397_968n)
    expect(withGasHeadroom(0n)).toBe(0n)
  })
})

describe("publishing an agent", () => {
  test("runs out of gas when the limit is left to a wallet that chooses 38,597", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, ALICE)

    const hash = await wallet.writeContract(registration(ALICE))
    const receipt = await wallet.waitForTransactionReceipt({ hash })

    expect(receipt.status).toBe("reverted")
    expect(await agentCount(wallet)).toBe(0n)
  })

  test("succeeds with the limit the app asks the chain for, whatever the wallet would choose", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, ALICE)
    const call = registration(ALICE)

    const needed = await wallet.estimateContractGas(call)
    const gas = await contractGasLimit(wallet, call)
    // What the wallet chose was nowhere near what the call needs.
    expect(needed).toBeGreaterThan(WALLET_CHOICE * 2n)
    expect(gas).toBe(withGasHeadroom(needed))

    const hash = await wallet.writeContract({ ...call, gas })
    const receipt = await wallet.waitForTransactionReceipt({ hash })

    expect(receipt.status).toBe("success")
    expect(await agentCount(wallet)).toBe(1n)
    const [agent] = await wallet.readContract({
      abi: agentHubAbi,
      address: HUB.address,
      args: [0n, 10n],
      functionName: "getAgents",
    })
    expect(agent.owner).toBe(ALICE)
    expect(agent.agent.launchFee).toBe(FEE)
  })

  test("the chain's estimate is the least that works, so less than it fails", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, ALICE)
    const call = registration(ALICE)
    const needed = await wallet.estimateContractGas(call)

    // The gas a transaction uses is less than the limit it needs: every call into another
    // contract keeps 1/64th back. A limit well under the estimate therefore reverts.
    const hash = await wallet.writeContract({ ...call, gas: (needed * 9n) / 10n })
    const receipt = await wallet.waitForTransactionReceipt({ hash })

    expect(receipt.status).toBe("reverted")
  })

  test("is not put before the wallet at all when the chain says it would revert", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, ALICE)

    await expect(contractGasLimit(wallet, { ...registration(ALICE), args: ["", FEE] })).rejects.toThrow(
      "InvalidAgentURI"
    )
  })
})

describe("launching a contract", () => {
  const greeter = (owner: Address) => ({
    abi: fixtures.Greeter.abi,
    args: [owner, "gm Metis"],
    bytecode: fixtures.Greeter.bytecode,
  })

  test("through the factory succeeds past a wallet that would choose too little", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, BOB)
    const plan: AgentHubPlan = { address: HUB.address, agentId: null, launchPath: "factory" }

    const { deployHash, expectedAddress } = await sendDeployment(wallet, { ...greeter(BOB), account: BOB, plan })
    const receipt = await wallet.waitForTransactionReceipt({ hash: deployHash })

    expect(receipt.status).toBe("success")
    expect(await launchCount(wallet)).toBe(1n)
    if (!expectedAddress) {
      throw new Error("the factory path must predict the address")
    }
    expect(await chain.evm.codeOf(expectedAddress)).not.toBe("0x")
  })

  test("directly, and recording it, both succeed past that wallet", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, BOB)
    const plan: AgentHubPlan = { address: HUB.address, agentId: null, launchPath: "direct" }

    const { deployHash } = await sendDeployment(wallet, { ...greeter(BOB), account: BOB, plan })
    const receipt = await wallet.waitForTransactionReceipt({ hash: deployHash })
    expect(receipt.status).toBe("success")
    expect(receipt.contractAddress).toBeTruthy()

    await recordDirectLaunch(wallet, { account: BOB, deployHash, plan })
    expect(await launchCount(wallet)).toBe(1n)
    const launch = await wallet.readContract({
      abi: agentHubAbi,
      address: HUB.address,
      args: [0n],
      functionName: "getLaunch",
    })
    expect(launch.agentId).toBe(NO_AGENT)
    expect(launch.launcher).toBe(BOB)
  })

  test("asks the estimator it is given, so the app's own connection can answer instead of the wallet's", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, BOB)
    const plan: AgentHubPlan = { address: HUB.address, agentId: null, launchPath: "factory" }
    const asked: string[] = []
    const estimator = {
      estimateContractGas: (async (call: { functionName: string }) => {
        asked.push(call.functionName)
        return await wallet.estimateContractGas(call as Parameters<typeof wallet.estimateContractGas>[0])
      }) as typeof wallet.estimateContractGas,
      estimateGas: wallet.estimateGas,
    }

    const { deployHash } = await sendDeployment(wallet, { ...greeter(BOB), account: BOB, estimator, plan })

    expect((await wallet.waitForTransactionReceipt({ hash: deployHash })).status).toBe("success")
    expect(asked).toEqual(["launch"])
  })
})

describe("an ordinary deployment's gas limit", () => {
  test("is the chain's estimate with headroom", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, BOB)
    const data = encodeDeployData({ abi: fixtures.Greeter.abi, args: [BOB, "gm"], bytecode: fixtures.Greeter.bytecode })

    const needed = await wallet.estimateGas({ account: BOB, data })

    expect(await deploymentGasLimit(wallet, { account: BOB, data })).toBe(withGasHeadroom(needed))
  })

  test("is left to the wallet when the chain gives no estimate", async () => {
    const chain = await startChain()
    const wallet = walletFor(chain, BOB)
    const data = encodeDeployData({
      abi: fixtures.RevertingConstructor.abi,
      bytecode: fixtures.RevertingConstructor.bytecode,
    })

    expect(await deploymentGasLimit(wallet, { account: BOB, data })).toBeUndefined()
  })
})
