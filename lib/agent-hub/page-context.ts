import "server-only"
import { headers } from "next/headers"
import { AGENT_PLATFORM_CHAIN_ID } from "@/lib/agent-hub/config"
import { platformHref } from "@/lib/agent-hub/format"
import { resolvePlatformChainId } from "@/lib/agent-hub/platform"
import { PRODUCTION_URL } from "@/lib/config"
import type { Site } from "@/lib/site"
import { getPlatformBase, getSite } from "@/lib/site"

export type PlatformPageContext = {
  /** Path prefix of the platform's pages on this site: "" on metis.fun, "/metis" on Web3GPT. */
  base: string
  /** URL of the chat with a W3GPT agent. Chats always run on Web3GPT. */
  chatHref: (agentId: string) => string
  chainId: number
  /** Platform link that keeps the selected chain. */
  link: (path: string) => string
  site: Site
}

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }> | undefined

/** What every platform page needs to know about the request: which site, which chain, how to link. */
export const getPlatformPageContext = async (searchParams?: SearchParams): Promise<PlatformPageContext> => {
  const [headerList, params] = await Promise.all([headers(), searchParams])
  const site = getSite(headerList.get("host"))
  const base = getPlatformBase(site)
  const chainId = resolvePlatformChainId(params?.chain)
  const chatOrigin = site === "metis" ? PRODUCTION_URL : ""
  return {
    base,
    chainId,
    chatHref: (agentId) => `${chatOrigin}/?a=${encodeURIComponent(agentId)}`,
    link: (path) => platformHref(base, path, chainId, AGENT_PLATFORM_CHAIN_ID),
    site,
  }
}
