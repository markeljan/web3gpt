import { describe, expect, mock, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { monadTestnet } from "viem/chains"
import { BLOCKSCOUT_URLS } from "@/lib/blockscout"
import { getChainById, getChainDetails, getDisplayChainById } from "@/lib/config"
import { AGENT_DEPLOY_CHAINS, RPC_URLS, SUPPORTED_CHAINS } from "@/lib/constants"
import { parseDeploymentChainFilter } from "@/lib/deployment-analytics"
import { ETHERSCAN_V2_URLS } from "@/lib/etherscan"
import { getDeploymentRpcUrls } from "@/lib/solidity/deployment-transport"
import { getExplorerUrl } from "@/lib/utils"

mock.module("server-only", () => ({}))

const { buildAgentSystemPrompt } = await import("@/lib/agent-chat")

const ADDRESS = "0x0000000000000000000000000000000000001014"
const TX_HASH = "0x1111111111111111111111111111111111111111111111111111111111111111"

describe("Monad Testnet chain support", () => {
  test("offers Monad Testnet for agent and wallet deployments", () => {
    expect(monadTestnet.id).toBe(10_143)
    expect(monadTestnet.testnet).toBeTrue()
    expect(AGENT_DEPLOY_CHAINS.some((chain) => chain.id === monadTestnet.id)).toBeTrue()
    expect(SUPPORTED_CHAINS.some((chain) => chain.id === monadTestnet.id)).toBeTrue()

    const monadChain = getChainById(monadTestnet.id)
    expect(monadChain?.name).toBe("Monad Testnet")
    expect(monadChain?.iconUrl).toBe("/assets/chains/monad-logo.png")
    expect(getDisplayChainById(monadTestnet.id)?.name).toBe("Monad Testnet")
    expect(existsSync(join(process.cwd(), "public", "assets", "chains", "monad-logo.png"))).toBeTrue()
  })

  test("configures Etherscan v2 verification and Monadscan explorer links", () => {
    expect(BLOCKSCOUT_URLS[monadTestnet.id]).toBeUndefined()
    expect(ETHERSCAN_V2_URLS[monadTestnet.id]).toEqual({
      apiUrl: "https://api.etherscan.io/v2/api?chainid=10143",
      explorerUrl: "https://testnet.monadscan.com/",
    })

    const chain = getChainById(monadTestnet.id)
    expect(chain).not.toBeNull()
    if (!chain) {
      return
    }

    expect(getChainDetails(chain)).toMatchObject({
      explorerApiUrl: "https://api.etherscan.io/v2/api?chainid=10143",
      explorerType: "etherscan",
      explorerUrl: "https://testnet.monadscan.com/",
    })
    expect(getExplorerUrl({ hash: ADDRESS, type: "address", viemChain: chain })).toBe(
      `https://testnet.monadscan.com/address/${ADDRESS}`
    )
    expect(getExplorerUrl({ hash: TX_HASH, type: "tx", viemChain: chain })).toBe(
      `https://testnet.monadscan.com/tx/${TX_HASH}`
    )
  })

  test("configures RPC with public fallback, agent prompt, and contracts filter aliases", () => {
    expect(RPC_URLS[monadTestnet.id]).toBeTruthy()
    expect(getDeploymentRpcUrls(monadTestnet)).toContain("https://testnet-rpc.monad.xyz")
    expect(buildAgentSystemPrompt("Test instructions")).toContain("Monad Testnet (chainId: 10143)")
    expect(parseDeploymentChainFilter("monad-testnet")).toBe(10_143)
    expect(parseDeploymentChainFilter("10143")).toBe(10_143)
  })
})
