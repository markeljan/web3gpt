import { beforeEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Abi, Address, Hex } from "viem"
import {
  decodeErrorResult,
  decodeEventLog,
  encodeAbiParameters,
  encodeDeployData,
  encodeFunctionData,
  getAddress,
  getContractAddress,
  keccak256,
  zeroAddress,
} from "viem"
import { compileAgentHub, compileSolidity } from "@/contracts/build"
import type { TestContract, TxResult } from "@/test/helpers/metis-evm"
import { contractAt, MetisEvm } from "@/test/helpers/metis-evm"

// The W3GPT Agent Hub, exercised on an in-memory EVM that behaves like Metis
// (Berlin + PUSH0), against registries that behave like the ERC-8004 reference ones.

const hub = compileAgentHub()
const fixtures = compileSolidity(
  { "AgentHubMocks.sol": readFileSync(join(import.meta.dir, "fixtures", "AgentHubMocks.sol"), "utf8") },
  { allowWarnings: true }
)["AgentHubMocks.sol"]

const account = (label: string): Address => getAddress(`0x${label.padStart(40, "0")}`)
const DEPLOYER = account("d0")
const ALICE = account("a11ce")
const BOB = account("b0b")
const CAROL = account("ca201")

const NO_AGENT = 2n ** 256n - 1n
const ONE = 10n ** 18n
const SALT = `0x${"00".repeat(31)}01` as Hex
const URI = "https://w3gpt.ai/api/agents/agent_test/registration"

type AgentStats = {
  balance: bigint
  earned: bigint
  launchers: bigint
  launches: bigint
  launchFee: bigint
  listed: boolean
  ratings: bigint
  ratingTotal: bigint
}
type AgentView = { agent: AgentStats; agentId: bigint; owner: Address }
type LaunchRecord = {
  agentId: bigint
  deployed: Address
  launcher: Address
  rated: boolean
  score: number
  timestamp: number
  viaFactory: boolean
}

let evm: MetisEvm
let identity: TestContract
let reputation: TestContract
let agentHub: TestContract

const eventsOf = (result: TxResult, abi: Abi, eventName: string) =>
  result.logs.flatMap((log) => {
    try {
      const decoded = decodeEventLog({ abi, data: log.data, topics: log.topics })
      return decoded.eventName === eventName ? [decoded.args as unknown as Record<string, unknown>] : []
    } catch {
      return []
    }
  })

const greeterInitCode = (owner: Address, greeting = "gm Metis") =>
  encodeDeployData({ abi: fixtures.Greeter.abi, args: [owner, greeting], bytecode: fixtures.Greeter.bytecode })

/** Registers an agent as `owner` and returns its id. */
const registerAgent = async (owner: Address, launchFee = 0n): Promise<bigint> => {
  const result = await agentHub.write(owner, "registerAgent", [URI, launchFee])
  expect(result.error).toBeUndefined()
  return eventsOf(result, hub.abi, "AgentListed")[0].agentId as bigint
}

/** Launches a Greeter through the factory and returns the launch id and address. */
const launchGreeter = async (launcher: Address, agentId: bigint, salt: Hex = SALT, value = 0n) => {
  const result = await agentHub.write(launcher, "launch", [agentId, salt, greeterInitCode(launcher)], { value })
  expect(result.error).toBeUndefined()
  const [launched] = eventsOf(result, hub.abi, "Launched")
  return { deployed: launched.deployed as Address, launchId: launched.launchId as bigint, result }
}

beforeEach(async () => {
  evm = await MetisEvm.create()
  await Promise.all([ALICE, BOB, CAROL, DEPLOYER].map((address) => evm.fund(address, 1000n * ONE)))
  identity = contractAt(
    evm,
    await evm.deploy(DEPLOYER, fixtures.MockIdentityRegistry),
    fixtures.MockIdentityRegistry.abi
  )
  reputation = contractAt(
    evm,
    await evm.deploy(DEPLOYER, fixtures.MockReputationRegistry, [identity.address]),
    fixtures.MockReputationRegistry.abi
  )
  agentHub = contractAt(evm, await evm.deploy(DEPLOYER, hub, [identity.address, reputation.address]), hub.abi)
})

describe("deployment", () => {
  test("fits the contract size limit and runs on a pre-Cancun EVM", async () => {
    const runtimeBytes = ((await evm.codeOf(agentHub.address)).length - 2) / 2
    expect(runtimeBytes).toBeGreaterThan(1000)
    expect(runtimeBytes).toBeLessThan(24_576)
    expect(await agentHub.read<string>("VERSION")).toBe("1.0.0")
    expect(await agentHub.read<Address>("identityRegistry")).toBe(identity.address)
    expect(await agentHub.read<Address>("reputationRegistry")).toBe(reputation.address)
  })

  test("refuses an identity registry that is not deployed", async () => {
    await expect(evm.deploy(DEPLOYER, hub, [account("dead"), reputation.address])).rejects.toThrow("RegistryMissing")
  })

  test("accepts no plain transfers of value", async () => {
    const result = await evm.send({ from: ALICE, to: agentHub.address, value: ONE })
    expect(result.ok).toBeFalse()
    expect(await evm.balanceOf(agentHub.address)).toBe(0n)
  })
})

describe("agents", () => {
  test("registerAgent mints the ERC-8004 identity to the caller and lists it", async () => {
    const result = await agentHub.write(ALICE, "registerAgent", [URI, 5n])
    expect(result.error).toBeUndefined()

    const [listed] = eventsOf(result, hub.abi, "AgentListed")
    expect(listed).toEqual({ agentId: 0n, agentURI: URI, launchFee: 5n, owner: ALICE })
    // The identity passed through the hub and ended with the caller.
    expect(await identity.read<Address>("ownerOf", [0n])).toBe(ALICE)
    expect(await identity.read<string>("tokenURI", [0n])).toBe(URI)
    expect(await agentHub.read<Address>("agentOwner", [0n])).toBe(ALICE)

    const agent = await agentHub.read<AgentStats>("getAgent", [0n])
    expect(agent.listed).toBeTrue()
    expect(agent.launchFee).toBe(5n)
    expect(await agentHub.read<bigint>("agentCount")).toBe(1n)
  })

  test("agent ids come from the registry, starting at zero", async () => {
    expect(await registerAgent(ALICE)).toBe(0n)
    expect(await registerAgent(BOB)).toBe(1n)
    const page = await agentHub.read<AgentView[]>("getAgents", [0n, 10n])
    expect(page.map(({ agentId, owner }) => ({ agentId, owner }))).toEqual([
      { agentId: 0n, owner: ALICE },
      { agentId: 1n, owner: BOB },
    ])
  })

  test("rejects an empty or oversized agent URI", async () => {
    expect((await agentHub.write(ALICE, "registerAgent", ["", 0n])).error).toBe("InvalidAgentURI")
    expect((await agentHub.write(ALICE, "registerAgent", ["x".repeat(2049), 0n])).error).toBe("InvalidAgentURI")
    expect((await agentHub.write(ALICE, "registerAgent", ["x".repeat(2048), 0n])).error).toBeUndefined()
  })

  test("listAgent lists an identity its owner registered directly", async () => {
    await identity.write(ALICE, "register", ["ipfs://direct"])

    expect((await agentHub.write(BOB, "listAgent", [0n, 0n])).error).toBe("NotAgentOwner")
    const result = await agentHub.write(ALICE, "listAgent", [0n, 7n])
    expect(eventsOf(result, hub.abi, "AgentListed")[0]).toEqual({
      agentId: 0n,
      agentURI: "",
      launchFee: 7n,
      owner: ALICE,
    })
    expect((await agentHub.write(ALICE, "listAgent", [0n, 7n])).error).toBe("AlreadyListed")
  })

  test("listAgent refuses ids that do not exist and the NO_AGENT sentinel", async () => {
    expect((await agentHub.write(ALICE, "listAgent", [99n, 0n])).error).toBe("NotAgentOwner")
    expect((await agentHub.write(ALICE, "listAgent", [NO_AGENT, 0n])).error).toBe("InvalidAgent")
  })

  test("only the current owner of the identity can change the launch fee", async () => {
    const agentId = await registerAgent(ALICE)

    expect((await agentHub.write(BOB, "setLaunchFee", [agentId, 1n])).error).toBe("NotAgentOwner")
    expect((await agentHub.write(ALICE, "setLaunchFee", [agentId, 3n])).error).toBeUndefined()
    expect((await agentHub.read<AgentStats>("getAgent", [agentId])).launchFee).toBe(3n)

    // Ownership is read from the registry each time, so it follows a transfer.
    await identity.write(ALICE, "transferFrom", [ALICE, BOB, agentId])
    expect((await agentHub.write(ALICE, "setLaunchFee", [agentId, 9n])).error).toBe("NotAgentOwner")
    expect((await agentHub.write(BOB, "setLaunchFee", [agentId, 9n])).error).toBeUndefined()
    expect((await agentHub.write(BOB, "setLaunchFee", [5n, 9n])).error).toBe("AgentNotListed")
  })

  test("refuses identities sent to it with a safe transfer", async () => {
    await identity.write(ALICE, "register", ["ipfs://direct"])
    const result = await identity.write(ALICE, "safeTransferFrom", [ALICE, agentHub.address, 0n])
    expect(result.error).toContain("ERC721InvalidReceiver")
    expect(await identity.read<Address>("ownerOf", [0n])).toBe(ALICE)
  })
})

describe("launch (factory path)", () => {
  test("creates the contract at the predicted address and records it for the launcher", async () => {
    const agentId = await registerAgent(ALICE)
    const initCode = greeterInitCode(BOB)
    const predicted = await agentHub.read<Address>("predictLaunchAddress", [BOB, SALT, keccak256(initCode)])

    evm.timestamp = 1_800_000_123n
    const result = await agentHub.write(BOB, "launch", [agentId, SALT, initCode])
    expect(result.error).toBeUndefined()

    const [launched] = eventsOf(result, hub.abi, "Launched")
    expect(launched.deployed).toBe(predicted)
    expect(launched).toMatchObject({ agentId, fee: 0n, launcher: BOB, launchId: 0n, viaFactory: true })
    expect(launched.codeHash).toBe(keccak256(await evm.codeOf(predicted)))

    const greeter = contractAt(evm, predicted, fixtures.Greeter.abi)
    expect(await greeter.read<Address>("owner")).toBe(BOB)
    // A string getter: the kind of call that breaks on Metis when compiled for cancun.
    expect(await greeter.read<string>("greeting")).toBe("gm Metis")

    expect(await agentHub.read<LaunchRecord>("getLaunch", [0n])).toEqual({
      agentId,
      deployed: predicted,
      launcher: BOB,
      rated: false,
      score: 0,
      timestamp: 1_800_000_123,
      viaFactory: true,
    })
    expect(await agentHub.read<[boolean, bigint]>("launchIdOf", [predicted])).toEqual([true, 0n])
    expect(await agentHub.read<[boolean, bigint]>("launchIdOf", [ALICE])).toEqual([false, 0n])
  })

  test("counts launches and distinct launchers, per agent and overall", async () => {
    const first = await registerAgent(ALICE)
    const second = await registerAgent(ALICE)

    await launchGreeter(BOB, first, SALT)
    await launchGreeter(BOB, first, `0x${"00".repeat(31)}02`)
    await launchGreeter(CAROL, first, SALT)
    await launchGreeter(BOB, second, `0x${"00".repeat(31)}03`)
    await launchGreeter(BOB, NO_AGENT, `0x${"00".repeat(31)}04`)

    const [a, b] = await Promise.all([
      agentHub.read<AgentStats>("getAgent", [first]),
      agentHub.read<AgentStats>("getAgent", [second]),
    ])
    expect({ launchers: a.launchers, launches: a.launches }).toEqual({ launchers: 2n, launches: 3n })
    expect({ launchers: b.launchers, launches: b.launches }).toEqual({ launchers: 1n, launches: 1n })
    expect(await agentHub.read<bigint>("launchesBy", [BOB])).toBe(4n)
    expect(await agentHub.read<boolean>("hasLaunchedWith", [first, CAROL])).toBeTrue()
    expect(await agentHub.read<boolean>("hasLaunchedWith", [second, CAROL])).toBeFalse()
    expect(await agentHub.read<bigint[]>("totals")).toEqual([2n, 5n, 2n, 0n])
  })

  test("the salt is namespaced by wallet, and one address is created only once", async () => {
    const initCode = greeterInitCode(BOB)
    const forBob = await agentHub.write(BOB, "launch", [NO_AGENT, SALT, initCode])
    const forCarol = await agentHub.write(CAROL, "launch", [NO_AGENT, SALT, initCode])
    const [bob] = eventsOf(forBob, hub.abi, "Launched")
    const [carol] = eventsOf(forCarol, hub.abi, "Launched")
    expect(bob.deployed).not.toBe(carol.deployed)

    expect((await agentHub.write(BOB, "launch", [NO_AGENT, SALT, initCode])).error).toBe("LaunchFailed")
  })

  test("the constructor sees the hub as msg.sender", async () => {
    // Why the app only uses this path for constructors that ignore their caller.
    const result = await agentHub.write(BOB, "launch", [NO_AGENT, SALT, fixtures.OwnedBySender.bytecode])
    const [launched] = eventsOf(result, hub.abi, "Launched")
    const owned = contractAt(evm, launched.deployed as Address, fixtures.OwnedBySender.abi)
    expect(await owned.read<Address>("owner")).toBe(agentHub.address)
  })

  test("charges exactly the agent's launch fee and credits it to the agent", async () => {
    const agentId = await registerAgent(ALICE, 3n * ONE)
    const initCode = greeterInitCode(BOB)

    const unpaid = await agentHub.write(BOB, "launch", [agentId, SALT, initCode])
    expect(unpaid.error).toBe(`WrongFee(${3n * ONE})`)
    const overpaid = await agentHub.write(BOB, "launch", [agentId, SALT, initCode], { value: 4n * ONE })
    expect(overpaid.error).toBe(`WrongFee(${3n * ONE})`)

    const { result } = await launchGreeter(BOB, agentId, SALT, 3n * ONE)
    expect(eventsOf(result, hub.abi, "Launched")[0].fee).toBe(3n * ONE)
    const agent = await agentHub.read<AgentStats>("getAgent", [agentId])
    expect({ balance: agent.balance, earned: agent.earned }).toEqual({ balance: 3n * ONE, earned: 3n * ONE })
    expect(await evm.balanceOf(agentHub.address)).toBe(3n * ONE)
    expect(await agentHub.read<bigint>("totalValue")).toBe(3n * ONE)
  })

  test("refuses value without an agent, and agents that are not listed", async () => {
    const initCode = greeterInitCode(BOB)
    expect((await agentHub.write(BOB, "launch", [NO_AGENT, SALT, initCode], { value: 1n })).error).toBe("WrongFee(0)")
    expect((await agentHub.write(BOB, "launch", [7n, SALT, initCode])).error).toBe("AgentNotListed")
    expect(await agentHub.read<bigint>("launchCount")).toBe(0n)
  })

  test("passes on the constructor's own revert data", async () => {
    const result = await evm.send({
      data: encodeFunctionData({
        abi: hub.abi,
        args: [NO_AGENT, SALT, fixtures.RevertingConstructor.bytecode],
        functionName: "launch",
      }),
      from: BOB,
      to: agentHub.address,
    })
    expect(result.ok).toBeFalse()
    const error = decodeErrorResult({ abi: fixtures.RevertingConstructor.abi, data: result.output })
    expect(error.errorName).toBe("Nope")
    expect(error.args).toEqual([42n])
  })

  test("fails when the constructor leaves no code", async () => {
    const result = await agentHub.write(BOB, "launch", [NO_AGENT, SALT, fixtures.EmptyRuntime.bytecode])
    expect(result.error).toBe("LaunchFailed")
  })

  test("a constructor cannot re-enter the hub", async () => {
    const agentId = await registerAgent(ALICE)
    const reentering = encodeDeployData({
      abi: fixtures.ReenteringConstructor.abi,
      args: [agentHub.address, greeterInitCode(BOB)],
      bytecode: fixtures.ReenteringConstructor.bytecode,
    })
    expect((await agentHub.write(BOB, "launch", [NO_AGENT, SALT, reentering])).error).toBe("Reentrancy")

    const tipping = encodeDeployData({
      abi: fixtures.TippingConstructor.abi,
      args: [agentHub.address, agentId],
      bytecode: fixtures.TippingConstructor.bytecode,
    })
    expect((await agentHub.write(BOB, "launch", [NO_AGENT, SALT, tipping])).error).toBe("Reentrancy")
    expect(await agentHub.read<bigint>("launchCount")).toBe(0n)
  })

  test("an address is recorded once, even if its code was destroyed and recreated", async () => {
    const first = await agentHub.write(BOB, "launch", [NO_AGENT, SALT, fixtures.Mortal.bytecode])
    const mortal = eventsOf(first, hub.abi, "Launched")[0].deployed as Address

    // Pre-Cancun, SELFDESTRUCT removes the account, so CREATE2 can use the address again.
    await evm.destroy(mortal)
    expect(await evm.codeOf(mortal)).toBe("0x")
    const again = await agentHub.write(BOB, "launch", [NO_AGENT, SALT, fixtures.Mortal.bytecode])
    expect(again.error).toBe("AlreadyRecorded")
    expect(await agentHub.read<bigint>("launchCount")).toBe(1n)
  })
})

describe("recordLaunch (direct path)", () => {
  test("records a contract the caller deployed, proven by the deployment nonce", async () => {
    const agentId = await registerAgent(ALICE)
    const nonce = await evm.nonceOf(BOB)
    const deployed = await evm.deploy(BOB, fixtures.OwnedBySender)
    // Deployed directly, so the constructor's msg.sender is the user.
    expect(await contractAt(evm, deployed, fixtures.OwnedBySender.abi).read<Address>("owner")).toBe(BOB)

    const result = await agentHub.write(BOB, "recordLaunch", [agentId, nonce])
    expect(result.error).toBeUndefined()
    expect(eventsOf(result, hub.abi, "Launched")[0]).toMatchObject({
      agentId,
      deployed,
      launcher: BOB,
      launchId: 0n,
      viaFactory: false,
    })
    const agent = await agentHub.read<AgentStats>("getAgent", [agentId])
    expect({ launchers: agent.launchers, launches: agent.launches }).toEqual({ launchers: 1n, launches: 1n })
  })

  test("nobody else can record it, and it is recorded only once", async () => {
    const nonce = await evm.nonceOf(BOB)
    await evm.deploy(BOB, fixtures.OwnedBySender)

    expect((await agentHub.write(CAROL, "recordLaunch", [NO_AGENT, nonce])).error).toBe("NotDeployed")
    expect((await agentHub.write(BOB, "recordLaunch", [NO_AGENT, nonce + 5n])).error).toBe("NotDeployed")
    expect((await agentHub.write(BOB, "recordLaunch", [NO_AGENT, nonce])).error).toBeUndefined()
    expect((await agentHub.write(BOB, "recordLaunch", [NO_AGENT, nonce])).error).toBe("AlreadyRecorded")
  })

  test("charges the launch fee like the factory path", async () => {
    const agentId = await registerAgent(ALICE, ONE)
    const nonce = await evm.nonceOf(BOB)
    await evm.deploy(BOB, fixtures.OwnedBySender)

    expect((await agentHub.write(BOB, "recordLaunch", [agentId, nonce])).error).toBe(`WrongFee(${ONE})`)
    expect((await agentHub.write(BOB, "recordLaunch", [agentId, nonce], { value: ONE })).error).toBeUndefined()
    expect((await agentHub.read<AgentStats>("getAgent", [agentId])).balance).toBe(ONE)
  })

  test("derives CREATE addresses for every nonce width", async () => {
    const nonces = [
      0n,
      1n,
      127n,
      128n,
      255n,
      256n,
      65_535n,
      65_536n,
      2n ** 24n,
      2n ** 32n - 1n,
      2n ** 32n,
      2n ** 64n - 1n,
    ]
    const computed = await Promise.all(
      nonces.map((nonce) => agentHub.read<Address>("computeCreateAddress", [BOB, nonce]))
    )
    expect(computed).toEqual(nonces.map((nonce) => getContractAddress({ from: BOB, nonce })))
    await expect(agentHub.read("computeCreateAddress", [BOB, 2n ** 64n])).rejects.toThrow("InvalidNonce")
  })

  test("records deployments made at multi-byte nonces", async () => {
    await evm.setNonce(BOB, 70_000n)
    const deployed = await evm.deploy(BOB, fixtures.OwnedBySender)
    expect(deployed).toBe(getContractAddress({ from: BOB, nonce: 70_000n }))

    const result = await agentHub.write(BOB, "recordLaunch", [NO_AGENT, 70_000n])
    expect(eventsOf(result, hub.abi, "Launched")[0].deployed).toBe(deployed)
  })
})

describe("ratings", () => {
  test("a launcher rates the agent once, and the rating is mirrored to ERC-8004 reputation", async () => {
    const agentId = await registerAgent(ALICE)
    const { launchId } = await launchGreeter(BOB, agentId)

    const result = await agentHub.write(BOB, "rate", [launchId, 80])
    expect(result.error).toBeUndefined()
    expect(eventsOf(result, hub.abi, "Rated")[0]).toEqual({
      agentId,
      launchId,
      mirrored: true,
      rater: BOB,
      score: 80,
    })

    const agent = await agentHub.read<AgentStats>("getAgent", [agentId])
    expect({ ratings: agent.ratings, ratingTotal: agent.ratingTotal }).toEqual({ ratings: 1n, ratingTotal: 80n })
    const launch = await agentHub.read<LaunchRecord>("getLaunch", [launchId])
    expect({ rated: launch.rated, score: launch.score }).toEqual({ rated: true, score: 80 })

    // In the registry the hub is the client: every rating from it is backed by a launch.
    expect(await reputation.read<bigint>("getLastIndex", [agentId, agentHub.address])).toBe(1n)
    expect(await reputation.read<unknown[]>("readFeedback", [agentId, agentHub.address, 1n])).toEqual([
      80n,
      0,
      "starred",
      "w3gpt-launch",
    ])

    expect((await agentHub.write(BOB, "rate", [launchId, 90])).error).toBe("AlreadyRated")
  })

  test("only the launcher can rate, within 0 to 100, and only launches that had an agent", async () => {
    const agentId = await registerAgent(ALICE)
    const { launchId } = await launchGreeter(BOB, agentId)
    const { launchId: agentless } = await launchGreeter(BOB, NO_AGENT, `0x${"00".repeat(31)}02`)

    expect((await agentHub.write(CAROL, "rate", [launchId, 50])).error).toBe("NotLauncher")
    expect((await agentHub.write(BOB, "rate", [launchId, 101])).error).toBe("InvalidScore")
    expect((await agentHub.write(BOB, "rate", [agentless, 50])).error).toBe("NoAgent")
    expect((await agentHub.write(BOB, "rate", [99n, 50])).error).toBe("UnknownLaunch")
    expect((await agentHub.write(BOB, "rate", [launchId, 0])).error).toBeUndefined()
    expect((await agentHub.write(BOB, "rate", [launchId, 100])).error).toBe("AlreadyRated")
  })

  test("an agent's owner cannot rate their own agent", async () => {
    const agentId = await registerAgent(ALICE)
    const { launchId } = await launchGreeter(ALICE, agentId)
    expect((await agentHub.write(ALICE, "rate", [launchId, 100])).error).toBe("SelfRating")

    // The check uses the current owner, so selling the agent does not unlock it for the buyer.
    const { launchId: bobs } = await launchGreeter(BOB, agentId)
    await identity.write(ALICE, "transferFrom", [ALICE, BOB, agentId])
    expect((await agentHub.write(BOB, "rate", [bobs, 100])).error).toBe("SelfRating")
  })

  test("a reputation registry that reverts does not block the rating", async () => {
    const agentId = await registerAgent(ALICE)
    const { launchId } = await launchGreeter(BOB, agentId)
    await reputation.write(DEPLOYER, "setMode", [1n])

    const result = await agentHub.write(BOB, "rate", [launchId, 60])
    expect(result.error).toBeUndefined()
    expect(eventsOf(result, hub.abi, "Rated")[0].mirrored).toBeFalse()
    expect((await agentHub.read<AgentStats>("getAgent", [agentId])).ratingTotal).toBe(60n)
  })

  test("a reputation registry that burns gas costs a bounded amount and does not block the rating", async () => {
    const agentId = await registerAgent(ALICE)
    const { launchId } = await launchGreeter(BOB, agentId)
    await reputation.write(DEPLOYER, "setMode", [2n])

    const result = await agentHub.write(BOB, "rate", [launchId, 60], { gas: 5_000_000n })
    expect(result.error).toBeUndefined()
    expect(eventsOf(result, hub.abi, "Rated")[0].mirrored).toBeFalse()
    expect(result.gasUsed).toBeLessThan(600_000n)
  })

  test("refuses to rate with too little gas to mirror, so estimation cannot starve the registry", async () => {
    const agentId = await registerAgent(ALICE)
    const { launchId } = await launchGreeter(BOB, agentId)

    const starved = await agentHub.write(BOB, "rate", [launchId, 60], { gas: 400_000n })
    expect(starved.error).toBe("InsufficientGas")
    const enough = await agentHub.write(BOB, "rate", [launchId, 60], { gas: 700_000n })
    expect(eventsOf(enough, hub.abi, "Rated")[0].mirrored).toBeTrue()
  })

  test("without a reputation registry, ratings are kept in the hub only", async () => {
    const bare = contractAt(evm, await evm.deploy(DEPLOYER, hub, [identity.address, zeroAddress]), hub.abi)
    const registered = await bare.write(ALICE, "registerAgent", [URI, 0n])
    const agentId = eventsOf(registered, hub.abi, "AgentListed")[0].agentId as bigint
    const launched = await bare.write(BOB, "launch", [agentId, SALT, greeterInitCode(BOB)])
    const launchId = eventsOf(launched, hub.abi, "Launched")[0].launchId as bigint

    const result = await bare.write(BOB, "rate", [launchId, 75], { gas: 200_000n })
    expect(result.error).toBeUndefined()
    expect(eventsOf(result, hub.abi, "Rated")[0].mirrored).toBeFalse()
  })
})

describe("tips and withdrawals", () => {
  test("tips are credited to a listed agent", async () => {
    const agentId = await registerAgent(ALICE)

    expect((await agentHub.write(BOB, "tip", [agentId])).error).toBe("NoValue")
    expect((await agentHub.write(BOB, "tip", [42n], { value: ONE })).error).toBe("AgentNotListed")
    expect((await agentHub.write(BOB, "tip", [NO_AGENT], { value: ONE })).error).toBe("AgentNotListed")

    const result = await agentHub.write(BOB, "tip", [agentId], { value: 2n * ONE })
    expect(eventsOf(result, hub.abi, "Tipped")[0]).toEqual({ agentId, amount: 2n * ONE, from: BOB })
    expect((await agentHub.read<AgentStats>("getAgent", [agentId])).balance).toBe(2n * ONE)
  })

  test("only the agent's owner withdraws, to any address they choose", async () => {
    const agentId = await registerAgent(ALICE)
    await agentHub.write(BOB, "tip", [agentId], { value: 2n * ONE })
    const recipient = account("fee1")

    expect((await agentHub.write(BOB, "withdraw", [agentId, BOB])).error).toBe("NotAgentOwner")
    expect((await agentHub.write(ALICE, "withdraw", [agentId, zeroAddress])).error).toBe("InvalidRecipient")

    const result = await agentHub.write(ALICE, "withdraw", [agentId, recipient])
    expect(eventsOf(result, hub.abi, "Withdrawn")[0]).toEqual({ agentId, amount: 2n * ONE, to: recipient })
    expect(await evm.balanceOf(recipient)).toBe(2n * ONE)
    expect(await evm.balanceOf(agentHub.address)).toBe(0n)

    const agent = await agentHub.read<AgentStats>("getAgent", [agentId])
    expect({ balance: agent.balance, earned: agent.earned }).toEqual({ balance: 0n, earned: 2n * ONE })
    expect((await agentHub.write(ALICE, "withdraw", [agentId, recipient])).error).toBe("NothingToWithdraw")
  })

  test("a recipient that refuses the payment leaves the balance in place", async () => {
    const agentId = await registerAgent(ALICE)
    await agentHub.write(BOB, "tip", [agentId], { value: ONE })
    const rejecting = await evm.deploy(DEPLOYER, fixtures.RejectsValue)
    const accepting = await evm.deploy(DEPLOYER, fixtures.AcceptsValue)

    expect((await agentHub.write(ALICE, "withdraw", [agentId, rejecting])).error).toBe("TransferFailed")
    expect((await agentHub.read<AgentStats>("getAgent", [agentId])).balance).toBe(ONE)
    expect((await agentHub.write(ALICE, "withdraw", [agentId, accepting])).error).toBeUndefined()
    expect(await evm.balanceOf(accepting)).toBe(ONE)
  })

  test("each agent can only take out its own balance", async () => {
    const first = await registerAgent(ALICE, ONE)
    const second = await registerAgent(BOB)
    await launchGreeter(CAROL, first, SALT, ONE)
    await agentHub.write(CAROL, "tip", [second], { value: 5n * ONE })
    expect(await evm.balanceOf(agentHub.address)).toBe(6n * ONE)

    await agentHub.write(ALICE, "withdraw", [first, ALICE])
    expect(await evm.balanceOf(agentHub.address)).toBe(5n * ONE)
    expect((await agentHub.write(ALICE, "withdraw", [second, ALICE])).error).toBe("NotAgentOwner")
    expect((await agentHub.read<AgentStats>("getAgent", [second])).balance).toBe(5n * ONE)
    expect(await agentHub.read<bigint>("totalValue")).toBe(6n * ONE)
  })

  test("the balance goes with the identity when it changes hands", async () => {
    const agentId = await registerAgent(ALICE)
    await agentHub.write(CAROL, "tip", [agentId], { value: ONE })
    await identity.write(ALICE, "transferFrom", [ALICE, BOB, agentId])

    expect((await agentHub.write(ALICE, "withdraw", [agentId, ALICE])).error).toBe("NotAgentOwner")
    expect((await agentHub.write(BOB, "withdraw", [agentId, BOB])).error).toBeUndefined()
  })
})

describe("a registry that misbehaves", () => {
  test("answers that are not one address read as no owner, and launches keep working", async () => {
    const agentId = await registerAgent(ALICE)
    await agentHub.write(BOB, "tip", [agentId], { value: ONE })

    /* eslint-disable no-await-in-loop -- each case changes the registry, then reads through it */
    for (const junkBytes of [64n, 31n, 32n]) {
      await identity.write(DEPLOYER, "setJunkAnswerBytes", [junkBytes])
      expect(await agentHub.read<Address>("agentOwner", [agentId])).toBe(zeroAddress)
      expect((await agentHub.read<AgentView[]>("getAgents", [0n, 10n]))[0].owner).toBe(zeroAddress)
      expect((await agentHub.write(ALICE, "withdraw", [agentId, ALICE])).error).toBe("NotAgentOwner")
    }
    /* eslint-enable no-await-in-loop */

    // Launching and tipping never ask the registry anything.
    await launchGreeter(BOB, agentId)
    expect((await agentHub.write(BOB, "tip", [agentId], { value: ONE })).error).toBeUndefined()

    await identity.write(DEPLOYER, "setJunkAnswerBytes", [0n])
    expect((await agentHub.write(ALICE, "withdraw", [agentId, ALICE])).error).toBeUndefined()
  })

  test("a registry that no longer exists reads as no owner", async () => {
    const agentId = await registerAgent(ALICE)
    await evm.destroy(identity.address)
    expect(await agentHub.read<Address>("agentOwner", [agentId])).toBe(zeroAddress)
    await launchGreeter(BOB, agentId)
  })
})

describe("paged reads", () => {
  test("pages clamp to what exists", async () => {
    await registerAgent(ALICE)
    await registerAgent(BOB)
    await registerAgent(CAROL)
    await launchGreeter(BOB, 0n, SALT)
    await launchGreeter(BOB, 1n, `0x${"00".repeat(31)}02`)

    expect((await agentHub.read<AgentView[]>("getAgents", [1n, 1n])).map(({ agentId }) => agentId)).toEqual([1n])
    expect((await agentHub.read<AgentView[]>("getAgents", [2n, 50n])).map(({ agentId }) => agentId)).toEqual([2n])
    expect(await agentHub.read<AgentView[]>("getAgents", [3n, 50n])).toEqual([])
    expect(await agentHub.read<AgentView[]>("getAgents", [0n, 0n])).toEqual([])
    expect((await agentHub.read<LaunchRecord[]>("getLaunches", [1n, 50n])).map(({ agentId }) => agentId)).toEqual([1n])
    expect(await agentHub.read<LaunchRecord[]>("getLaunches", [9n, 50n])).toEqual([])
    await expect(agentHub.read("getLaunch", [2n])).rejects.toThrow("UnknownLaunch")
  })
})

describe("gas", () => {
  test("recording a launch adds a modest overhead to the deployment itself", async () => {
    const agentId = await registerAgent(ALICE)
    const initCode = greeterInitCode(BOB)
    const direct = await evm.send({ data: initCode, from: BOB })
    const viaHub = await agentHub.write(BOB, "launch", [agentId, SALT, initCode])
    expect(viaHub.error).toBeUndefined()
    // Storage for the record and the counters; well under a cent on Metis.
    expect(viaHub.gasUsed - direct.gasUsed).toBeLessThan(220_000n)
  })

  test("the launch id and salt encodings match what the app computes off-chain", async () => {
    const initCode = greeterInitCode(BOB)
    const senderSalt = keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [BOB, SALT]))
    const expected = getContractAddress({
      bytecode: initCode,
      from: agentHub.address,
      opcode: "CREATE2",
      salt: senderSalt,
    })
    expect(await agentHub.read<Address>("predictLaunchAddress", [BOB, SALT, keccak256(initCode)])).toBe(expected)
  })
})
