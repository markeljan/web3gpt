import { AGENT_PLATFORM_CHAIN_ID } from "@/lib/agent-hub/config"
import { platformHref } from "@/lib/agent-hub/format"

// The agents platform's own site, metis.fun, is a separate app in its own
// repository (metis-fun). It shows what the W3GPT Agent Hub records and reads
// agent profiles from this app's API (app/api/metis). Web3GPT only links to
// it: nothing here renders the platform's pages.

const TRAILING_SLASHES_REGEX = /\/+$/u

/** Where the platform runs. Only changed to point a preview or a local copy at another metis.fun. */
export const PLATFORM_URL = (process.env.NEXT_PUBLIC_METIS_FUN_URL || "https://metis.fun").replace(
  TRAILING_SLASHES_REGEX,
  ""
)

/**
 * A page of the platform, for example `platformUrl("/agents/3")`. Metis
 * Andromeda needs no query; any other hub chain is named in it.
 */
export const platformUrl = (path = "", chainId: number = AGENT_PLATFORM_CHAIN_ID): string =>
  platformHref(PLATFORM_URL, path, chainId, AGENT_PLATFORM_CHAIN_ID)
