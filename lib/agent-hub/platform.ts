import "server-only"
import type { AgentHubDeployment } from "@/lib/agent-hub/config"
import { AGENT_HUB_CHAIN_IDS, AGENT_PLATFORM_CHAIN_ID, getAgentHub } from "@/lib/agent-hub/config"
import type { HubAgent, HubLaunch, HubSnapshot } from "@/lib/agent-hub/reads"
import { getHubAgent, getHubSnapshot } from "@/lib/agent-hub/reads"
import { getChainById } from "@/lib/config"
import { findAgentById } from "@/lib/data/agents"
import type { OnchainAgentLink } from "@/lib/data/onchain-agents"
import { getHiddenOnchainAgentIds, getOnchainAgentLinks } from "@/lib/data/onchain-agents"
import type { Agent, ChainWithIcon } from "@/lib/types"

// The platform's view of the hub: on-chain numbers joined with what W3GPT knows
// about each agent (its name, description, picture, and the chat to open).
// Agents that were listed on the hub some other way have no profile here and
// are shown by their on-chain identity alone.

/** The public part of a W3GPT agent. Instructions are never part of it. */
export type AgentProfile = Pick<Agent, "creator" | "description" | "id" | "imageUrl" | "name">

export type PlatformAgent = HubAgent & { profile: AgentProfile | null }
export type PlatformLaunch = HubLaunch & { agentName: string | null }

export type Platform = {
  agents: PlatformAgent[]
  chain: ChainWithIcon
  hub: AgentHubDeployment
  launches: PlatformLaunch[]
  status: HubSnapshot["status"]
  totals: HubSnapshot["totals"]
}

/** The platform chain a request asks for: `?chain=59902` selects Metis Sepolia, anything else the mainnet. */
export const resolvePlatformChainId = (value: string | string[] | undefined): number => {
  const requested = Number(Array.isArray(value) ? value[0] : value)
  return AGENT_HUB_CHAIN_IDS.includes(requested) ? requested : AGENT_PLATFORM_CHAIN_ID
}

export const toAgentProfile = ({ creator, description, id, imageUrl, name }: Agent): AgentProfile => ({
  creator,
  description,
  id,
  imageUrl,
  name,
})

const loadProfiles = async (links: Iterable<OnchainAgentLink>): Promise<Map<string, AgentProfile>> => {
  const profiles = new Map<string, AgentProfile>()
  await Promise.all(
    [...links].map(async (link) => {
      const agent = await findAgentById(link.agentId).catch(() => null)
      if (agent) {
        profiles.set(link.onchainAgentId, toAgentProfile(agent))
      }
    })
  )
  return profiles
}

/** Most launches first; ties go to the better rated, then to the older listing. */
export const rankAgents = <T extends HubAgent>(agents: T[]): T[] =>
  agents
    .map((agent, index) => ({ agent, index }))
    .sort(
      (a, b) =>
        b.agent.launches - a.agent.launches ||
        (b.agent.averageScore ?? -1) - (a.agent.averageScore ?? -1) ||
        a.index - b.index
    )
    .map(({ agent }) => agent)

/**
 * Everything the platform pages need for a chain, or null for a chain without
 * a hub. W3GPT's own records are optional context: when they cannot be read,
 * the on-chain data is still shown.
 */
export const getPlatform = async (chainId: number): Promise<Platform | null> => {
  const hub = getAgentHub(chainId)
  const chain = getChainById(chainId)
  const snapshot = await getHubSnapshot(chainId)
  if (!(hub && chain && snapshot)) {
    return null
  }

  const ids = snapshot.agents.map((agent) => agent.onchainAgentId)
  const [links, hidden] = await Promise.all([
    getOnchainAgentLinks(chainId, ids).catch(() => new Map<string, OnchainAgentLink>()),
    getHiddenOnchainAgentIds(chainId).catch(() => new Set<string>()),
  ])
  const profiles = await loadProfiles(links.values())

  const agents = rankAgents(
    snapshot.agents
      .filter((agent) => !hidden.has(agent.onchainAgentId))
      .map((agent) => ({ ...agent, profile: profiles.get(agent.onchainAgentId) ?? null }))
  )
  const launches = snapshot.launches.map((launch) => ({
    ...launch,
    // A hidden agent's launches stay (they are the launcher's), without the agent's name.
    agentName: launch.agentId && !hidden.has(launch.agentId) ? (profiles.get(launch.agentId)?.name ?? null) : null,
  }))

  return { agents, chain, hub, launches, status: snapshot.status, totals: snapshot.totals }
}

/** One agent with its profile and its recent launches, or null when the platform does not show it. */
export const getPlatformAgent = async (
  chainId: number,
  onchainAgentId: string
): Promise<{ agent: PlatformAgent; launches: PlatformLaunch[]; platform: Platform } | null> => {
  const platform = await getPlatform(chainId)
  if (platform?.status !== "live") {
    return null
  }
  const launches = platform.launches.filter((launch) => launch.agentId === onchainAgentId)
  const listed = platform.agents.find((agent) => agent.onchainAgentId === onchainAgentId)
  if (listed) {
    return { agent: listed, launches, platform }
  }

  // Not in the first page of agents: it may be hidden, unknown, or simply further down the list.
  const [hidden, hubAgent] = await Promise.all([
    getHiddenOnchainAgentIds(chainId).catch(() => new Set<string>()),
    getHubAgent(chainId, onchainAgentId),
  ])
  if (!hubAgent || hidden.has(onchainAgentId)) {
    return null
  }
  const links = await getOnchainAgentLinks(chainId, [onchainAgentId]).catch(() => new Map<string, OnchainAgentLink>())
  const profiles = await loadProfiles(links.values())
  return { agent: { ...hubAgent, profile: profiles.get(onchainAgentId) ?? null }, launches, platform }
}
