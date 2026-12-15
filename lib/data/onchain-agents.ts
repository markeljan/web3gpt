import "server-only"
import type { Address, Hash } from "viem"
import { redis } from "@/lib/redis"
import type { Agent } from "@/lib/types"

// Links between W3GPT agents (Redis records) and their on-chain identities
// (ERC-8004 ids listed on the W3GPT Agent Hub).
//
// The chain is the authority for everything it stores: who owns an identity,
// its launch fee, its launches and ratings. Redis only remembers which W3GPT
// agent an identity belongs to, so pages can show a name, a description and a
// chat link next to the on-chain numbers. A link is written once, after the
// registration was read back from the chain (app/api/metis/agents/claim).
//
// Keys:
//   onchain-agent:<chainId>:<onchainAgentId>  hash, the link
//   agent-onchain:<agentId>                   hash, chainId -> onchainAgentId
//   agent-draft:<chainId>:<agentId>           JSON, expires; an agent waiting for its registration
//   agent-draft-claim:<chainId>:<agentId>     lock while a claim is recorded
//   onchain-agents:hidden                     set of "<chainId>:<onchainAgentId>", for moderation

export type OnchainAgentLink = {
  /** The W3GPT agent this identity belongs to. */
  agentId: string
  agentUri: string
  chainId: number
  linkedAt: number
  /** The ERC-8004 identity id, as a decimal string. */
  onchainAgentId: string
  /** The identity's owner when it was linked. The registry is the authority for the current owner. */
  owner: Address
  txHash: Hash
}

export type AgentDraft = {
  /** The new agent's record. Absent when the draft publishes an agent that already exists. */
  agent?: Omit<Agent, "id">
  agentId: string
  agentUri: string
  chainId: number
  createdAt: number
  /** The wallet that will register the agent. Only a registration from this wallet completes the draft. */
  ownerAddress: Address
}

const AGENT_DRAFT_TTL_SECONDS = 60 * 60
const AGENT_DRAFT_CLAIM_TTL_SECONDS = 120
const HIDDEN_KEY = "onchain-agents:hidden"

const linkKey = (chainId: number, onchainAgentId: string) => `onchain-agent:${chainId}:${onchainAgentId}`
const reverseKey = (agentId: string) => `agent-onchain:${agentId}`
const draftKey = (chainId: number, agentId: string) => `agent-draft:${chainId}:${agentId}`
const draftClaimKey = (chainId: number, agentId: string) => `agent-draft-claim:${chainId}:${agentId}`
const hiddenMember = (chainId: number, onchainAgentId: string) => `${chainId}:${onchainAgentId}`

// Redis parses stored values, so a decimal id reads back as a number.
const normalizeLink = (link: OnchainAgentLink | null): OnchainAgentLink | null =>
  link?.agentId ? { ...link, agentId: String(link.agentId), onchainAgentId: String(link.onchainAgentId) } : null

/** The on-chain id of a W3GPT agent on `chainId`, or null when it has none there. */
export const getOnchainAgentId = async (agentId: string, chainId: number): Promise<string | null> => {
  const value = await redis.hget<string | number>(reverseKey(agentId), String(chainId))
  return value === null || value === undefined ? null : String(value)
}

export const getOnchainAgentLink = async (chainId: number, onchainAgentId: string): Promise<OnchainAgentLink | null> =>
  normalizeLink(await redis.hgetall<OnchainAgentLink>(linkKey(chainId, onchainAgentId)))

/** Links for several identities, keyed by on-chain id. Identities without a link are absent. */
export const getOnchainAgentLinks = async (
  chainId: number,
  onchainAgentIds: string[]
): Promise<Map<string, OnchainAgentLink>> => {
  const links = new Map<string, OnchainAgentLink>()
  if (onchainAgentIds.length === 0) {
    return links
  }
  const pipeline = redis.pipeline()
  for (const onchainAgentId of onchainAgentIds) {
    pipeline.hgetall<OnchainAgentLink>(linkKey(chainId, onchainAgentId))
  }
  const results = await pipeline.exec<(OnchainAgentLink | null)[]>()
  for (const result of results) {
    const link = normalizeLink(result)
    if (link) {
      links.set(link.onchainAgentId, link)
    }
  }
  return links
}

/**
 * Records a link. A W3GPT agent has at most one identity per chain and an
 * identity belongs to at most one agent; both are claimed atomically, and the
 * call returns the link that stands (the existing one, if there was one).
 */
export const storeOnchainAgentLink = async (link: OnchainAgentLink): Promise<OnchainAgentLink> => {
  const claimed = await redis.hsetnx(reverseKey(link.agentId), String(link.chainId), link.onchainAgentId)
  if (!claimed) {
    const existingId = await getOnchainAgentId(link.agentId, link.chainId)
    const existing = existingId ? await getOnchainAgentLink(link.chainId, existingId) : null
    if (existing) {
      return existing
    }
  }
  const key = linkKey(link.chainId, link.onchainAgentId)
  if (!(await redis.hsetnx(key, "agentId", link.agentId))) {
    const existing = await getOnchainAgentLink(link.chainId, link.onchainAgentId)
    if (existing && existing.agentId !== link.agentId) {
      return existing
    }
  }
  await redis.hset(key, link)
  return link
}

export const storeAgentDraft = async (draft: AgentDraft) => {
  await redis.set(draftKey(draft.chainId, draft.agentId), draft, { ex: AGENT_DRAFT_TTL_SECONDS })
}

export const getAgentDraft = async (chainId: number, agentId: string) =>
  await redis.get<AgentDraft>(draftKey(chainId, agentId))

export const deleteAgentDraft = async (chainId: number, agentId: string) => {
  await redis.del(draftKey(chainId, agentId))
}

/** A short exclusive lock while a claim is recorded, so two requests cannot record the same registration. */
export const claimAgentDraft = async (chainId: number, agentId: string): Promise<boolean> =>
  (await redis.set(draftClaimKey(chainId, agentId), 1, { ex: AGENT_DRAFT_CLAIM_TTL_SECONDS, nx: true })) === "OK"

export const releaseAgentDraftClaim = async (chainId: number, agentId: string) => {
  await redis.del(draftClaimKey(chainId, agentId))
}

/**
 * Identities an operator has hidden from the platform's pages, as on-chain ids.
 * Hiding is the only moderation there is: the hub has no owner, so nothing can
 * be removed on-chain. Add one with `SADD onchain-agents:hidden <chainId>:<id>`.
 */
export const getHiddenOnchainAgentIds = async (chainId: number): Promise<Set<string>> => {
  const members = await redis.smembers<(string | number)[]>(HIDDEN_KEY)
  const prefix = `${chainId}:`
  return new Set(
    (members ?? [])
      .map(String)
      .filter((member) => member.startsWith(prefix))
      .map((member) => member.slice(prefix.length))
  )
}

export const isOnchainAgentHidden = async (chainId: number, onchainAgentId: string): Promise<boolean> =>
  (await redis.sismember(HIDDEN_KEY, hiddenMember(chainId, onchainAgentId))) === 1
