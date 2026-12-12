import "server-only"
import type { Address } from "viem"
import { zeroAddress } from "viem"
import { agentHubAbi } from "@/lib/agent-hub/abi"
import { getAgentHubStatus, getHubChainClient } from "@/lib/agent-hub/client"
import type { AgentHubDeployment } from "@/lib/agent-hub/config"
import { getAgentHub, NO_AGENT } from "@/lib/agent-hub/config"
import { redis } from "@/lib/redis"
import { withTimeout } from "@/lib/with-timeout"

// What the platform pages show comes from the hub's view functions, never from
// our own records: the chain is the only place launches, ratings and fees are
// counted. A snapshot is the hub's headline numbers, its agents and its latest
// launches, read in three calls and reused for a few seconds.

/** Amounts are wei as decimal strings, so a snapshot survives JSON. */
export type HubAgent = {
  /** Average rating from 0 to 100, or null when nobody has rated the agent. */
  averageScore: number | null
  balance: string
  earned: string
  launchers: number
  launches: number
  launchFee: string
  onchainAgentId: string
  /** Null when the Identity Registry reports no owner. */
  owner: Address | null
  ratings: number
}

export type HubLaunch = {
  /** Null for a launch not attributed to an agent. */
  agentId: string | null
  deployed: Address
  launcher: Address
  launchId: string
  rated: boolean
  /** The launcher's rating, when `rated`. */
  score: number | null
  /** Seconds since the epoch. */
  timestamp: number
  /** True when the hub created the contract, false when the wallet recorded its own deployment. */
  viaFactory: boolean
}

export type HubSnapshot = {
  /** In listing order, at most `MAX_AGENTS`. */
  agents: HubAgent[]
  chainId: number
  fetchedAt: number
  hubAddress: Address
  /** Newest first, at most `MAX_LAUNCHES`. */
  launches: HubLaunch[]
  /** `not-deployed`: no hub at the address yet. `unavailable`: the chain could not be read. */
  status: "live" | "not-deployed" | "unavailable"
  totals: { agents: number; launchers: number; launches: number; value: string }
}

export const MAX_AGENTS = 200
export const MAX_LAUNCHES = 100
const SNAPSHOT_TTL_SECONDS = 20
const READ_TIMEOUT_MS = 8000

type AgentViewResult = {
  agent: {
    balance: bigint
    earned: bigint
    launchers: bigint
    launches: bigint
    launchFee: bigint
    listed: boolean
    ratings: bigint
    ratingTotal: bigint
  }
  agentId: bigint
  owner: Address
}

type LaunchResult = {
  agentId: bigint
  deployed: Address
  launcher: Address
  rated: boolean
  score: number
  timestamp: number
  viaFactory: boolean
}

export const toHubAgent = ({ agent, agentId, owner }: AgentViewResult): HubAgent => ({
  averageScore: agent.ratings > 0n ? Math.round(Number(agent.ratingTotal) / Number(agent.ratings)) : null,
  balance: agent.balance.toString(),
  earned: agent.earned.toString(),
  launchers: Number(agent.launchers),
  launches: Number(agent.launches),
  launchFee: agent.launchFee.toString(),
  onchainAgentId: agentId.toString(),
  owner: owner === zeroAddress ? null : owner,
  ratings: Number(agent.ratings),
})

export const toHubLaunch = (launch: LaunchResult, launchId: bigint): HubLaunch => ({
  agentId: launch.agentId === NO_AGENT ? null : launch.agentId.toString(),
  deployed: launch.deployed,
  launcher: launch.launcher,
  launchId: launchId.toString(),
  rated: launch.rated,
  score: launch.rated ? launch.score : null,
  timestamp: Number(launch.timestamp),
  viaFactory: launch.viaFactory,
})

const emptySnapshot = (hub: AgentHubDeployment, status: HubSnapshot["status"]): HubSnapshot => ({
  agents: [],
  chainId: hub.chainId,
  fetchedAt: Date.now(),
  hubAddress: hub.address,
  launches: [],
  status,
  totals: { agents: 0, launchers: 0, launches: 0, value: "0" },
})

const readSnapshot = async (
  hub: AgentHubDeployment,
  client: NonNullable<ReturnType<typeof getHubChainClient>>
): Promise<HubSnapshot> => {
  const contract = { abi: agentHubAbi, address: hub.address } as const
  const [agentTotal, launchTotal, launcherTotal, value] = await client.readContract({
    ...contract,
    functionName: "totals",
  })
  const firstLaunch = launchTotal > BigInt(MAX_LAUNCHES) ? launchTotal - BigInt(MAX_LAUNCHES) : 0n
  const [agentViews, launches] = await Promise.all([
    client.readContract({ ...contract, args: [0n, BigInt(MAX_AGENTS)], functionName: "getAgents" }),
    client.readContract({ ...contract, args: [firstLaunch, BigInt(MAX_LAUNCHES)], functionName: "getLaunches" }),
  ])
  return {
    agents: agentViews.map(toHubAgent),
    chainId: hub.chainId,
    fetchedAt: Date.now(),
    hubAddress: hub.address,
    launches: launches.map((launch, index) => toHubLaunch(launch, firstLaunch + BigInt(index))).reverse(),
    status: "live",
    totals: {
      agents: Number(agentTotal),
      launchers: Number(launcherTotal),
      launches: Number(launchTotal),
      value: value.toString(),
    },
  }
}

const snapshotKey = (hub: AgentHubDeployment) => `agent-hub:snapshot:${hub.chainId}:${hub.address.toLowerCase()}`

/**
 * The hub's state on `chainId`, or null for a chain without a hub. Never throws:
 * a hub that is not deployed, or a chain that cannot be read, is a status the
 * pages render. The cache is best effort, since the chain is the real source.
 */
export const getHubSnapshot = async (chainId: number): Promise<HubSnapshot | null> => {
  const hub = getAgentHub(chainId)
  const client = getHubChainClient(chainId)
  if (!(hub && client)) {
    return null
  }
  const hubStatus = await getAgentHubStatus(chainId)
  if (hubStatus !== "live") {
    return emptySnapshot(hub, hubStatus === "not-deployed" ? "not-deployed" : "unavailable")
  }

  const key = snapshotKey(hub)
  const cached = await redis.get<HubSnapshot>(key).catch(() => null)
  if (cached?.status === "live") {
    return cached
  }
  try {
    const snapshot = await withTimeout(readSnapshot(hub, client), READ_TIMEOUT_MS, "Timed out reading the hub")
    await redis.set(key, snapshot, { ex: SNAPSHOT_TTL_SECONDS }).catch(() => undefined)
    return snapshot
  } catch (error) {
    console.error(`could not read the W3GPT Agent Hub on chain ${chainId}`, error)
    return emptySnapshot(hub, "unavailable")
  }
}

/** Drops the cached snapshot, so the next read shows a change that was just confirmed. Best effort. */
export const invalidateHubSnapshot = async (chainId: number) => {
  const hub = getAgentHub(chainId)
  if (hub) {
    await redis.del(snapshotKey(hub)).catch(() => undefined)
  }
}

/**
 * One agent's numbers. Served from the snapshot when it is there; an agent
 * listed after the first `MAX_AGENTS` is read from the hub directly. Null when
 * the hub does not list the id or cannot be read.
 */
export const getHubAgent = async (chainId: number, onchainAgentId: string): Promise<HubAgent | null> => {
  const snapshot = await getHubSnapshot(chainId)
  if (snapshot?.status !== "live") {
    return null
  }
  const known = snapshot.agents.find((agent) => agent.onchainAgentId === onchainAgentId)
  if (known || snapshot.totals.agents <= snapshot.agents.length) {
    return known ?? null
  }
  const client = getHubChainClient(chainId)
  if (!client) {
    return null
  }
  try {
    const agentId = BigInt(onchainAgentId)
    const contract = { abi: agentHubAbi, address: snapshot.hubAddress } as const
    const [agent, owner] = await withTimeout(
      Promise.all([
        client.readContract({ ...contract, args: [agentId], functionName: "getAgent" }),
        client.readContract({ ...contract, args: [agentId], functionName: "agentOwner" }),
      ]),
      READ_TIMEOUT_MS,
      "Timed out reading the agent"
    )
    return agent.listed ? toHubAgent({ agent, agentId, owner }) : null
  } catch {
    return null
  }
}
