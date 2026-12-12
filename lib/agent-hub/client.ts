import "server-only"
import { createPublicClient } from "viem"
import { getAgentHub } from "@/lib/agent-hub/config"
import { getChainById } from "@/lib/config"
import { getDeploymentTransport } from "@/lib/solidity/deployment-transport"
import { withTimeout } from "@/lib/with-timeout"

// Server-side access to the W3GPT Agent Hub.
//
// The hub's address is known before the hub exists (lib/agent-hub/config.ts), so
// "is it deployed?" is a question for the chain, asked here. Until the answer is
// yes, every caller falls back to what the app did before the hub: plain
// deployments, and an agents platform that shows nothing on-chain yet.

/** Bounds the check so a slow RPC cannot hold up a compile or a page. */
const LIVE_CHECK_TIMEOUT_MS = 4000
/** How long a "not deployed" answer is reused. Short, so the app notices the deployment within a minute. */
const NOT_DEPLOYED_TTL_MS = 30_000
/** How long "the chain did not answer" is reused: long enough not to pile requests onto a failing RPC. */
const UNREACHABLE_TTL_MS = 5000

export type AgentHubStatus = "live" | "not-deployed" | "unreachable"

// The hub has no self-destruct and no delegatecall, so once its code is there it
// stays: a positive answer is kept for the life of the process.
const liveHubs = new Set<string>()
const notLive = new Map<string, { status: Exclude<AgentHubStatus, "live">; until: number }>()

/** A public client for a hub chain, on the same RPC endpoints deployments use. Null for other chains. */
export const getHubChainClient = (chainId: number | undefined) => {
  const chain = chainId === undefined ? null : getChainById(chainId)
  if (!(chain && getAgentHub(chain.id))) {
    return null
  }
  return createPublicClient({ chain, transport: getDeploymentTransport(chain) })
}

/**
 * Whether the hub is deployed on `chainId`, asked of the chain: `live`,
 * `not-deployed` (the chain answered, nothing is at the address) or
 * `unreachable` (the chain did not answer). Null for a chain without a hub.
 */
export const getAgentHubStatus = async (
  chainId: number | undefined,
  now = Date.now()
): Promise<AgentHubStatus | null> => {
  const hub = getAgentHub(chainId)
  const client = getHubChainClient(chainId)
  if (!(hub && client)) {
    return null
  }
  const key = `${hub.chainId}:${hub.address.toLowerCase()}`
  if (liveHubs.has(key)) {
    return "live"
  }
  const known = notLive.get(key)
  if (known && known.until > now) {
    return known.status
  }

  let status: AgentHubStatus = "unreachable"
  try {
    const code = await withTimeout(
      client.getCode({ address: hub.address }),
      LIVE_CHECK_TIMEOUT_MS,
      "Timed out checking the W3GPT Agent Hub"
    )
    status = code && code !== "0x" ? "live" : "not-deployed"
  } catch (error) {
    console.warn(`could not check the W3GPT Agent Hub on chain ${hub.chainId}`, error)
  }
  if (status === "live") {
    liveHubs.add(key)
    notLive.delete(key)
    return status
  }
  notLive.set(key, { status, until: now + (status === "unreachable" ? UNREACHABLE_TTL_MS : NOT_DEPLOYED_TTL_MS) })
  return status
}

/**
 * True only when the chain confirmed the hub is there. Anything else (no hub
 * for the chain, not deployed, chain unreachable) is false: not using the hub
 * is always safe, using one that is not there is not.
 */
export const isAgentHubLive = async (chainId: number | undefined, now = Date.now()): Promise<boolean> =>
  (await getAgentHubStatus(chainId, now)) === "live"

/** Forgets cached answers. For tests. */
export const resetAgentHubLiveCache = () => {
  liveHubs.clear()
  notLive.clear()
}
