import { NextResponse } from "next/server"
import { AGENT_HUB_CHAIN_IDS, getAgentHub, getAgentRegistryId } from "@/lib/agent-hub/config"
import type { AgentRegistration } from "@/lib/agent-hub/registration-file"
import { buildRegistrationFile } from "@/lib/agent-hub/registration-file"
import { PRODUCTION_URL } from "@/lib/config"
import { findAgentById } from "@/lib/data/agents"
import { getAgentDraft, getOnchainAgentId } from "@/lib/data/onchain-agents"
import { getClientIp, hitRateLimit, LIMITS, rateLimitHeaders } from "@/lib/rate-limit"

const CACHE_CONTROL = "public, s-maxage=60, stale-while-revalidate=300"
const MAX_AGENT_ID_LENGTH = 100

/** The agent as registered, or as drafted while its registration transaction is on its way. */
const findAgentOrDraft = async (agentId: string) => {
  const agent = await findAgentById(agentId)
  if (agent) {
    return agent
  }
  const drafts = await Promise.all(AGENT_HUB_CHAIN_IDS.map((chainId) => getAgentDraft(chainId, agentId)))
  const draft = drafts.find((candidate) => candidate?.agent)
  return draft?.agent ? { ...draft.agent, id: agentId } : null
}

/** The identities this agent has on-chain, one per chain at most. */
const getRegistrations = async (agentId: string): Promise<AgentRegistration[]> => {
  const registrations = await Promise.all(
    AGENT_HUB_CHAIN_IDS.map(async (chainId) => {
      const hub = getAgentHub(chainId)
      const onchainAgentId = hub ? await getOnchainAgentId(agentId, chainId) : null
      return hub && onchainAgentId ? { agentId: Number(onchainAgentId), agentRegistry: getAgentRegistryId(hub) } : null
    })
  )
  return registrations.filter((registration) => registration !== null)
}

/**
 * The agent's ERC-8004 registration file. The URL of this route is what the
 * W3GPT Agent Hub puts on-chain as the identity's `agentURI`. An agent's
 * instructions are never part of it.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const limit = await hitRateLimit(LIMITS.platformRead, getClientIp(request.headers))
  if (!limit.ok) {
    return NextResponse.json({ error: "Too many requests" }, { headers: rateLimitHeaders(limit), status: 429 })
  }

  const { id } = await params
  const agent = id.length <= MAX_AGENT_ID_LENGTH ? await findAgentOrDraft(id) : null
  if (!agent) {
    return NextResponse.json({ code: "agent_not_found", error: "No agent with that id" }, { status: 404 })
  }

  const file = buildRegistrationFile({ agent, origin: PRODUCTION_URL, registrations: await getRegistrations(agent.id) })
  return NextResponse.json(file, { headers: { "Cache-Control": CACHE_CONTROL } })
}
