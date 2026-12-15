import { NextResponse } from "next/server"
import { getAgentRegistryId } from "@/lib/agent-hub/config"
import { getPlatform, resolvePlatformChainId } from "@/lib/agent-hub/platform"
import { getRegistrationUrl } from "@/lib/agent-hub/registration-file"
import { PRODUCTION_URL } from "@/lib/config"
import { getClientIp, hitRateLimit, LIMITS, rateLimitHeaders } from "@/lib/rate-limit"
import { getExplorerUrl } from "@/lib/utils"

const CACHE_CONTROL = "public, s-maxage=30, stale-while-revalidate=300"
const MAX_ITEMS = 50

/**
 * Public numbers of the W3GPT Agent Hub on Metis: totals, agents and the latest
 * launches, read from the contract. `?chain=59902` reads Metis Sepolia.
 * Amounts are wei as decimal strings.
 */
export async function GET(request: Request) {
  const limit = await hitRateLimit(LIMITS.platformRead, getClientIp(request.headers))
  if (!limit.ok) {
    return NextResponse.json({ error: "Too many requests" }, { headers: rateLimitHeaders(limit), status: 429 })
  }

  const chainId = resolvePlatformChainId(new URL(request.url).searchParams.get("chain") ?? undefined)
  const platform = await getPlatform(chainId)
  if (!platform) {
    return NextResponse.json({ error: "The agents platform is not available on that chain" }, { status: 404 })
  }
  const { agents, chain, hub, launches, status, totals } = platform

  return NextResponse.json(
    {
      agents: agents.slice(0, MAX_ITEMS).map(({ profile, ...agent }) => ({
        averageScore: agent.averageScore,
        chatUrl: profile ? `${PRODUCTION_URL}/?a=${encodeURIComponent(profile.id)}` : null,
        description: profile?.description ?? null,
        earnedWei: agent.earned,
        launchers: agent.launchers,
        launches: agent.launches,
        launchFeeWei: agent.launchFee,
        name: profile?.name ?? null,
        onchainAgentId: agent.onchainAgentId,
        owner: agent.owner,
        ratings: agent.ratings,
        registrationUrl: profile ? getRegistrationUrl(PRODUCTION_URL, profile.id) : null,
      })),
      chainId,
      chainName: chain.name,
      definitions: {
        launchers: "Distinct wallets that recorded at least one launch in the hub.",
        launches:
          "Contracts created through the hub (viaFactory) or deployed by a wallet and recorded by that same wallet. Server-wallet deployments are not counted.",
        valueWei: "Launch fees and tips paid to agents through the hub, in wei of the native token.",
      },
      hub: {
        address: hub.address,
        explorerUrl: getExplorerUrl({ hash: hub.address, type: "address", viemChain: chain }),
        identityRegistry: hub.identityRegistry,
        registryId: getAgentRegistryId(hub),
        reputationRegistry: hub.reputationRegistry,
        // "live", "not-deployed" (no contract at the address yet) or "unavailable" (the chain could not be read).
        status,
      },
      launches: launches.slice(0, MAX_ITEMS).map((launch) => ({
        agentId: launch.agentId,
        agentName: launch.agentName,
        contractAddress: launch.deployed,
        launcher: launch.launcher,
        launchId: launch.launchId,
        score: launch.score,
        timestamp: new Date(launch.timestamp * 1000).toISOString(),
        viaFactory: launch.viaFactory,
      })),
      observedAt: new Date().toISOString(),
      totals: {
        agents: totals.agents,
        launchers: totals.launchers,
        launches: totals.launches,
        valueWei: totals.value,
      },
    },
    { headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": CACHE_CONTROL } }
  )
}
