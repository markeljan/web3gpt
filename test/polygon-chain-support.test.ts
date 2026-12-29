import { describe, expect, test } from "bun:test"
import { polygon, polygonAmoy } from "viem/chains"
import { getChainById, getDisplayChainById } from "@/lib/config"
import {
  AGENT_DEPLOY_CHAINS,
  POLYGON_AMOY_PUBLIC_RPC_URL,
  RETIRED_CHAINS,
  RPC_URLS,
  SUPPORTED_CHAINS,
} from "@/lib/constants"
import { parseDeploymentChainFilter } from "@/lib/deployment-analytics"
import { ETHERSCAN_V2_URLS } from "@/lib/etherscan"
import { getExplorerUrl } from "@/lib/utils"

const ADDRESS = "0x0000000000000000000000000000000000000137"
const TX_HASH = "0x1111111111111111111111111111111111111111111111111111111111111111"

describe("Polygon chain support", () => {
  test("offers Polygon Amoy to agents and to wallets", () => {
    expect(AGENT_DEPLOY_CHAINS.some((chain) => chain.id === polygonAmoy.id)).toBeTrue()
    expect(SUPPORTED_CHAINS.some((chain) => chain.id === polygonAmoy.id)).toBeTrue()
    expect(RPC_URLS[polygonAmoy.id]).toBe(POLYGON_AMOY_PUBLIC_RPC_URL)
    // Wallets get this list. viem's own one names an endpoint that refuses most requests.
    expect(getChainById(polygonAmoy.id)?.rpcUrls.default.http).toEqual([POLYGON_AMOY_PUBLIC_RPC_URL])
    expect(ETHERSCAN_V2_URLS[polygonAmoy.id]?.explorerUrl).toBe("https://amoy.polygonscan.com/")
  })
})

describe("Polygon mainnet, no longer a deploy target", () => {
  test("is offered to neither agents nor wallets", () => {
    expect(AGENT_DEPLOY_CHAINS.some((chain) => chain.id === polygon.id)).toBeFalse()
    expect(SUPPORTED_CHAINS.some((chain) => chain.id === polygon.id)).toBeFalse()
    expect(getChainById(polygon.id)).toBeNull()
    expect(RPC_URLS[polygon.id]).toBeUndefined()
  })

  test("still names past deployments and links them to Polygonscan", () => {
    expect(RETIRED_CHAINS.some((retired) => retired.id === polygon.id)).toBeTrue()

    const chain = getDisplayChainById(polygon.id)
    expect(chain?.name).toBe("Polygon")
    expect(chain?.testnet).not.toBe(true)
    expect(chain?.iconUrl).toBe("/assets/chains/polygon-logo.png")
    if (!chain) {
      return
    }

    // Unlike a retired chain, Polygon is alive: its explorer still shows these contracts.
    expect(ETHERSCAN_V2_URLS[polygon.id]?.explorerUrl).toBe("https://polygonscan.com")
    expect(getExplorerUrl({ hash: ADDRESS, type: "address", viemChain: chain })).toBe(
      `https://polygonscan.com/address/${ADDRESS}`
    )
    expect(getExplorerUrl({ hash: TX_HASH, type: "tx", viemChain: chain })).toBe(
      `https://polygonscan.com/tx/${TX_HASH}`
    )
  })

  test("shared dashboard links to its deployments keep working", () => {
    for (const alias of ["polygon", "polygon-mainnet", "137"]) {
      expect(parseDeploymentChainFilter(alias)).toBe(polygon.id)
    }
  })
})
