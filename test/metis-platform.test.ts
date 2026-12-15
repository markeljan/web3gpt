import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test"
import type { Address, Chain, Hex } from "viem"
import { custom, encodeDeployData, encodeFunctionData, getAddress, parseEther } from "viem"
import { metis, metisSepolia } from "viem/chains"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { CANONICAL_AGENT_HUBS, NO_AGENT } from "@/lib/agent-hub/config"
import { FakeRedis } from "@/test/helpers/fake-redis"
import { MetisChain } from "@/test/helpers/metis-chain"

// The agents platform against a whole Metis-like chain in memory: the committed
// hub build is deployed through the deterministic proxy, wallets send real
// transactions to it, and the app's own code (hub reads, platform, routes)
// reads the chain through viem exactly as it does in production. Only Redis,
// the session and the RPC transport are stand-ins.

const HUB = CANONICAL_AGENT_HUBS[metis.id]
const account = (label: string): Address => getAddress(`0x${label.padStart(40, "0")}`)
const FUNDER = account("f00d")
const ALICE = account("a11ce")
const BOB = account("b0b")
const CAROL = account("ca201")
const ONE = 10n ** 18n
const FEE = parseEther("0.05")
const NEW_AGENT_ID_REGEX = /^agent_[0-9a-f]{32}$/u

const redis = new FakeRedis()
const chains = new Map<number, MetisChain>()
let sessionUserId: string | null = null

mock.module("server-only", () => ({}))
mock.module("@/lib/redis", () => ({ redis }))
mock.module("@/lib/auth", () => ({
  getSession: () => Promise.resolve(sessionUserId ? { user: { id: sessionUserId } } : null),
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

const { getAgentHubStatus, isAgentHubLive, resetAgentHubLiveCache } = await import("@/lib/agent-hub/client")
const { getHubSnapshot } = await import("@/lib/agent-hub/reads")
const { getPlatform } = await import("@/lib/agent-hub/platform")
const { findAgentById } = await import("@/lib/data/agents")
const { storeAgentDirect } = await import("@/lib/data/kv")
const { getOnchainAgentId, getOnchainAgentLink } = await import("@/lib/data/onchain-agents")
const { POST: draftRoute } = await import("@/app/api/metis/agents/draft/route")
const { POST: claimRoute } = await import("@/app/api/metis/agents/claim/route")
const { GET: statsRoute } = await import("@/app/api/metis/stats/route")
const { GET: profilesRoute } = await import("@/app/api/metis/agents/route")
const { GET: registrationRoute } = await import("@/app/api/agents/[id]/registration/route")

type Json = Record<string, unknown>

let requests = 0
/** Every request comes from its own address unless a test says otherwise, so rate limits stay out of the way. */
const nextIp = () => {
  requests += 1
  return `10.0.${Math.floor(requests / 250)}.${requests % 250}`
}

const post = async (
  route: (request: Request) => Promise<Response>,
  body: unknown,
  ip = nextIp()
): Promise<{ body: Json; response: Response; status: number }> => {
  const response = await route(
    new Request("https://w3gpt.ai/api/test", {
      body: typeof body === "string" ? body : JSON.stringify(body),
      headers: { "content-type": "application/json", "x-real-ip": ip },
      method: "POST",
    })
  )
  return { body: (await response.json()) as Json, response, status: response.status }
}

const getStats = async (query = "") => {
  const response = await statsRoute(
    new Request(`https://w3gpt.ai/api/metis/stats${query}`, { headers: { "x-real-ip": nextIp() } })
  )
  return { body: (await response.json()) as Json, response, status: response.status }
}

/** The agent profiles API, as metis.fun calls it. */
const getProfiles = async (query: string, ip = nextIp()) => {
  const response = await profilesRoute(
    new Request(`https://w3gpt.ai/api/metis/agents${query}`, { headers: { "x-real-ip": ip } })
  )
  return { body: (await response.json()) as Json, response, status: response.status }
}

const getRegistration = async (agentId: string) => {
  const response = await registrationRoute(
    new Request(`https://w3gpt.ai/api/agents/${agentId}/registration`, { headers: { "x-real-ip": nextIp() } }),
    { params: Promise.resolve({ id: agentId }) }
  )
  return { body: (await response.json()) as Json, response, status: response.status }
}

/** A Metis Andromeda stand-in with the registries in place and, unless told otherwise, the hub deployed. */
const startChain = async ({ deployHub = true }: { deployHub?: boolean } = {}): Promise<MetisChain> => {
  const chain = await MetisChain.create(metis.id)
  await Promise.all([FUNDER, ALICE, BOB, CAROL].map((address) => chain.evm.fund(address, 1000n * ONE)))
  await chain.installHubPrerequisites(HUB, FUNDER)
  if (deployHub) {
    const deployed = await chain.deployHub(HUB, FUNDER)
    expect(deployed.result.ok).toBe(true)
  }
  chains.set(metis.id, chain)
  return chain
}

/** Sends a hub call from a wallet, the way a wallet would. */
const hubWrite = (
  chain: MetisChain,
  from: Address,
  call: Parameters<typeof encodeFunctionData<typeof agentHubAbi>>[0],
  value = 0n
) => chain.transact({ data: encodeFunctionData(call), from, to: HUB.address, value })

const NEW_AGENT = {
  description: "Writes and explains ERC-4626 vaults for Metis",
  instructions: "You are a Solidity engineer who specialises in tokenised vaults. Ask for the asset first.",
  name: "Vault Builder",
}

/** The whole publish flow for a new agent: draft, the wallet's registration, claim. */
const publishAgent = async (chain: MetisChain, owner: Address, fee = 0n, fields: Json = NEW_AGENT) => {
  const draft = await post(draftRoute, { chainId: metis.id, ownerAddress: owner, ...fields })
  expect(draft.status).toBe(200)
  const agentId = draft.body.agentId as string
  const registered = await hubWrite(chain, owner, {
    abi: agentHubAbi,
    args: [draft.body.agentUri as string, fee],
    functionName: "registerAgent",
  })
  expect(registered.result.ok).toBe(true)
  const claim = await post(claimRoute, { agentId, chainId: metis.id, txHash: registered.hash })
  expect(claim.status).toBe(200)
  return { agentId, onchainAgentId: claim.body.onchainAgentId as string }
}

// A contract with no constructor arguments, as init code: PUSH1 0 PUSH1 0 RETURN would deploy
// nothing, so this returns one STOP byte as its runtime code.
const TINY_INIT_CODE = encodeDeployData({ abi: [], bytecode: "0x6001600c60003960016000f300" })

beforeEach(() => {
  redis.clear()
  chains.clear()
  resetAgentHubLiveCache()
  sessionUserId = null
})

describe("before the hub is deployed", () => {
  test("the chain is asked, and everything falls back", async () => {
    await startChain({ deployHub: false })

    expect(await getAgentHubStatus(metis.id)).toBe("not-deployed")
    expect(await isAgentHubLive(metis.id)).toBe(false)

    const snapshot = await getHubSnapshot(metis.id)
    expect(snapshot).toMatchObject({ agents: [], hubAddress: HUB.address, launches: [], status: "not-deployed" })

    const stats = await getStats()
    expect(stats.status).toBe(200)
    expect(stats.body.hub).toMatchObject({ address: HUB.address, status: "not-deployed" })
    expect(stats.body.totals).toEqual({ agents: 0, launchers: 0, launches: 0, valueWei: "0" })

    const draft = await post(draftRoute, { chainId: metis.id, ownerAddress: ALICE, ...NEW_AGENT })
    expect(draft.status).toBe(409)
    expect(draft.body.code).toBe("hub_not_live")
  })

  test("a chain that does not answer is unavailable, not undeployed", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => undefined)
    try {
      expect(await getAgentHubStatus(metis.id)).toBe("unreachable")
      expect((await getHubSnapshot(metis.id))?.status).toBe("unavailable")

      const draft = await post(draftRoute, { chainId: metis.id, ownerAddress: ALICE, ...NEW_AGENT })
      expect(draft.status).toBe(503)
      expect(draft.body.code).toBe("chain_unreachable")
    } finally {
      warn.mockRestore()
    }
  })

  test("the app notices the deployment without a restart or configuration", async () => {
    const chain = await startChain({ deployHub: false })
    expect(await isAgentHubLive(metis.id, 1000)).toBe(false)

    await chain.deployHub(HUB, FUNDER)
    // The "not deployed" answer is reused for half a minute, then the chain is asked again.
    expect(await isAgentHubLive(metis.id, 20_000)).toBe(false)
    expect(await isAgentHubLive(metis.id, 32_000)).toBe(true)
  })

  test("chains without a hub have no platform", async () => {
    expect(await getAgentHubStatus(137)).toBeNull()
    expect(await getHubSnapshot(137)).toBeNull()
    expect(await getPlatform(137)).toBeNull()
  })
})

describe("the deployed hub", () => {
  test("is at the address the app is configured with, on both Metis chains", async () => {
    const chain = await startChain()
    expect(await chain.evm.codeOf(HUB.address)).not.toBe("0x")
    expect(await isAgentHubLive(metis.id)).toBe(true)

    const sepoliaHub = CANONICAL_AGENT_HUBS[metisSepolia.id]
    const sepolia = await MetisChain.create(metisSepolia.id)
    await sepolia.evm.fund(FUNDER, ONE)
    await sepolia.installHubPrerequisites(sepoliaHub, FUNDER)
    await sepolia.deployHub(sepoliaHub, FUNDER)
    chains.set(metisSepolia.id, sepolia)
    expect(await sepolia.evm.codeOf(sepoliaHub.address)).not.toBe("0x")
    expect((await getHubSnapshot(metisSepolia.id))?.status).toBe("live")

    const stats = await getStats("?chain=59902")
    expect(stats.body).toMatchObject({ chainId: metisSepolia.id, hub: { address: sepoliaHub.address, status: "live" } })
  })

  test("an empty hub is live with nothing in it", async () => {
    await startChain()
    const platform = await getPlatform(metis.id)
    expect(platform).toMatchObject({
      agents: [],
      launches: [],
      status: "live",
      totals: { agents: 0, launchers: 0, launches: 0, value: "0" },
    })
  })
})

describe("publishing an agent", () => {
  test("a wallet publishes a new agent in one transaction", async () => {
    const chain = await startChain()

    const draft = await post(draftRoute, {
      chainId: metis.id,
      creator: "Alice",
      ownerAddress: ALICE.toLowerCase(),
      ...NEW_AGENT,
    })
    expect(draft.status).toBe(200)
    const agentId = draft.body.agentId as string
    expect(agentId).toMatch(NEW_AGENT_ID_REGEX)
    expect(draft.body).toMatchObject({
      agentUri: `https://w3gpt.ai/api/agents/${agentId}/registration`,
      chainId: metis.id,
      hubAddress: HUB.address,
      ownerAddress: ALICE,
    })

    // Drafted, not published: no agent record, but the registration file already answers,
    // because the registry may be read as soon as the transaction is mined.
    expect(await findAgentById(agentId)).toBeNull()
    const pending = await getRegistration(agentId)
    expect(pending.status).toBe(200)
    expect(pending.body).toMatchObject({ name: NEW_AGENT.name, registrations: [] })

    const registered = await hubWrite(chain, ALICE, {
      abi: agentHubAbi,
      args: [draft.body.agentUri as string, FEE],
      functionName: "registerAgent",
    })
    expect(registered.result.ok).toBe(true)

    const claim = await post(claimRoute, { agentId, chainId: metis.id, txHash: registered.hash })
    expect(claim.status).toBe(200)
    expect(claim.body).toEqual({ agentId, chainId: metis.id, onchainAgentId: "0", owner: ALICE })

    // The agent is a normal Web3GPT agent now, created by the wallet.
    const agent = await findAgentById(agentId)
    expect(agent).toMatchObject({
      creator: "Alice",
      description: NEW_AGENT.description,
      id: agentId,
      instructions: NEW_AGENT.instructions,
      name: NEW_AGENT.name,
      userId: `wallet:${ALICE.toLowerCase()}`,
    })
    expect(agent?.toolNames).toContain("deployContract")
    expect(await getOnchainAgentId(agentId, metis.id)).toBe("0")
    expect(await getOnchainAgentLink(metis.id, "0")).toMatchObject({ agentId, owner: ALICE, txHash: registered.hash })

    // The registration file points back at the identity, and never carries the instructions.
    const file = await getRegistration(agentId)
    expect(file.body).toMatchObject({
      active: true,
      name: NEW_AGENT.name,
      registrations: [{ agentId: 0, agentRegistry: `eip155:1088:${HUB.identityRegistry}` }],
      type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    })
    expect(JSON.stringify(file.body)).not.toContain("tokenised vaults")

    // The platform shows the on-chain numbers next to the agent's name.
    const platform = await getPlatform(metis.id)
    expect(platform?.totals.agents).toBe(1)
    expect(platform?.agents[0]).toMatchObject({
      launches: 0,
      launchFee: FEE.toString(),
      onchainAgentId: "0",
      owner: ALICE,
      profile: { id: agentId, name: NEW_AGENT.name },
    })
    expect(JSON.stringify(platform)).not.toContain("tokenised vaults")

    const stats = await getStats()
    expect((stats.body.agents as Json[])[0]).toMatchObject({
      chatUrl: `https://w3gpt.ai/?a=${agentId}`,
      launchFeeWei: FEE.toString(),
      name: NEW_AGENT.name,
      onchainAgentId: "0",
      registrationUrl: `https://w3gpt.ai/api/agents/${agentId}/registration`,
    })
    expect(JSON.stringify(stats.body)).not.toContain("tokenised vaults")
  })

  test("recording twice gives the same answer", async () => {
    const chain = await startChain()
    const draft = await post(draftRoute, { chainId: metis.id, ownerAddress: ALICE, ...NEW_AGENT })
    const agentId = draft.body.agentId as string
    const registered = await hubWrite(chain, ALICE, {
      abi: agentHubAbi,
      args: [draft.body.agentUri as string, 0n],
      functionName: "registerAgent",
    })

    const [first, second] = await Promise.all([
      post(claimRoute, { agentId, chainId: metis.id, txHash: registered.hash }),
      post(claimRoute, { agentId, chainId: metis.id, txHash: registered.hash }),
    ])
    // One records it; the other either waited its turn or was told it is being recorded.
    expect([first.status, second.status].sort()).toContain(200)
    const later = await post(claimRoute, { agentId, chainId: metis.id, txHash: registered.hash })
    expect(later.status).toBe(200)
    expect(later.body).toMatchObject({ agentId, onchainAgentId: "0" })
    expect((await getPlatform(metis.id))?.agents).toHaveLength(1)
  })

  test("another wallet cannot complete someone's draft", async () => {
    const chain = await startChain()
    const draft = await post(draftRoute, { chainId: metis.id, ownerAddress: ALICE, ...NEW_AGENT })
    const agentId = draft.body.agentId as string
    const agentUri = draft.body.agentUri as string

    // Bob registers Alice's registration URL himself. On-chain that works: URLs are not exclusive.
    const squat = await hubWrite(chain, BOB, { abi: agentHubAbi, args: [agentUri, 0n], functionName: "registerAgent" })
    expect(squat.result.ok).toBe(true)
    const stolen = await post(claimRoute, { agentId, chainId: metis.id, txHash: squat.hash })
    expect(stolen.status).toBe(400)
    expect(stolen.body.code).toBe("registration_mismatch")
    expect(await findAgentById(agentId)).toBeNull()

    // A registration of some other URL by the right wallet is not this agent either.
    const other = await hubWrite(chain, ALICE, {
      abi: agentHubAbi,
      args: ["https://example.com/agent.json", 0n],
      functionName: "registerAgent",
    })
    expect((await post(claimRoute, { agentId, chainId: metis.id, txHash: other.hash })).body.code).toBe(
      "registration_mismatch"
    )

    // Nor is a hub transaction that registers nothing, or one that reverted.
    const tip = await hubWrite(chain, ALICE, { abi: agentHubAbi, args: [0n], functionName: "tip" }, 1n)
    expect(tip.result.ok).toBe(true)
    expect((await post(claimRoute, { agentId, chainId: metis.id, txHash: tip.hash })).status).toBe(400)
    const reverted = await hubWrite(chain, ALICE, { abi: agentHubAbi, args: ["", 0n], functionName: "registerAgent" })
    expect(reverted.result.ok).toBe(false)
    expect((await post(claimRoute, { agentId, chainId: metis.id, txHash: reverted.hash })).status).toBe(400)

    // Alice's own registration still completes the draft, as the agent the draft named.
    const real = await hubWrite(chain, ALICE, { abi: agentHubAbi, args: [agentUri, 0n], functionName: "registerAgent" })
    const claim = await post(claimRoute, { agentId, chainId: metis.id, txHash: real.hash })
    expect(claim.status).toBe(200)
    expect(claim.body).toMatchObject({ onchainAgentId: "2", owner: ALICE })

    // Bob's squat is on the hub, but it has no name here: only Alice's identity is linked to the agent.
    const platform = await getPlatform(metis.id)
    const named = platform?.agents.filter((agent) => agent.profile)
    expect(named).toHaveLength(1)
    expect(named?.[0]).toMatchObject({ onchainAgentId: "2", owner: ALICE })
  })

  test("only its creator can publish an agent that already exists", async () => {
    const chain = await startChain()
    await storeAgentDirect({
      creator: "markeljan",
      description: "An existing agent",
      id: "agent_existing",
      imageUrl: "/assets/agent-factory.png",
      instructions: "Existing instructions that must not change.",
      name: "Existing",
      toolNames: ["deployContract"],
      userId: "1001",
    })
    const request = { agentId: "agent_existing", chainId: metis.id, ownerAddress: ALICE }

    const anonymous = await post(draftRoute, request)
    expect(anonymous.status).toBe(403)
    expect(anonymous.body.code).toBe("not_creator")

    sessionUserId = "2002"
    expect((await post(draftRoute, request)).status).toBe(403)

    sessionUserId = "1001"
    const draft = await post(draftRoute, request)
    expect(draft.status).toBe(200)
    expect(draft.body.agentId).toBe("agent_existing")

    const registered = await hubWrite(chain, ALICE, {
      abi: agentHubAbi,
      args: [draft.body.agentUri as string, 0n],
      functionName: "registerAgent",
    })
    // Recording needs no session: the chain says who registered what.
    sessionUserId = null
    const claim = await post(claimRoute, { agentId: "agent_existing", chainId: metis.id, txHash: registered.hash })
    expect(claim.status).toBe(200)
    expect(await findAgentById("agent_existing")).toMatchObject({
      instructions: "Existing instructions that must not change.",
      userId: 1001,
    })

    sessionUserId = "1001"
    const again = await post(draftRoute, request)
    expect(again.status).toBe(409)
    expect(again.body.code).toBe("already_registered")

    const missing = await post(draftRoute, { ...request, agentId: "agent_nope" })
    expect(missing.status).toBe(404)
    expect(missing.body.code).toBe("agent_not_found")
  })

  test("a built-in agent can only be published by the account that owns it", async () => {
    await startChain()
    sessionUserId = "2002"
    const draft = await post(draftRoute, { agentId: "agent_web3gpt", chainId: metis.id, ownerAddress: BOB })
    expect(draft.status).toBe(403)
  })

  test("invalid drafts are refused before anything is stored", async () => {
    await startChain()
    const valid = { chainId: metis.id, ownerAddress: ALICE, ...NEW_AGENT }

    expect((await post(draftRoute, { ...valid, chainId: 137 })).body.code).toBe("unsupported_chain")
    expect((await post(draftRoute, { ...valid, ownerAddress: "0x1234" })).body.code).toBe("invalid_owner")
    expect((await post(draftRoute, { ...valid, name: "x" })).body.code).toBe("invalid_agent")
    expect((await post(draftRoute, { ...valid, instructions: "too short" })).body.code).toBe("invalid_agent")
    expect((await post(draftRoute, { ...valid, imageUrl: "javascript:alert(1)" })).body.code).toBe("invalid_agent")
    expect((await post(draftRoute, "not json")).status).toBe(400)
    expect((await post(draftRoute, { ...valid, instructions: "x".repeat(40_000) })).status).toBe(413)
    expect(redis.keys().filter((key) => key.startsWith("agent-draft:"))).toEqual([])
  })

  test("a draft expires after an hour", async () => {
    const chain = await startChain()
    const draft = await post(draftRoute, { chainId: metis.id, ownerAddress: ALICE, ...NEW_AGENT })
    const agentId = draft.body.agentId as string
    const registered = await hubWrite(chain, ALICE, {
      abi: agentHubAbi,
      args: [draft.body.agentUri as string, 0n],
      functionName: "registerAgent",
    })

    redis.advance(61 * 60 * 1000)
    expect((await getRegistration(agentId)).status).toBe(404)
    const claim = await post(claimRoute, { agentId, chainId: metis.id, txHash: registered.hash })
    expect(claim.status).toBe(404)
    expect(claim.body.code).toBe("draft_not_found")
    expect(await findAgentById(agentId)).toBeNull()
  })

  test("claims need a known chain, an agent id and a transaction hash", async () => {
    await startChain()
    const hash = `0x${"ab".repeat(32)}`
    expect((await post(claimRoute, { agentId: "agent_x", chainId: 137, txHash: hash })).body.code).toBe(
      "unsupported_chain"
    )
    expect((await post(claimRoute, { agentId: "agent_x", chainId: metis.id, txHash: "0x12" })).status).toBe(400)
    expect((await post(claimRoute, { chainId: metis.id, txHash: hash })).status).toBe(400)
    expect((await post(claimRoute, { agentId: "agent_x", chainId: metis.id, txHash: hash })).body.code).toBe(
      "draft_not_found"
    )
  })

  test("drafts are limited per address", async () => {
    await startChain()
    const body = { chainId: metis.id, ownerAddress: ALICE, ...NEW_AGENT }
    const statuses: number[] = []
    for (let attempt = 0; attempt < 11; attempt += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: the limit counts requests in order
      statuses.push((await post(draftRoute, body, "203.0.113.7")).status)
    }
    expect(statuses.slice(0, 10)).toEqual(new Array(10).fill(200))
    expect(statuses[10]).toBe(429)
    // Someone else is not affected.
    expect((await post(draftRoute, body, "203.0.113.8")).status).toBe(200)
  })
})

describe("what the platform shows", () => {
  /** Two published agents, one identity listed without Web3GPT, and three launches. */
  const seed = async () => {
    const chain = await startChain()
    const vault = await publishAgent(chain, ALICE, FEE)
    const free = await publishAgent(chain, BOB, 0n, { ...NEW_AGENT, name: "Free Agent" })
    // Carol lists an identity on the hub directly, with no Web3GPT agent behind it.
    const outside = await hubWrite(chain, CAROL, {
      abi: agentHubAbi,
      args: ["https://example.com/carol.json", 0n],
      functionName: "registerAgent",
    })
    expect(outside.result.ok).toBe(true)

    // Bob launches with Alice's agent through the factory and pays her fee.
    const launch = await hubWrite(
      chain,
      BOB,
      { abi: agentHubAbi, args: [0n, `0x${"11".repeat(32)}` as Hex, TINY_INIT_CODE], functionName: "launch" },
      FEE
    )
    expect(launch.result.ok).toBe(true)
    // Carol deploys on her own and records it, crediting the free agent.
    const carolNonce = await chain.evm.nonceOf(CAROL)
    const direct = await chain.transact({ data: TINY_INIT_CODE, from: CAROL })
    expect(direct.result.created).toBeDefined()
    const recorded = await hubWrite(chain, CAROL, {
      abi: agentHubAbi,
      args: [1n, carolNonce],
      functionName: "recordLaunch",
    })
    expect(recorded.result.ok).toBe(true)
    // Carol launches once more, crediting nobody.
    const plain = await hubWrite(chain, CAROL, {
      abi: agentHubAbi,
      args: [NO_AGENT, `0x${"22".repeat(32)}` as Hex, TINY_INIT_CODE],
      functionName: "launch",
    })
    expect(plain.result.ok).toBe(true)
    // Bob rates the contract he launched.
    const rated = await hubWrite(chain, BOB, { abi: agentHubAbi, args: [0n, 80], functionName: "rate" })
    expect(rated.result.ok).toBe(true)

    // The publish flow dropped the cached snapshot, but the launches came after it.
    redis.advance(21_000)
    return { chain, direct, free, vault }
  }

  test("totals, agents and launches come from the hub", async () => {
    const { direct, free, vault } = await seed()
    const platform = await getPlatform(metis.id)

    expect(platform?.status).toBe("live")
    expect(platform?.totals).toEqual({ agents: 3, launchers: 2, launches: 3, value: FEE.toString() })

    // Ranked by launches; the tie between the two agents with one launch goes to the rated one.
    expect(platform?.agents.map((agent) => agent.onchainAgentId)).toEqual(["0", "1", "2"])
    expect(platform?.agents[0]).toMatchObject({
      averageScore: 80,
      balance: FEE.toString(),
      earned: FEE.toString(),
      launchers: 1,
      launches: 1,
      owner: ALICE,
      profile: { id: vault.agentId, name: NEW_AGENT.name },
      ratings: 1,
    })
    expect(platform?.agents[1]).toMatchObject({ averageScore: null, launches: 1, profile: { id: free.agentId } })
    // Listed on the hub without Web3GPT: shown by its on-chain identity alone.
    expect(platform?.agents[2]).toMatchObject({ launches: 0, owner: CAROL, profile: null })

    // Newest first.
    expect(platform?.launches.map((launch) => launch.launchId)).toEqual(["2", "1", "0"])
    expect(platform?.launches[0]).toMatchObject({ agentId: null, agentName: null, launcher: CAROL, viaFactory: true })
    expect(platform?.launches[1]).toMatchObject({
      agentId: "1",
      agentName: "Free Agent",
      deployed: direct.result.created,
      launcher: CAROL,
      rated: false,
      score: null,
      viaFactory: false,
    })
    expect(platform?.launches[2]).toMatchObject({
      agentId: "0",
      agentName: NEW_AGENT.name,
      launcher: BOB,
      rated: true,
      score: 80,
      viaFactory: true,
    })
  })

  test("the public stats API reports the same numbers", async () => {
    await seed()
    const { body, response } = await getStats()

    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    expect(response.headers.get("cache-control")).toContain("s-maxage=30")
    expect(body).toMatchObject({
      chainId: metis.id,
      chainName: "Metis Andromeda",
      hub: {
        address: HUB.address,
        identityRegistry: HUB.identityRegistry,
        registryId: `eip155:1088:${HUB.identityRegistry}`,
        status: "live",
      },
      totals: { agents: 3, launchers: 2, launches: 3, valueWei: FEE.toString() },
    })
    expect((body.hub as Json).explorerUrl).toContain(HUB.address)
    const launches = body.launches as Json[]
    expect(launches).toHaveLength(3)
    expect(launches[2]).toMatchObject({ agentId: "0", launcher: BOB, launchId: "0", score: 80, viaFactory: true })
    expect(Number.isNaN(Date.parse(launches[0].timestamp as string))).toBe(false)
  })

  test("a hidden agent leaves the lists but its launches stay", async () => {
    await seed()
    await redis.sadd("onchain-agents:hidden", "1088:1", "59902:0")
    redis.advance(21_000)

    const platform = await getPlatform(metis.id)
    // Hiding is per chain: id 0 is hidden on Metis Sepolia only.
    expect(platform?.agents.map((agent) => agent.onchainAgentId)).toEqual(["0", "2"])
    expect(platform?.launches).toHaveLength(3)
    expect(platform?.launches[1]).toMatchObject({ agentId: "1", agentName: null })

    const stats = await getStats()
    expect((stats.body.agents as Json[]).map((agent) => agent.onchainAgentId)).toEqual(["0", "2"])
  })

  test("reads are cached for a few seconds, then follow the chain", async () => {
    const { chain } = await seed()
    expect((await getHubSnapshot(metis.id))?.totals.launches).toBe(3)

    const another = await hubWrite(chain, ALICE, {
      abi: agentHubAbi,
      args: [NO_AGENT, `0x${"33".repeat(32)}` as Hex, TINY_INIT_CODE],
      functionName: "launch",
    })
    expect(another.result.ok).toBe(true)
    expect((await getHubSnapshot(metis.id))?.totals.launches).toBe(3)

    redis.advance(21_000)
    const fresh = await getHubSnapshot(metis.id)
    expect(fresh?.totals).toMatchObject({ launchers: 3, launches: 4 })
  })

  test("a chain that stops answering shows as unavailable, and Redis trouble never hides the chain", async () => {
    await seed()
    const error = spyOn(console, "error").mockImplementation(() => undefined)
    try {
      // Redis failing: the on-chain numbers are still shown, without names.
      const failing = spyOn(redis, "pipeline").mockImplementation(() => {
        throw new Error("redis is down")
      })
      const withoutRedis = await getPlatform(metis.id)
      failing.mockRestore()
      expect(withoutRedis?.totals.launches).toBe(3)
      expect(withoutRedis?.agents.every((agent) => agent.profile === null)).toBe(true)

      // The chain failing after the hub was seen: unavailable, with the hub's address still known.
      chains.clear()
      redis.advance(21_000)
      const stats = await getStats()
      expect(stats.status).toBe(200)
      expect(stats.body.hub).toMatchObject({ address: HUB.address, status: "unavailable" })
      expect(stats.body.totals).toEqual({ agents: 0, launchers: 0, launches: 0, valueWei: "0" })
    } finally {
      error.mockRestore()
    }
  })
})

describe("the agent profiles API (what metis.fun reads)", () => {
  /** Two agents published through Web3GPT, and one identity listed on the hub without it. */
  const seed = async () => {
    const chain = await startChain()
    const vault = await publishAgent(chain, ALICE, FEE, {
      ...NEW_AGENT,
      creator: "Alice",
      imageUrl: "https://example.com/vault.png",
    })
    const free = await publishAgent(chain, BOB, 0n, { ...NEW_AGENT, name: "Free Agent" })
    const outside = await hubWrite(chain, CAROL, {
      abi: agentHubAbi,
      args: ["https://example.com/carol.json", 0n],
      functionName: "registerAgent",
    })
    expect(outside.result.ok).toBe(true)
    return { free, vault }
  }

  test("returns the public profile behind each on-chain id, and nothing for ids it does not know", async () => {
    const { free, vault } = await seed()
    const { body, response, status } = await getProfiles("?chain=1088&ids=0,1,2,99")

    expect(status).toBe(200)
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    expect(response.headers.get("cache-control")).toContain("s-maxage=15")
    expect(body.chainId).toBe(metis.id)
    expect(body.hidden).toEqual([])
    const agents = body.agents as Json[]
    expect(agents.map((agent) => agent.onchainAgentId).sort()).toEqual(["0", "1"])
    expect(agents.find((agent) => agent.onchainAgentId === "0")).toEqual({
      agentId: vault.agentId,
      chatUrl: `https://w3gpt.ai/?a=${vault.agentId}`,
      creator: "Alice",
      description: NEW_AGENT.description,
      imageUrl: "https://example.com/vault.png",
      name: "Vault Builder",
      onchainAgentId: "0",
      registrationUrl: `https://w3gpt.ai/api/agents/${vault.agentId}/registration`,
    })
    // The default picture is served by this app, so it is given as an absolute URL.
    expect(agents.find((agent) => agent.onchainAgentId === "1")).toMatchObject({
      agentId: free.agentId,
      imageUrl: "https://w3gpt.ai/assets/agent-factory.png",
      name: "Free Agent",
    })
  })

  test("never carries an agent's instructions", async () => {
    await seed()
    const { body } = await getProfiles("?ids=0,1")
    const text = JSON.stringify(body)
    expect((body.agents as Json[]).length).toBe(2)
    expect(text).not.toContain("instructions")
    expect(text).not.toContain(NEW_AGENT.instructions)
  })

  test("names hidden ids and gives them no profile", async () => {
    await seed()
    await redis.sadd("onchain-agents:hidden", "1088:1", "59902:0")
    const { body } = await getProfiles("?ids=0,1,2")
    expect(body.hidden).toEqual(["1"])
    expect((body.agents as Json[]).map((agent) => agent.onchainAgentId)).toEqual(["0"])
  })

  test("the mainnet is the default chain, and another chain has its own identities", async () => {
    await seed()
    expect(((await getProfiles("?ids=0")).body.agents as Json[]).length).toBe(1)
    const sepolia = await getProfiles(`?chain=${metisSepolia.id}&ids=0`)
    expect(sepolia.body).toEqual({ agents: [], chainId: metisSepolia.id, hidden: [] })
  })

  test("ids are read as numbers: repeats and leading zeros name the same identity once", async () => {
    await seed()
    const { body } = await getProfiles("?ids=0,00,1,1")
    expect((body.agents as Json[]).map((agent) => agent.onchainAgentId).sort()).toEqual(["0", "1"])
  })

  test.each([
    ["no ids", ""],
    ["empty ids", "?ids="],
    ["a word", "?ids=abc"],
    ["a negative number", "?ids=-1"],
    ["a hex number", "?ids=0x1"],
    ["a trailing comma", "?ids=1,"],
    ["a space", "?ids=1,%202"],
    ["a number longer than a uint256", `?ids=${"9".repeat(79)}`],
    ["more than 200 ids", `?ids=${Array.from({ length: 201 }, (_, index) => index).join(",")}`],
  ])("refuses %s", async (_label, query) => {
    const { body, status } = await getProfiles(query)
    expect(status).toBe(400)
    expect(body.code).toBe("invalid_ids")
    expect(typeof body.error).toBe("string")
  })

  test("200 ids are answered", async () => {
    await seed()
    const { status } = await getProfiles(`?ids=${Array.from({ length: 200 }, (_, index) => index).join(",")}`)
    expect(status).toBe(200)
  })

  test("says so when its records cannot be read, so a caller keeps what it had", async () => {
    await seed()
    const error = spyOn(console, "error").mockImplementation(() => undefined)
    const failing = spyOn(redis, "pipeline").mockImplementation(() => {
      throw new Error("redis is down")
    })
    try {
      const { body, response, status } = await getProfiles("?ids=0,1")
      expect(status).toBe(503)
      expect(body.code).toBe("unavailable")
      expect(response.headers.get("cache-control")).toBeNull()
    } finally {
      failing.mockRestore()
      error.mockRestore()
    }
  })

  test("is rate limited per address", async () => {
    await seed()
    const ip = "10.9.9.9"
    const statuses: number[] = []
    for (let index = 0; index < 241; index += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: the limit counts requests in order
      statuses.push((await getProfiles("?ids=0", ip)).status)
    }
    expect(statuses.slice(0, 240).every((status) => status === 200)).toBe(true)
    expect(statuses[240]).toBe(429)
  })
})
