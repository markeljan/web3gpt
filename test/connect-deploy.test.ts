import { afterAll, afterEach, beforeEach, expect, setSystemTime, test } from "bun:test"
import { getContractAddress } from "viem"
import type { DeployInput } from "@/lib/connect/schema"
import { fakeStore, identity, login } from "@/test/helpers/connect"
import {
  deployer,
  endpoints,
  httpSpy,
  resetNetwork,
  setEndpoints,
  simulation,
  waiting,
} from "@/test/helpers/connect-network"

const { authenticate, revokeGrant, activeGrant } = await import("@/lib/connect/oauth")
const { compile, runTests, findBuild } = await import("@/lib/connect/artifacts")
const { checkDeployedCode } = await import("@/lib/connect/check-code")
const { deployContract, deploymentStatus, readDeployment } = await import("@/lib/connect/deployments")
const { failure, keyFor, limit, spend } = await import("@/lib/connect/storage")
const { budgetOf } = await import("@/lib/connect/chain")
const { reserveAgentNonce } = await import("@/lib/solidity/agent-deployer")

const sepolia = 11_155_111
const amoy = 80_002
const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
// PRIVATE_SOURCE
contract Answer { function value() public pure returns (uint256) { return 42; } }`

beforeEach(() => {
  fakeStore.clear()
  identity.user = "123"
  resetNetwork(sepolia)
})
afterEach(() => {
  setSystemTime()
})
afterAll(() => httpSpy.mockRestore())

/** A signed-in person with a tested build. `deploy` answers with an error's code instead of throwing. */
async function ready(chainId: DeployInput["chainId"] = sepolia) {
  const grant = await authenticate((await login()).request)
  const { artifactId } = await compile(grant, { chainId, contractName: "Answer", source })
  const { testId = "" } = await runTests(grant, {
    artifactId,
    cases: [
      { call: "value()", expect: "success" },
      { call: "value()", expect: "return", returns: ["42"] },
    ],
  })
  const input = { artifactId, chainId, testId }
  const deploy = (requestId: string, changes: Partial<DeployInput> = {}): Promise<Record<string, unknown>> =>
    deployContract(grant, { ...input, requestId, ...changes }).catch(failure)
  const status = (id: string): Promise<Record<string, unknown>> => deploymentStatus(grant, id).catch(failure)
  return { grant, input, deploy, status }
}

/** How much of Sepolia's budget is left today, in gwei, for everyone and for one account. */
async function leftToday(owner: string) {
  const [everyone, account] = [`spend:${sepolia}:`, `spend:${sepolia}:${owner}:`].map((name) =>
    fakeStore.get<number>(keyFor(name + Math.floor(Date.now() / 86_400_000)))
  )
  const { daily, share } = budgetOf(sepolia)
  return { everyone: daily - ((await everyone) ?? 0), account: share - ((await account) ?? 0) }
}

test.each([
  ["Sepolia", sepolia],
  ["Polygon Amoy", amoy],
] as const)("one call on %s sends the transaction and answers with the contract's address", async (_name, chainId) => {
  resetNetwork(chainId)
  const { deploy, status } = await ready(chainId)
  const id = crypto.randomUUID()
  waiting.onPause = (count) => {
    simulation.receiptVisible = count === 3
  }
  const deployed = await deploy(id)
  expect(deployed).toMatchObject({
    status: "confirmed",
    deploymentId: id,
    deployer,
    address: getContractAddress({ from: deployer, nonce: 0n }),
    network: { chainId },
    contractName: "Answer",
    verification: "unrequested",
    // Both test calls passed, but only one of them checked a result.
    resultsChecked: 1,
  })
  expect(deployed.transactionUrl).toContain(`/tx/${deployed.transactionHash}`)
  expect(deployed.explorerUrl).toContain(`/address/${deployed.address}`)
  // Three rounds were enough, and nobody approved anything on the way.
  expect(waiting.count).toBe(3)
  expect(deployed).not.toHaveProperty("approvalUrl")
  const text = JSON.stringify(deployed)
  expect(text).not.toContain("PRIVATE_SOURCE")
  expect(text).not.toContain(process.env.DEPLOYER_PRIVATE_KEY ?? "missing")
  // Asking again with the same ID reads the same deployment.
  expect(await deploy(id)).toEqual(deployed)
  expect(await status(id)).toEqual(deployed)
  expect(simulation.sends).toBe(1)
  expect(simulation.publications).toBe(0)
})

test("the same call twice at once sends one transaction", async () => {
  const { deploy, status } = await ready()
  const id = crypto.randomUUID()
  simulation.receiptVisible = true
  const answers = await Promise.all([deploy(id), deploy(id)])
  expect(answers.map((answer) => answer.deploymentId)).toEqual([id, id])
  expect(answers.map((answer) => answer.status)).toContain("confirmed")
  expect(await status(id)).toMatchObject({ status: "confirmed" })
  expect(simulation.sends).toBe(1)
})

test("deployments at the same moment take turns with one wallet", async () => {
  const { deploy } = await ready()
  simulation.receiptVisible = true
  const answers = await Promise.all([deploy(crypto.randomUUID()), deploy(crypto.randomUUID())])
  expect(answers.map((answer) => answer.status)).toEqual(["confirmed", "confirmed"])
  expect(new Set(answers.map((answer) => answer.address)).size).toBe(2)
  expect(simulation.sends).toBe(2)
})

test("a nonce that the web chat holds is never signed twice, and the same request works afterwards", async () => {
  const { deploy, status } = await ready()
  const id = crypto.randomUUID()
  simulation.receiptVisible = true
  expect(await reserveAgentNonce(sepolia, deployer, 0)).toBe(true)
  expect(await deploy(id)).toMatchObject({ code: "BUSY" })
  expect(waiting.count).toBeGreaterThan(3)
  expect(simulation.sends).toBe(0)
  expect(await status(id)).toMatchObject({ code: "NOT_FOUND" })
  // It didn't use up the day's budget either.
  expect(await leftToday("123")).toEqual({ everyone: 250_000_000, account: 100_000_000 })
  // The web deployment never arrived, so its nonce is free again after five minutes.
  fakeStore.advance(301_000)
  expect(await deploy(id)).toMatchObject({ status: "confirmed", quote: { nonce: 0 } })
  expect(simulation.sends).toBe(1)
})

test("nothing is signed for a request that must not or cannot be deployed", async () => {
  const { grant, input, deploy, status } = await ready()
  const id = crypto.randomUUID()
  const cases: [string, () => Promise<Record<string, unknown>>][] = [
    ["FORBIDDEN", () => deployContract({ ...grant, scope: ["contracts.read"] }, { ...input, requestId: id })],
    ["NOT_FOUND", () => deployContract({ ...grant, clientId: "other" }, { ...input, requestId: crypto.randomUUID() })],
    ["WRONG_CHAIN", () => deploy(id, { chainId: amoy })],
    ["TEST_FAILED", () => deploy(id, { testId: `0x${"0".repeat(64)}` })],
  ]
  for (const [code, attempt] of cases) {
    // eslint-disable-next-line no-await-in-loop -- one attempt at a time, all with the same ID.
    expect(await attempt().catch(failure)).toMatchObject({ code })
  }
  const conditions: [string, () => void][] = [
    ["COST_LIMIT", () => Object.assign(simulation, { gas: 16_000_001 })],
    ["COST_LIMIT", () => Object.assign(simulation, { baseFeePerGas: 200_000_000_000n })],
    ["WALLET_EMPTY", () => Object.assign(simulation, { balance: 1000n })],
    ["CREATION_REVERTED", () => Object.assign(simulation, { creationReverts: true })],
    ["NETWORK_UNAVAILABLE", () => Object.assign(simulation, { chainId: 1 })],
  ]
  for (const [code, change] of conditions) {
    resetNetwork(sepolia)
    change()
    // eslint-disable-next-line no-await-in-loop -- one attempt at a time, all with the same ID.
    const refused = await deploy(id)
    expect(refused).toMatchObject({ code })
    expect(JSON.stringify(refused)).not.toContain("PRIVATE_REASON")
  }
  resetNetwork(sepolia)
  const pinned = process.env.W3GPT_CONNECT_AGENT
  delete process.env.W3GPT_CONNECT_AGENT
  expect(await deploy(id)).toMatchObject({ code: "DEPLOY_DISABLED" })
  process.env.W3GPT_CONNECT_AGENT = pinned
  expect(simulation.sends).toBe(0)
  expect(await status(id)).toMatchObject({ code: "NOT_FOUND" })
  // None of them used the ID up.
  simulation.receiptVisible = true
  expect(await deploy(id)).toMatchObject({ status: "confirmed" })
  // Now it stands for this deployment only.
  expect(await deploy(id, { testId: `0x${"0".repeat(64)}` })).toMatchObject({ code: "REQUEST_CONFLICT" })
  expect(simulation.sends).toBe(1)
})

test("a lost answer is read from the chain and never sent again", async () => {
  const { deploy, status } = await ready()
  const id = crypto.randomUUID()
  simulation.ambiguous = true
  const unsure = await deploy(id)
  expect(unsure).toMatchObject({ status: "unknown", message: expect.stringContaining("do not deploy again") })
  expect(JSON.stringify(unsure)).not.toContain("PRIVATE_TRANSPORT_ERROR")
  simulation.receiptVisible = true
  expect(await status(id)).toMatchObject({ status: "confirmed", transactionHash: unsure.transactionHash })
  expect(await deploy(id)).toMatchObject({ status: "confirmed" })
  expect(simulation.sends).toBe(1)
})

test("a transaction that the network never got is called off after five minutes", async () => {
  const { deploy, status } = await ready()
  const id = crypto.randomUUID()
  simulation.lost = true
  expect(await deploy(id)).toMatchObject({ status: "unknown" })
  simulation.lost = false
  expect(await status(id)).toMatchObject({ status: "unknown" })
  setSystemTime(Date.now() + 301_000)
  expect(await status(id)).toMatchObject({
    status: "dropped",
    message: expect.stringContaining("nothing was deployed"),
  })
  // The old ID stays closed, and a new one uses the free nonce.
  expect(await deploy(id)).toMatchObject({ status: "dropped" })
  expect(simulation.sends).toBe(1)
  simulation.receiptVisible = true
  expect(await deploy(crypto.randomUUID())).toMatchObject({ status: "confirmed", quote: { nonce: 0 } })
  expect(simulation.sends).toBe(2)
})

test("one node that forgot a transaction doesn't call it off", async () => {
  const { deploy, status } = await ready()
  const id = crypto.randomUUID()
  expect(await deploy(id)).toMatchObject({ status: "pending" })
  setSystemTime(Date.now() + 301_000)
  // Another node still counts it as waiting, so a new deployment would be a second one.
  simulation.forgotten = true
  expect(await status(id)).toMatchObject({ status: "pending" })
  simulation.receiptVisible = true
  simulation.forgotten = false
  expect(await status(id)).toMatchObject({ status: "confirmed" })
})

test("a transaction whose nonce went to another one is called off", async () => {
  const { deploy, status } = await ready()
  const id = crypto.randomUUID()
  simulation.lost = true
  expect(await deploy(id)).toMatchObject({ status: "unknown" })
  setSystemTime(Date.now() + 301_000)
  simulation.nonce = 1
  expect(await status(id)).toMatchObject({ status: "dropped" })
})

test.each(["code", "transaction"] as const)(
  "a node that is a block behind with the %s doesn't make a good contract look wrong",
  async (behind) => {
    const { deploy } = await ready()
    Object.assign(simulation, { behind, receiptVisible: true })
    waiting.onPause = (count) => {
      simulation.behind = count < 3 ? behind : undefined
    }
    expect(await deploy(crypto.randomUUID())).toMatchObject({ status: "confirmed" })
    expect(waiting.count).toBe(3)
  }
)

test("revoking the connection stops a deployment that still waits for its turn", async () => {
  const { grant, deploy } = await ready()
  simulation.receiptVisible = true
  await reserveAgentNonce(sepolia, deployer, 0)
  waiting.onPause = (count) => {
    if (count === 2) {
      revoked = revokeGrant(grant.owner, grant.id)
      simulation.nonce = 1
    }
  }
  let revoked: Promise<unknown> | undefined
  expect(await deploy(crypto.randomUUID())).toMatchObject({ code: "UNAUTHORIZED" })
  await revoked
  expect(simulation.sends).toBe(0)
  // The nonce is still free for others, and nothing was counted.
  expect(await reserveAgentNonce(sepolia, deployer, 1)).toBe(true)
  expect(await leftToday(grant.owner)).toEqual({ everyone: 250_000_000, account: 100_000_000 })
})

test("a slow or failed creation is reported as it is", async () => {
  const { deploy, status } = await ready()
  const id = crypto.randomUUID()
  // The assistant gets an answer in time, whatever the network does.
  expect(await deploy(id)).toMatchObject({ status: "pending", message: expect.stringContaining("do not deploy again") })
  setSystemTime(Date.now() + 301_000)
  expect(await status(id)).toMatchObject({ status: "pending" })
  Object.assign(simulation, { receiptVisible: true, revert: true })
  expect(await status(id)).toMatchObject({ status: "reverted" })
  Object.assign(simulation, { revert: false, alteredRuntime: true })
  expect(await status(id)).toMatchObject({ status: "mismatch" })
  Object.assign(simulation, { alteredRuntime: false, reorg: true })
  expect(await status(id)).toMatchObject({ status: "pending" })
  simulation.reorg = false
  expect(await status(id)).toMatchObject({ status: "confirmed" })
  expect(simulation.sends).toBe(1)
})

test("one account can't use up the day for everyone, and only the real cost counts", async () => {
  const mine = await ready()
  identity.user = "456"
  const theirs = await ready()
  simulation.receiptVisible = true
  // 0.0006375 ETH at most for this contract, and 0.00009 for the gas it took in the end.
  expect(await mine.deploy(crypto.randomUUID())).toMatchObject({ status: "confirmed", costWei: "90112000000000" })
  const left = { everyone: 250_000_000 - 90_112, account: 100_000_000 - 90_112 }
  expect(await leftToday("123")).toEqual(left)
  // Looking at it again changes nothing.
  const id = crypto.randomUUID()
  await theirs.deploy(id)
  await theirs.status(id)
  expect(await leftToday("456")).toEqual({ ...left, everyone: 250_000_000 - 2 * 90_112 })

  await spend(sepolia, "123", 99_500_000, budgetOf(sepolia))
  expect(await mine.deploy(crypto.randomUUID())).toMatchObject({ code: "DAILY_LIMIT" })
  expect(await theirs.deploy(crypto.randomUUID())).toMatchObject({ status: "confirmed" })
  expect(simulation.sends).toBe(3)
  // A failed creation costs its gas too. One that never arrived costs nothing.
  const before = await leftToday("456")
  simulation.revert = true
  expect(await theirs.deploy(crypto.randomUUID())).toMatchObject({ status: "reverted" })
  Object.assign(simulation, { lost: true, revert: false })
  const lost = crypto.randomUUID()
  expect(await theirs.deploy(lost)).toMatchObject({ status: "unknown" })
  expect((await leftToday("456")).account).toBeLessThan(before.account - 2 * 90_112)
  const later = Date.now() + 301_000
  setSystemTime(later)
  expect(await theirs.status(lost)).toMatchObject({ status: "dropped" })
  expect((await leftToday("456")).account).toBe(before.account - 90_112)
})

const publicnode = "polygon-amoy-bor-rpc.publicnode.com"
const nodies = "polygon-amoy-public.nodies.app"
const broadcasts = () => endpoints.asked.filter(({ method }) => method === "eth_sendRawTransaction")
const hostsAsked = () => [...new Set(endpoints.asked.map(({ host }) => host))]

test.each([
  ["answers nothing", () => true],
  ["only says which chain it is", (method: string) => method !== "eth_chainId"],
  ["can't estimate or read blocks", (method: string) => ["eth_estimateGas", "eth_getBlockByNumber"].includes(method)],
])("the next endpoint takes over from one that %s", async (_name, fails) => {
  resetNetwork(amoy)
  setEndpoints([publicnode, nodies])
  const { grant, input, deploy, status } = await ready(amoy)
  endpoints.refuse = (host, method) => host === publicnode && fails(method)
  simulation.receiptVisible = true
  const deploymentId = crypto.randomUUID()
  const deployed = await deploy(deploymentId)
  expect(deployed).toMatchObject({ status: "confirmed", quote: { nonce: 0 } })
  // The one that estimated the transaction also sends it.
  expect(broadcasts()).toEqual([{ host: nodies, method: "eth_sendRawTransaction" }])
  expect(await status(deploymentId)).toEqual(deployed)
  const { artifactId } = input
  const chainId = amoy
  expect(await readDeployment(grant, { deploymentId, artifactId, chainId, call: "value()" })).toMatchObject({
    returns: ["42"],
  })
  const { address, transactionHash } = deployed as { address: string; transactionHash: string }
  expect(await checkDeployedCode(grant, { artifactId, chainId, address, transactionHash })).toMatchObject({
    status: "creation_match",
  })
  expect(hostsAsked()).toEqual([publicnode, nodies])
})

test("another endpoint is not asked for a refusal, for a transaction again, or after a long wait", async () => {
  resetNetwork(amoy)
  setEndpoints([publicnode, nodies])
  const { deploy } = await ready(amoy)
  simulation.creationReverts = true
  expect(await deploy(crypto.randomUUID())).toMatchObject({ code: "CREATION_REVERTED" })
  simulation.creationReverts = false
  // Whether the network has the transaction is unknown now, and sending it again is no way to find out.
  endpoints.refuse = (_host, method) => method === "eth_sendRawTransaction"
  const id = crypto.randomUUID()
  expect(await deploy(id)).toMatchObject({ status: "unknown" })
  endpoints.refuse = undefined
  expect(await deploy(id)).toMatchObject({ status: "unknown" })
  expect(broadcasts()).toEqual([{ host: publicnode, method: "eth_sendRawTransaction" }])
  endpoints.refuse = () => {
    setSystemTime(Date.now() + 12_001)
    return true
  }
  expect(await deploy(crypto.randomUUID())).toMatchObject({ code: "NETWORK_UNAVAILABLE" })
  expect(hostsAsked()).toEqual([publicnode])
})

test("a network without an answer costs nothing, and the operator's endpoint stays the only one", async () => {
  const { deploy, status } = await ready()
  const id = crypto.randomUUID()
  endpoints.refuse = () => true
  const refused = await deploy(id)
  expect(refused).toMatchObject({ code: "NETWORK_UNAVAILABLE", message: expect.stringContaining("Nothing was sent") })
  expect(JSON.stringify(refused)).not.toContain("PRIVATE_TRANSPORT_ERROR")
  expect(await status(id)).toMatchObject({ code: "NOT_FOUND" })
  expect(await leftToday("123")).toEqual({ everyone: 250_000_000, account: 100_000_000 })
  expect(fakeStore.keys().filter((key) => key.startsWith("ratelimit:deploy:") || key.startsWith("agent:"))).toEqual([])
  expect(hostsAsked()).toEqual(["rpc.invalid"])
  endpoints.refuse = undefined
  simulation.receiptVisible = true
  expect(await deploy(id)).toMatchObject({ status: "confirmed", quote: { nonce: 0 } })
  expect(simulation.sends).toBe(1)
})

test("each account has an hourly limit, and each network a daily budget for everyone", async () => {
  const { deploy } = await ready()
  simulation.receiptVisible = true
  // Only 0.0005 ETH are left for today, less than this contract can cost.
  await Promise.all(["1", "2"].map((owner) => spend(sepolia, owner, 99_750_000, budgetOf(sepolia))))
  await spend(sepolia, "3", 50_000_000, budgetOf(sepolia))
  expect(await deploy(crypto.randomUUID())).toMatchObject({ code: "DAILY_LIMIT" })
  expect(simulation.sends).toBe(0)
  simulation.gas = 60_000
  expect(await deploy(crypto.randomUUID())).toMatchObject({ status: "confirmed" })
  // What costs too much for the wallet is no attempt. The web chat counts in the same place.
  simulation.gas = 16_000_001
  expect(await deploy(crypto.randomUUID())).toMatchObject({ code: "COST_LIMIT" })
  simulation.gas = 150_000
  for (let attempt = 3; attempt <= 10; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop -- counts one attempt after the other.
    expect(await deploy(crypto.randomUUID())).toMatchObject({ code: "DAILY_LIMIT" })
  }
  simulation.gas = 60_000
  expect(await deploy(crypto.randomUUID())).toMatchObject({ code: "DEPLOY_LIMIT" })
  expect(fakeStore.keys().some((key) => key.startsWith("ratelimit:deploy:testnet:user:123:"))).toBe(true)
  setSystemTime(Date.now() + 86_400_000)
  const tomorrow = await ready()
  expect(await tomorrow.deploy(crypto.randomUUID())).toMatchObject({ status: "confirmed" })
  expect(simulation.sends).toBe(2)
})

test("a deployment belongs to one account and connection, and its records expire", async () => {
  const { grant, input, deploy } = await ready()
  const id = crypto.randomUUID()
  simulation.receiptVisible = true
  expect(await deploy(id)).toMatchObject({ status: "confirmed" })
  await expect(deploymentStatus({ ...grant, owner: "999" }, id)).rejects.toThrow()
  await expect(deploymentStatus({ ...grant, clientId: "other" }, id)).rejects.toThrow()
  await expect(findBuild({ ...grant, owner: "999" }, input.artifactId)).rejects.toThrow()
  await expect(findBuild({ ...grant, clientId: "other" }, input.artifactId)).rejects.toThrow()
  await revokeGrant(grant.owner, grant.id)
  expect(await activeGrant(grant.id)).toBeNull()
  await limit("tiny", "sample", 1)
  await expect(limit("tiny", "sample", 1)).rejects.toThrow()
  fakeStore.advance(86_401_000)
  await expect(findBuild(grant, input.artifactId)).rejects.toThrow()
  await expect(deploymentStatus(grant, id)).rejects.toThrow()
})
