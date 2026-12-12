import type { Chain, Transport } from "viem"
import { fallback, http } from "viem"
import { metis, polygon, polygonAmoy } from "viem/chains"
import {
  METIS_ANDROMEDA_PUBLIC_RPC_URL,
  POLYGON_AMOY_PUBLIC_RPC_URL,
  POLYGON_MAINNET_PUBLIC_RPC_URL,
  RPC_URLS,
} from "@/lib/constants"

/** The public RPC kept as a fallback behind any configured provider. */
const publicRpcUrl = (chainId: number): string | undefined => {
  if (chainId === polygon.id) {
    return POLYGON_MAINNET_PUBLIC_RPC_URL
  }
  if (chainId === polygonAmoy.id) {
    return POLYGON_AMOY_PUBLIC_RPC_URL
  }
  if (chainId === metis.id) {
    return METIS_ANDROMEDA_PUBLIC_RPC_URL
  }
}

/** A server-side provider URL (it may carry a key, so it is never sent to the browser). */
const configuredRpcUrlFor = (chainId: number): string | undefined => {
  if (chainId === polygon.id) {
    return process.env.POLYGON_MAINNET_RPC_URL
  }
  if (chainId === polygonAmoy.id) {
    return process.env.POLYGON_AMOY_RPC_URL
  }
  if (chainId === metis.id) {
    return process.env.METIS_RPC_URL
  }
}

export const getDeploymentRpcUrls = (chain: Chain, configuredRpcUrl?: string): string[] => {
  const urls = [configuredRpcUrl, RPC_URLS[chain.id], publicRpcUrl(chain.id), ...chain.rpcUrls.default.http].filter(
    (url): url is string => Boolean(url)
  )

  return [...new Set(urls)]
}

export const getDeploymentTransport = (chain: Chain): Transport => {
  const configuredRpcUrl = configuredRpcUrlFor(chain.id)
  const transports = getDeploymentRpcUrls(chain, configuredRpcUrl).map((rpcUrl) => http(rpcUrl, { retryCount: 1 }))

  if (transports.length === 1) {
    return transports[0]
  }

  return fallback(transports, { rank: false })
}
