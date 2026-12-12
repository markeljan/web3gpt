import type { Address, Hex } from "viem"
import { isAddress } from "viem"
import { metis, metisSepolia } from "viem/chains"

// Where the W3GPT Agent Hub (contracts/W3GPTAgentHub.sol) lives on each chain.
//
// The hub is deployed through the deterministic deployment proxy with a fixed
// salt, so its address is known before it exists: it depends only on the
// proxy, the salt, the committed creation bytecode and the two registry
// addresses the constructor takes. test/agent-hub-deployment.test.ts recomputes
// the addresses below from the committed artifact, so they cannot drift.
//
// Nothing in the app needs configuring after the hub is deployed. Code asks the
// chain whether there is code at the address (lib/agent-hub/client.ts) and
// falls back to ordinary deployments until there is.

/** Arachnid's deterministic deployment proxy. Checked on Metis Andromeda and Metis Sepolia. */
export const CREATE2_DEPLOYER: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C"

/** "W3GPT Agent Hub v1", right-padded to 32 bytes. */
export const AGENT_HUB_SALT: Hex = "0x5733475054204167656e74204875622076310000000000000000000000000000"

/** `agentId` for a launch that is not attributed to any agent. */
export const NO_AGENT = 2n ** 256n - 1n

export type AgentHubDeployment = {
  /** The hub. May not be deployed yet: see `isAgentHubLive`. */
  address: Address
  chainId: number
  /** ERC-8004 Identity Registry (an ERC-721: one token per agent). */
  identityRegistry: Address
  /** ERC-8004 Reputation Registry. */
  reputationRegistry: Address
}

/**
 * Lets an operator point at a hub deployed some other way, without a code
 * change. Each name is written out because Next only inlines `NEXT_PUBLIC_*`
 * variables that are referenced statically.
 */
const ADDRESS_OVERRIDES: Record<number, string | undefined> = {
  [metis.id]: process.env.NEXT_PUBLIC_AGENT_HUB_METIS,
  [metisSepolia.id]: process.env.NEXT_PUBLIC_AGENT_HUB_METIS_SEPOLIA,
}

const withOverride = (deployment: AgentHubDeployment): AgentHubDeployment => {
  const override = ADDRESS_OVERRIDES[deployment.chainId]
  return override && isAddress(override) ? { ...deployment, address: override } : deployment
}

/** The canonical deployments, before any environment override. */
export const CANONICAL_AGENT_HUBS: Record<number, AgentHubDeployment> = {
  [metis.id]: {
    address: "0x804D69cceE5739A6F59C54F6c68F462721862eB2",
    chainId: metis.id,
    identityRegistry: "0x8004A169FB4a3325136EB29fA0ceB6D2e539a432",
    reputationRegistry: "0x8004BAa17C55a88189AE136b182e5fdA19dE9b63",
  },
  [metisSepolia.id]: {
    address: "0x0D6d7137ae9711932947559eFb5ba7dFFC9a2d99",
    chainId: metisSepolia.id,
    identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
    reputationRegistry: "0x8004B663056A597Dffe9eCcC1965A193B7388713",
  },
}

export const AGENT_HUB_CHAIN_IDS: number[] = Object.keys(CANONICAL_AGENT_HUBS).map(Number)

/** The mainnet the agents platform (metis.fun) runs on. */
export const AGENT_PLATFORM_CHAIN_ID: number = metis.id

/**
 * How long the server keeps one read of the hub. A page shows a change that
 * was just confirmed at most this much later.
 */
export const HUB_SNAPSHOT_TTL_SECONDS = 20

/** The hub for a chain, or undefined when the chain has none. */
export const getAgentHub = (chainId: number | undefined): AgentHubDeployment | undefined => {
  const deployment = chainId === undefined ? undefined : CANONICAL_AGENT_HUBS[chainId]
  return deployment ? withOverride(deployment) : undefined
}

/** `eip155:<chainId>:<identityRegistry>`, the registry id format of ERC-8004 registration files. */
export const getAgentRegistryId = ({ chainId, identityRegistry }: AgentHubDeployment): string =>
  `eip155:${chainId}:${identityRegistry}`
