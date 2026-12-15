import { describe, expect, mock, test } from "bun:test"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { getAddress, isAddress } from "viem"
import { metis, metisSepolia, polygon } from "viem/chains"
import {
  AGENT_HUB_CHAIN_IDS,
  AGENT_PLATFORM_CHAIN_ID,
  CANONICAL_AGENT_HUBS,
  getAgentHub,
  getAgentRegistryId,
} from "@/lib/agent-hub/config"
import { BLOCKSCOUT_URLS } from "@/lib/blockscout"
import { getChainById, getChainDetails, getDisplayChainById } from "@/lib/config"
import {
  AGENT_DEPLOY_CHAINS,
  DEFAULT_AGENT,
  METIS_ANDROMEDA_PUBLIC_RPC_URL,
  RPC_URLS,
  SUPPORTED_CHAINS,
} from "@/lib/constants"
import { parseDeploymentChainFilter } from "@/lib/deployment-analytics"
import { getDeploymentRpcUrls } from "@/lib/solidity/deployment-transport"
import { getExplorerUrl } from "@/lib/utils"

mock.module("server-only", () => ({}))

const { buildAgentSystemPrompt } = await import("@/lib/agent-chat")
const { isMainnetChain } = await import("@/lib/deploy-limits")

const ADDRESS = "0x0000000000000000000000000000000000001088"
const TX_HASH = "0x2222222222222222222222222222222222222222222222222222222222222222"

describe("Metis Andromeda chain support", () => {
  test("offers Metis Andromeda to agents and to wallets, next to Metis Sepolia", () => {
    expect(metis.id).toBe(1088)
    for (const chains of [AGENT_DEPLOY_CHAINS, SUPPORTED_CHAINS]) {
      expect(chains.some(({ id }) => id === metis.id)).toBeTrue()
      expect(chains.some(({ id }) => id === metisSepolia.id)).toBeTrue()
    }
    const chain = getChainById(metis.id)
    expect(chain?.name).toBe("Metis Andromeda")
    expect(chain?.nativeCurrency.symbol).toBe("METIS")
    expect(getDisplayChainById(metis.id)?.name).toBe("Metis Andromeda")
    expect(existsSync(join(process.cwd(), "public", chain?.iconUrl ?? "missing"))).toBeTrue()
  })

  test("is a mainnet, so server-wallet deployments use the mainnet budgets", () => {
    expect(getChainById(metis.id)?.testnet).not.toBe(true)
    expect(isMainnetChain(metis.id)).toBeTrue()
    expect(isMainnetChain(metisSepolia.id)).toBeFalse()
  })

  test("is the only mainnet, for agents and for wallets", () => {
    for (const chains of [AGENT_DEPLOY_CHAINS, SUPPORTED_CHAINS]) {
      expect(chains.filter((chain) => chain.testnet !== true).map(({ id }) => id)).toEqual([metis.id])
    }
    expect(getChainById(polygon.id)).toBeNull()
  })

  test("a testnet stays the default wallet chain", () => {
    expect(SUPPORTED_CHAINS[0].testnet).toBeTrue()
  })

  test("links and verifies on the Andromeda Blockscout explorer", () => {
    const chain = getChainById(metis.id)
    expect(chain).not.toBeNull()
    if (!chain) {
      return
    }
    expect(BLOCKSCOUT_URLS[metis.id]).toBe("https://andromeda-explorer.metis.io")
    expect(getChainDetails(chain)).toMatchObject({
      explorerApiUrl: "https://andromeda-explorer.metis.io/api",
      explorerType: "blockscout",
      explorerUrl: "https://andromeda-explorer.metis.io",
    })
    expect(getExplorerUrl({ hash: ADDRESS, type: "address", viemChain: chain })).toBe(
      `https://andromeda-explorer.metis.io/address/${ADDRESS}`
    )
    expect(getExplorerUrl({ hash: TX_HASH, type: "tx", viemChain: chain })).toBe(
      `https://andromeda-explorer.metis.io/tx/${TX_HASH}`
    )
  })

  test("uses a configured RPC first and keeps the public one as a fallback", () => {
    expect(RPC_URLS[metis.id]).toBe(METIS_ANDROMEDA_PUBLIC_RPC_URL)
    const urls = getDeploymentRpcUrls(metis, "https://rpc.example/metis")
    expect(urls[0]).toBe("https://rpc.example/metis")
    expect(urls).toContain(METIS_ANDROMEDA_PUBLIC_RPC_URL)
    expect(new Set(urls).size).toBe(urls.length)
  })

  test("is selectable on the contracts dashboard", () => {
    for (const alias of ["1088", "metis", "metis-andromeda", "metis-mainnet"]) {
      expect(parseDeploymentChainFilter(alias)).toBe(metis.id)
    }
    expect(parseDeploymentChainFilter("metis-sepolia")).toBe(metisSepolia.id)
    expect(parseDeploymentChainFilter("59902")).toBe(metisSepolia.id)
  })
})

describe("agent prompt on Metis", () => {
  test("lists the chain and warns about the pre-Cancun EVM on every surface", () => {
    for (const surface of ["web", "skill"] as const) {
      const prompt = buildAgentSystemPrompt("Test instructions", surface)
      expect(prompt).toContain("Metis Andromeda (chainId: 1088)")
      expect(prompt).toContain("pre-Cancun EVM")
      expect(prompt).toContain("5.4.0")
    }
  })

  test("offers no other mainnet: Polygon mainnet is not among the available chains", () => {
    for (const surface of ["web", "skill"] as const) {
      const prompt = buildAgentSystemPrompt("Test instructions", surface)
      expect(prompt).toContain("Polygon Amoy (chainId: 80002)")
      expect(prompt).not.toContain("chainId: 137)")
    }
    expect(DEFAULT_AGENT.instructions).toContain("one mainnet, Metis Andromeda")
    expect(DEFAULT_AGENT.instructions).not.toContain("Polygon")
  })

  test("the browser is steered to the user's wallet; the skill API is not offered a button it lacks", () => {
    const web = buildAgentSystemPrompt("Test instructions", "web")
    const skill = buildAgentSystemPrompt("Test instructions", "skill")
    expect(buildAgentSystemPrompt("Test instructions")).toBe(web)
    expect(web).toContain("Deploy Contract button")
    expect(web).toContain("W3GPT Agent Hub")
    expect(skill).not.toContain("Deploy Contract button")
    expect(skill).toContain("server wallet")
    for (const prompt of [web, skill]) {
      expect(prompt).toContain("address initialOwner")
    }
  })
})

describe("W3GPT Agent Hub configuration", () => {
  test("exists for Metis Andromeda and Metis Sepolia only", () => {
    expect([...AGENT_HUB_CHAIN_IDS].sort()).toEqual([metis.id, metisSepolia.id].sort())
    expect(AGENT_PLATFORM_CHAIN_ID).toBe(metis.id)
    expect(getAgentHub(polygon.id)).toBeUndefined()
    expect(getAgentHub(undefined)).toBeUndefined()
    for (const chainId of AGENT_HUB_CHAIN_IDS) {
      expect(getChainById(chainId)).not.toBeNull()
    }
  })

  test("addresses are valid checksummed addresses", () => {
    for (const hub of Object.values(CANONICAL_AGENT_HUBS)) {
      for (const address of [hub.address, hub.identityRegistry, hub.reputationRegistry]) {
        expect(isAddress(address)).toBeTrue()
        expect(getAddress(address)).toBe(address)
      }
    }
  })

  test("names the identity registry the way ERC-8004 registration files do", () => {
    const hub = getAgentHub(metis.id)
    expect(hub).toBeDefined()
    if (hub) {
      expect(getAgentRegistryId(hub)).toBe("eip155:1088:0x8004A169FB4a3325136EB29fA0ceB6D2e539a432")
    }
  })
})
