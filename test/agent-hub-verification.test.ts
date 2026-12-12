import { beforeEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Address, Hex } from "viem"
import { encodeDeployData, encodeFunctionData, getAddress } from "viem"
import { compileAgentHub, compileSolidity } from "@/contracts/build"
import { predictLaunchAddress } from "@/lib/agent-hub/launch-address"
import { verifyHubLaunch } from "@/lib/agent-hub/launch-verification"
import { AgentRegistrationMismatchError, verifyAgentRegistration } from "@/lib/agent-hub/registration-verification"
import { WalletDeploymentMismatchError } from "@/lib/solidity/wallet-deployment"
import type { TestContract, TxResult } from "@/test/helpers/metis-evm"
import { contractAt, MetisEvm } from "@/test/helpers/metis-evm"

// What the server records about a launch or an agent registration must come
// from the chain. These checks run against receipts produced by the real hub
// on an EVM that behaves like Metis, plus forged variants of them.

const hub = compileAgentHub()
const fixtures = compileSolidity(
  { "AgentHubMocks.sol": readFileSync(join(import.meta.dir, "fixtures", "AgentHubMocks.sol"), "utf8") },
  { allowWarnings: true }
)["AgentHubMocks.sol"]

const account = (label: string): Address => getAddress(`0x${label.padStart(40, "0")}`)
const DEPLOYER = account("d0")
const ALICE = account("a11ce")
const BOB = account("b0b")
const IMPOSTOR = account("bad")

const NO_AGENT = 2n ** 256n - 1n
const ONE = 10n ** 18n
const SALT = `0x${"00".repeat(31)}07` as Hex
const TX_HASH = `0x${"11".repeat(32)}` as Hex
const URI = "https://w3gpt.ai/api/agents/agent_test/registration"

let evm: MetisEvm
let agentHub: TestContract

const greeterInitCode = (owner: Address) =>
  encodeDeployData({ abi: fixtures.Greeter.abi, args: [owner, "gm Metis"], bytecode: fixtures.Greeter.bytecode })

const receiptOf = (result: TxResult) => ({
  logs: result.logs,
  status: result.ok ? ("success" as const) : ("reverted" as const),
  transactionHash: TX_HASH,
})

const launchCall = (agentId: bigint, initCode: Hex, salt: Hex = SALT) =>
  encodeFunctionData({ abi: hub.abi, args: [agentId, salt, initCode], functionName: "launch" })

/** Sends a real `launch` and returns what a node would report about it. */
const launch = async (launcher: Address, agentId = NO_AGENT) => {
  const initCode = greeterInitCode(launcher)
  const input = launchCall(agentId, initCode)
  const result = await evm.send({ data: input, from: launcher, to: agentHub.address })
  expect(result.ok).toBeTrue()
  return { initCode, receipt: receiptOf(result), transaction: { from: launcher, input, to: agentHub.address } }
}

const register = async (owner: Address, launchFee = 0n, uri = URI) => {
  const result = await evm.send({
    data: encodeFunctionData({ abi: hub.abi, args: [uri, launchFee], functionName: "registerAgent" }),
    from: owner,
    to: agentHub.address,
  })
  expect(result.ok).toBeTrue()
  return receiptOf(result)
}

beforeEach(async () => {
  evm = await MetisEvm.create()
  await Promise.all([ALICE, BOB, DEPLOYER, IMPOSTOR].map((address) => evm.fund(address, 1000n * ONE)))
  const identity = await evm.deploy(DEPLOYER, fixtures.MockIdentityRegistry)
  const reputation = await evm.deploy(DEPLOYER, fixtures.MockReputationRegistry, [identity])
  agentHub = contractAt(evm, await evm.deploy(DEPLOYER, hub, [identity, reputation]), hub.abi)
})

describe("verifyHubLaunch", () => {
  const options = () => ({ artifactBytecode: fixtures.Greeter.bytecode, hubAddress: agentHub.address })

  test("accepts a launch the hub recorded and reads everything from the chain", async () => {
    const { initCode, receipt, transaction } = await launch(ALICE)
    const verified = verifyHubLaunch({ receipt, transaction }, options())

    const expected = predictLaunchAddress({ hubAddress: agentHub.address, initCode, launcher: ALICE, salt: SALT })
    expect(verified.contractAddress).toBe(expected)
    expect((await evm.codeOf(expected)).length).toBeGreaterThan(2)
    expect(verified.deployerAddress).toBe(ALICE)
    expect(verified.encodedConstructorArgs).toBe(initCode.slice(fixtures.Greeter.bytecode.length))
    expect(verified.launchId).toBe("0")
    expect(verified.agentId).toBeNull()
  })

  test("reports the agent the launch was attributed to", async () => {
    await register(BOB)
    const { receipt, transaction } = await launch(ALICE, 0n)
    expect(verifyHubLaunch({ receipt, transaction }, options()).agentId).toBe("0")
  })

  test("agrees with the hub's own address prediction", async () => {
    const initCode = greeterInitCode(ALICE)
    const { keccak256 } = await import("viem")
    const onchain = await agentHub.read("predictLaunchAddress", [ALICE, SALT, keccak256(initCode)])
    expect(predictLaunchAddress({ hubAddress: agentHub.address, initCode, launcher: ALICE, salt: SALT })).toBe(
      onchain as Address
    )
  })

  test("accepts the matching claimed address and refuses another", async () => {
    const { initCode, receipt, transaction } = await launch(ALICE)
    const deployed = predictLaunchAddress({ hubAddress: agentHub.address, initCode, launcher: ALICE, salt: SALT })
    expect(
      verifyHubLaunch({ receipt, transaction }, { ...options(), claimedContractAddress: deployed.toLowerCase() })
        .contractAddress
    ).toBe(deployed)
    expect(() => verifyHubLaunch({ receipt, transaction }, { ...options(), claimedContractAddress: BOB })).toThrow(
      WalletDeploymentMismatchError
    )
  })

  test("refuses a reverted transaction", async () => {
    const { receipt, transaction } = await launch(ALICE)
    expect(() => verifyHubLaunch({ receipt: { ...receipt, status: "reverted" }, transaction }, options())).toThrow(
      "reverted"
    )
  })

  test("refuses a transaction that was not sent to the hub", async () => {
    const { receipt, transaction } = await launch(ALICE)
    expect(() => verifyHubLaunch({ receipt, transaction: { ...transaction, to: IMPOSTOR } }, options())).toThrow(
      "not sent to the W3GPT Agent Hub"
    )
    expect(() => verifyHubLaunch({ receipt, transaction: { ...transaction, to: null } }, options())).toThrow(
      "not sent to the W3GPT Agent Hub"
    )
  })

  test("refuses a hub call that is not launch", async () => {
    const { receipt, transaction } = await launch(ALICE)
    const input = encodeFunctionData({ abi: hub.abi, args: [NO_AGENT, 0n], functionName: "recordLaunch" })
    expect(() => verifyHubLaunch({ receipt, transaction: { ...transaction, input } }, options())).toThrow(
      "did not call launch"
    )
    expect(() => verifyHubLaunch({ receipt, transaction: { ...transaction, input: "0x" } }, options())).toThrow(
      "did not call launch"
    )
  })

  test("refuses init code that is not the compiled artifact", async () => {
    const { receipt, transaction } = await launch(ALICE)
    expect(() =>
      verifyHubLaunch(
        { receipt, transaction },
        { artifactBytecode: fixtures.OwnedBySender.bytecode, hubAddress: agentHub.address }
      )
    ).toThrow("did not deploy the compiled contract")
  })

  test("refuses a launch event that another contract emitted", async () => {
    const { receipt, transaction } = await launch(ALICE)
    const forged = { ...receipt, logs: receipt.logs.map((log) => ({ ...log, address: IMPOSTOR })) }
    expect(() => verifyHubLaunch({ receipt: forged, transaction }, options())).toThrow("did not record this launch")
  })

  test("refuses someone else's launch of the same code", async () => {
    // Bob replays Alice's calldata: the hub records a launch for Bob at another address.
    const alice = await launch(ALICE)
    const replay = await evm.send({ data: alice.transaction.input, from: BOB, to: agentHub.address })
    expect(replay.ok).toBeTrue()
    // Alice's transaction with Bob's receipt (or the reverse) matches nothing.
    expect(() => verifyHubLaunch({ receipt: receiptOf(replay), transaction: alice.transaction }, options())).toThrow(
      "did not record this launch"
    )
    // Each launch still verifies on its own evidence, for its own wallet.
    const bobs = verifyHubLaunch(
      { receipt: receiptOf(replay), transaction: { ...alice.transaction, from: BOB } },
      options()
    )
    expect(bobs.deployerAddress).toBe(BOB)
    expect(bobs.contractAddress).not.toBe(verifyHubLaunch(alice, options()).contractAddress)
  })

  test("refuses a receipt with no logs", async () => {
    const { receipt, transaction } = await launch(ALICE)
    expect(() => verifyHubLaunch({ receipt: { ...receipt, logs: [] }, transaction }, options())).toThrow(
      "did not record this launch"
    )
  })
})

describe("verifyAgentRegistration", () => {
  const options = (overrides: Partial<{ agentUri: string; ownerAddress: Address }> = {}) => ({
    agentUri: URI,
    hubAddress: agentHub.address,
    ownerAddress: ALICE,
    ...overrides,
  })

  test("accepts the registration the hub logged for that URL and wallet", async () => {
    const receipt = await register(ALICE, 5n * 10n ** 15n)
    expect(verifyAgentRegistration({ receipt }, options())).toEqual({
      launchFee: "5000000000000000",
      onchainAgentId: "0",
      owner: ALICE,
    })
  })

  test("reads the id from the event, not from the order of requests", async () => {
    await register(BOB, 0n, "https://example.com/other.json")
    const receipt = await register(ALICE)
    expect(verifyAgentRegistration({ receipt }, options()).onchainAgentId).toBe("1")
  })

  test("refuses the same URL registered by another wallet", async () => {
    // The URL is public once the transaction is; registering it first must not capture the agent.
    const receipt = await register(IMPOSTOR)
    expect(() => verifyAgentRegistration({ receipt }, options())).toThrow(AgentRegistrationMismatchError)
  })

  test("refuses a registration of a different URL", async () => {
    const receipt = await register(ALICE, 0n, `${URI}?x=1`)
    expect(() => verifyAgentRegistration({ receipt }, options())).toThrow("did not list this agent")
  })

  test("refuses a reverted transaction and an event from another contract", async () => {
    const receipt = await register(ALICE)
    expect(() => verifyAgentRegistration({ receipt: { ...receipt, status: "reverted" } }, options())).toThrow(
      "reverted"
    )
    const forged = { ...receipt, logs: receipt.logs.map((log) => ({ ...log, address: IMPOSTOR })) }
    expect(() => verifyAgentRegistration({ receipt: forged }, options())).toThrow("did not list this agent")
  })

  test("refuses a listing of an existing identity, which carries no URL", async () => {
    const identityAddress = (await agentHub.read("identityRegistry")) as Address
    const direct = await evm.send({
      data: encodeFunctionData({
        abi: fixtures.MockIdentityRegistry.abi,
        args: [URI],
        functionName: "register",
      }),
      from: ALICE,
      to: identityAddress,
    })
    expect(direct.ok).toBeTrue()
    const listed = await evm.send({
      data: encodeFunctionData({ abi: hub.abi, args: [0n, 0n], functionName: "listAgent" }),
      from: ALICE,
      to: agentHub.address,
    })
    expect(listed.ok).toBeTrue()
    expect(() => verifyAgentRegistration({ receipt: receiptOf(listed) }, options())).toThrow("did not list this agent")
  })
})
