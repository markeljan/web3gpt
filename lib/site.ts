// Two sites are served by this one app: Web3GPT (w3gpt.ai) and the Metis agents
// platform (metis.fun). They share every route and API; the request's host only
// decides which shell wraps the page and where the platform's pages live.
//
// On Web3GPT the platform is the `/metis` section. On metis.fun it is the whole
// site: `proxy.ts` rewrites `/agents` to `/metis/agents`, and links are built
// without the prefix.

export type Site = "metis" | "w3gpt"

export const PLATFORM_SEGMENT = "metis"

const DEFAULT_METIS_HOSTS = ["metis.fun", "www.metis.fun"]
/** `metis.localhost` resolves to this machine in browsers, which makes the metis.fun shell testable locally. */
const LOCAL_METIS_HOST = "metis.localhost"
const PORT_REGEX = /:\d+$/u

/** Hosts served as metis.fun: `METIS_FUN_HOSTS` (comma separated) or the defaults. */
export const getMetisHosts = (configured: string | undefined = process.env.METIS_FUN_HOSTS): string[] => {
  const hosts = (configured ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean)
  return hosts.length > 0 ? hosts : DEFAULT_METIS_HOSTS
}

/** Which site a `Host` header belongs to. Anything unknown is Web3GPT. */
export const getSite = (host: string | null | undefined, configured?: string): Site => {
  const name = (host ?? "").trim().toLowerCase().replace(PORT_REGEX, "")
  return name === LOCAL_METIS_HOST || getMetisHosts(configured).includes(name) ? "metis" : "w3gpt"
}

/** The path prefix of the platform's pages on a site: none on metis.fun, `/metis` on Web3GPT. */
export const getPlatformBase = (site: Site): string => (site === "metis" ? "" : `/${PLATFORM_SEGMENT}`)

/**
 * The route that serves `pathname` on metis.fun: the same path under `/metis`.
 * A path already under `/metis` is left alone, so links copied from Web3GPT
 * work on both sites.
 */
export const toPlatformRoute = (pathname: string): string => {
  const prefix = `/${PLATFORM_SEGMENT}`
  if (pathname === prefix || pathname.startsWith(`${prefix}/`)) {
    return pathname
  }
  return pathname === "/" ? prefix : `${prefix}${pathname}`
}
