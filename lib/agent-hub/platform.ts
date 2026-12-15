import "server-only"
import type { AgentHubDeployment } from "@/lib/agent-hub/config"
import { AGENT_HUB_CHAIN_IDS, AGENT_PLATFORM_CHAIN_ID, getAgentHub } from "@/lib/agent-hub/config"
import type { HubAgent, HubLaunch, HubSnapshot } from "@/lib/agent-hub/reads"
import { getHubSnapshot } from "@/lib/agent-hub/reads"
import { getChainById } from "@/lib/config"
import { findAgentById } from "@/lib/data/agents"
import type { OnchainAgentLink } from "@/lib/data/onchain-agents"
import { getHiddenOnchainAgentIds, getOnchainAgentLinks } from "@/lib/data/onchain-agents"
import type { Agent, ChainWithIcon } from "@/lib/types"

// The hub's numbers joined with what W3GPT knows about each agent (its name,
// description, picture, and the chat to open). Agents that were listed on the
// hub some other way have no profile here and are known by their on-chain
// identity alone.
//
// The pages that show this are a separate app, metis.fun. It reads the hub from
// the chain itself and asks this app only for the profiles
// (`getOnchainAgentProfiles`, served by app/api/metis/agents). `getPlatform` is
// what the public stats API returns.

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
 * The hub's state on a chain with W3GPT's profiles joined in, or null for a
 * chain without a hub. W3GPT's own records are optional context: when they
 * cannot be read, the on-chain data is still returned.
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

/** The most identities one profiles request may name: as many agents as a hub snapshot lists. */
export const MAX_PROFILE_IDS = 200

export type OnchainAgentProfiles = {
  /** The ids, among those asked for, that an operator has hidden. They get no profile. */
  hidden: string[]
  /** By on-chain id. Identities W3GPT knows nothing about are absent. */
  profiles: Map<string, AgentProfile>
}

/**
 * What W3GPT knows about the given on-chain identities. Unlike `getPlatform`,
 * this throws when Redis cannot be read: the caller asked for exactly these
 * records, and "has no profile" must not be confused with "could not look".
 */
export const getOnchainAgentProfiles = async (
  chainId: number,
  onchainAgentIds: string[]
): Promise<OnchainAgentProfiles> => {
  const [links, hiddenIds] = await Promise.all([
    getOnchainAgentLinks(chainId, onchainAgentIds),
    getHiddenOnchainAgentIds(chainId),
  ])
  const profiles = new Map<string, AgentProfile>()
  await Promise.all(
    [...links.values()]
      .filter((link) => !hiddenIds.has(link.onchainAgentId))
      .map(async (link) => {
        const agent = await findAgentById(link.agentId)
        if (agent) {
          profiles.set(link.onchainAgentId, toAgentProfile(agent))
        }
      })
  )
  return { hidden: onchainAgentIds.filter((id) => hiddenIds.has(id)), profiles }
}
