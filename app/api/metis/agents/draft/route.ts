import { NextResponse } from "next/server"
import { getAddress, isAddress } from "viem"
import { parseNewAgentInput } from "@/lib/agent-hub/agent-input"
import { getAgentHubStatus } from "@/lib/agent-hub/client"
import { getAgentHub } from "@/lib/agent-hub/config"
import { shortAddress } from "@/lib/agent-hub/format"
import { getRegistrationUrl } from "@/lib/agent-hub/registration-file"
import { getSession } from "@/lib/auth"
import { getChainById, PRODUCTION_URL } from "@/lib/config"
import { DEFAULT_TOOL_NAMES } from "@/lib/constants"
import { findAgentById } from "@/lib/data/agents"
import type { AgentDraft } from "@/lib/data/onchain-agents"
import { getOnchainAgentId, storeAgentDraft } from "@/lib/data/onchain-agents"
import { getClientIp, hitRateLimit, LIMITS, rateLimitHeaders } from "@/lib/rate-limit"

const MAX_BODY_BYTES = 32_000
const MAX_AGENT_ID_LENGTH = 100
const DRAFT_TTL_SECONDS = 3600

const refuse = (error: string, status: number, code?: string) =>
  NextResponse.json(code ? { code, error } : { error }, { status })

type DraftSource = { agent?: AgentDraft["agent"]; agentId: string } | { refusal: NextResponse }

/**
 * Publishing an agent that already exists. Only its creator may put it
 * on-chain, because the identity's owner collects the agent's launch fees.
 */
const draftExistingAgent = async (
  agentId: string,
  chainId: number,
  userId: string | undefined
): Promise<DraftSource> => {
  const agent = agentId.length <= MAX_AGENT_ID_LENGTH ? await findAgentById(agentId) : null
  if (!agent) {
    return { refusal: refuse("No agent with that id", 404, "agent_not_found") }
  }
  if (!(userId && String(agent.userId) === String(userId))) {
    return {
      refusal: refuse("Sign in with the GitHub account that created this agent to register it", 403, "not_creator"),
    }
  }
  if (await getOnchainAgentId(agent.id, chainId)) {
    return { refusal: refuse("This agent is already registered on this chain", 409, "already_registered") }
  }
  return { agentId: agent.id }
}

/** A new agent, created when its registration is confirmed. Its id is random, so nobody can guess or squat it. */
const draftNewAgent = (body: unknown, owner: string, userId: string | undefined): DraftSource => {
  const parsed = parseNewAgentInput(body)
  if (!parsed.ok) {
    return { refusal: refuse(parsed.error, 400, "invalid_agent") }
  }
  const { creator, ...fields } = parsed.value
  return {
    agent: {
      ...fields,
      creator: creator || shortAddress(owner),
      toolNames: DEFAULT_TOOL_NAMES,
      // A signed-in creator keeps the agent under their account; otherwise the wallet is the creator.
      userId: userId ?? `wallet:${owner.toLowerCase()}`,
    },
    agentId: `agent_${crypto.randomUUID().replaceAll("-", "")}`,
  }
}

/**
 * Step one of putting an agent on-chain: reserve the agent and get the
 * registration URL to pass to `registerAgent` on the W3GPT Agent Hub. Nothing
 * is public until `/api/metis/agents/claim` has read the registration back from
 * the chain. The draft is bound to `ownerAddress`: only a registration sent by
 * that wallet completes it.
 */
export async function POST(request: Request) {
  const limit = await hitRateLimit(LIMITS.agentDraft, getClientIp(request.headers))
  if (!limit.ok) {
    return NextResponse.json({ error: "Too many requests" }, { headers: rateLimitHeaders(limit), status: 429 })
  }

  try {
    const text = await request.text()
    if (text.length > MAX_BODY_BYTES) {
      return refuse("Request is too large", 413)
    }
    const body = JSON.parse(text)
    const chainId = Number(body?.chainId)
    const hub = getAgentHub(chainId)
    const chain = getChainById(chainId)
    if (!(hub && chain)) {
      return refuse("The agents platform is not available on that chain", 400, "unsupported_chain")
    }
    if (!(typeof body?.ownerAddress === "string" && isAddress(body.ownerAddress))) {
      return refuse("ownerAddress must be the wallet address that will register the agent", 400, "invalid_owner")
    }
    const hubStatus = await getAgentHubStatus(chainId)
    if (hubStatus === "unreachable") {
      return refuse(`${chain.name} could not be reached. Try again in a moment.`, 503, "chain_unreachable")
    }
    if (hubStatus !== "live") {
      return refuse(`The W3GPT Agent Hub is not deployed on ${chain.name} yet`, 409, "hub_not_live")
    }

    const ownerAddress = getAddress(body.ownerAddress)
    const userId = (await getSession())?.user?.id
    const source =
      typeof body.agentId === "string" && body.agentId
        ? await draftExistingAgent(body.agentId, chainId, userId)
        : draftNewAgent(body, ownerAddress, userId)
    if ("refusal" in source) {
      return source.refusal
    }

    const agentUri = getRegistrationUrl(PRODUCTION_URL, source.agentId)
    await storeAgentDraft({ ...source, agentUri, chainId, createdAt: Date.now(), ownerAddress })

    return NextResponse.json({
      agentId: source.agentId,
      agentUri,
      chainId,
      expiresInSeconds: DRAFT_TTL_SECONDS,
      hubAddress: hub.address,
      ownerAddress,
    })
  } catch (error) {
    if (error instanceof SyntaxError) {
      return refuse("Body must be JSON", 400)
    }
    console.error("agent draft failed", error)
    return refuse("Failed to prepare the agent", 500)
  }
}
