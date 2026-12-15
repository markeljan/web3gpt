import { NextResponse } from "next/server"
import { getOnchainAgentProfiles, MAX_PROFILE_IDS, resolvePlatformChainId } from "@/lib/agent-hub/platform"
import { getRegistrationUrl, toAbsoluteUrl } from "@/lib/agent-hub/registration-file"
import { PRODUCTION_URL } from "@/lib/config"
import { getClientIp, hitRateLimit, LIMITS, rateLimitHeaders } from "@/lib/rate-limit"

// Short, because a newly published agent should get its name within seconds;
// long enough that metis.fun's pages rarely reach this function.
const CACHE_CONTROL = "public, s-maxage=15, stale-while-revalidate=60"
/** A uint256 has at most 78 decimal digits. */
const ONCHAIN_ID_REGEX = /^\d{1,78}$/u
const MAX_IDS_LENGTH = MAX_PROFILE_IDS * 12

const refuse = (code: string, error: string, status: number, headers?: HeadersInit) =>
  NextResponse.json({ code, error }, { headers: { "Access-Control-Allow-Origin": "*", ...headers }, status })

/** `ids=1,2,3` as canonical decimal strings without repeats, or null when it is not that. */
const parseIds = (value: string | null): string[] | null => {
  if (!value || value.length > MAX_IDS_LENGTH) {
    return null
  }
  const parts = value.split(",")
  if (!parts.every((part) => ONCHAIN_ID_REGEX.test(part))) {
    return null
  }
  const ids = [...new Set(parts.map((part) => BigInt(part).toString()))]
  return ids.length <= MAX_PROFILE_IDS ? ids : null
}

/**
 * What Web3GPT knows about on-chain agent identities: the name, description,
 * creator and picture of the agent behind each id, and which of the ids are
 * hidden from the platform. `?chain=59902` asks about Metis Sepolia.
 *
 * This is what metis.fun shows next to the numbers it reads from the hub. An
 * agent's instructions are never part of it.
 */
export async function GET(request: Request) {
  const limit = await hitRateLimit(LIMITS.platformRead, getClientIp(request.headers))
  if (!limit.ok) {
    return refuse("rate_limited", "Too many requests", 429, rateLimitHeaders(limit))
  }

  const { searchParams } = new URL(request.url)
  const chainId = resolvePlatformChainId(searchParams.get("chain") ?? undefined)
  const ids = parseIds(searchParams.get("ids"))
  if (!ids) {
    return refuse("invalid_ids", `ids must be 1 to ${MAX_PROFILE_IDS} on-chain agent ids, separated by commas`, 400)
  }

  try {
    const { hidden, profiles } = await getOnchainAgentProfiles(chainId, ids)
    return NextResponse.json(
      {
        agents: [...profiles].map(([onchainAgentId, profile]) => ({
          agentId: profile.id,
          chatUrl: `${PRODUCTION_URL}/?a=${encodeURIComponent(profile.id)}`,
          creator: profile.creator,
          description: profile.description,
          imageUrl: toAbsoluteUrl(profile.imageUrl, PRODUCTION_URL),
          name: profile.name,
          onchainAgentId,
          registrationUrl: getRegistrationUrl(PRODUCTION_URL, profile.id),
        })),
        chainId,
        hidden,
      },
      { headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": CACHE_CONTROL } }
    )
  } catch (error) {
    // Not an empty answer: a caller that kept an earlier one should go on using it.
    console.error("agent profiles could not be read", error)
    return refuse("unavailable", "Agent profiles are unavailable right now. Try again in a moment.", 503)
  }
}
