import type { Address, Hex } from "viem"
import { decodeEventLog, isAddressEqual } from "viem"
import { agentHubAbi } from "@/lib/agent-hub/abi"

/**
 * Checks an agent registration against the chain.
 *
 * A W3GPT agent is linked to an on-chain identity only when the hub itself
 * logged that identity being listed (1) for the registration URL this server
 * issued for the agent and (2) by the wallet the draft was made for. The second
 * condition matters: the URL is public as soon as the transaction is, so without
 * it anyone could register the same URL first and have their identity, and with
 * it the launch fees, attached to someone else's agent.
 *
 * Everything returned comes from the event, never from the request.
 */

export type AgentRegistrationEvidence = {
  receipt: {
    logs: readonly { address: Address; data: Hex; topics: readonly Hex[] }[]
    status: "success" | "reverted"
  }
}

export type VerifiedAgentRegistration = {
  /** Wei per launch, as a decimal string. */
  launchFee: string
  /** The ERC-8004 identity id, as a decimal string. */
  onchainAgentId: string
  owner: Address
}

export class AgentRegistrationMismatchError extends Error {}

/** The `AgentListed` events `hubAddress` emitted in this receipt. Logs from other contracts are ignored. */
export const findAgentListedEvents = (logs: AgentRegistrationEvidence["receipt"]["logs"], hubAddress: Address) =>
  logs.flatMap((log) => {
    if (!isAddressEqual(log.address, hubAddress)) {
      return []
    }
    try {
      const event = decodeEventLog({
        abi: agentHubAbi,
        data: log.data,
        eventName: "AgentListed",
        topics: log.topics as [Hex, ...Hex[]],
      })
      return [event.args]
    } catch {
      return []
    }
  })

export function verifyAgentRegistration(
  { receipt }: AgentRegistrationEvidence,
  { agentUri, hubAddress, ownerAddress }: { agentUri: string; hubAddress: Address; ownerAddress: Address }
): VerifiedAgentRegistration {
  if (receipt.status !== "success") {
    throw new AgentRegistrationMismatchError("Registration transaction reverted")
  }
  const listed = findAgentListedEvents(receipt.logs, hubAddress).find(
    (event) => event.agentURI === agentUri && isAddressEqual(event.owner, ownerAddress)
  )
  if (!listed) {
    throw new AgentRegistrationMismatchError("The W3GPT Agent Hub did not list this agent for that wallet")
  }
  // Ids are a counter in the registry. One too large for a JavaScript number
  // would not survive the store's number parsing, so it is refused, not mangled.
  if (listed.agentId > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AgentRegistrationMismatchError("Agent id is out of range")
  }
  return {
    launchFee: listed.launchFee.toString(),
    onchainAgentId: listed.agentId.toString(),
    owner: listed.owner,
  }
}
