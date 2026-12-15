import type { Agent } from "@/lib/types"

// The ERC-8004 registration file of a W3GPT agent: the JSON an identity's
// `agentURI` points to. It says what the agent is, where to reach it, and which
// on-chain identities are the same agent, so that anyone reading the registry
// can find the agent and anyone reading the file can find its reputation.

export const REGISTRATION_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1"

export type AgentRegistration = {
  /** The ERC-8004 identity id. */
  agentId: number
  /** `eip155:<chainId>:<identityRegistry>`. */
  agentRegistry: string
}

/** Where an agent's registration file is served. This is the `agentURI` put on-chain. */
export const getRegistrationUrl = (origin: string, agentId: string): string =>
  `${origin}/api/agents/${encodeURIComponent(agentId)}/registration`

/** Built-in agents have pictures served by this app (`/assets/...`); anything else is already absolute. */
export const toAbsoluteUrl = (url: string, origin: string): string => (url.startsWith("/") ? `${origin}${url}` : url)

export const buildRegistrationFile = ({
  agent,
  origin,
  registrations,
}: {
  agent: Pick<Agent, "description" | "id" | "imageUrl" | "name">
  origin: string
  registrations: AgentRegistration[]
}) => {
  const id = encodeURIComponent(agent.id)
  return {
    active: true,
    description: agent.description,
    image: toAbsoluteUrl(agent.imageUrl, origin),
    name: agent.name,
    registrations,
    services: [
      // Chat with the agent in a browser.
      { endpoint: `${origin}/?a=${id}`, name: "web" },
      // The same agent over HTTP, for other agents. Described in /skill.md and /openapi.json.
      { endpoint: `${origin}/api/skill?agentId=${id}`, name: "web3gpt-skill", version: "2" },
    ],
    // Ratings come from wallets that launched a contract with the agent (W3GPT Agent Hub).
    supportedTrust: ["reputation"],
    type: REGISTRATION_TYPE,
    x402Support: false,
  }
}
