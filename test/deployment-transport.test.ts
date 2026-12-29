import { describe, expect, test } from "bun:test"
import { polygonAmoy } from "viem/chains"
import { getChainById } from "@/lib/config"
import { POLYGON_AMOY_PUBLIC_RPC_URL } from "@/lib/constants"
import { getDeploymentRpcUrls } from "@/lib/solidity/deployment-transport"

describe("Polygon deployment RPCs", () => {
  const amoy = getChainById(polygonAmoy.id) ?? polygonAmoy
  const publicUrls = [POLYGON_AMOY_PUBLIC_RPC_URL, "https://polygon-amoy-public.nodies.app"]

  test("has a second public endpoint for when the first one fails", () => {
    expect(getDeploymentRpcUrls(amoy)).toEqual(publicUrls)
  })

  test("prefers a configured provider while preserving the public fallback", () => {
    expect(getDeploymentRpcUrls(amoy, "https://polygon-amoy.example.com")).toEqual([
      "https://polygon-amoy.example.com",
      ...publicUrls,
    ])
  })
})
