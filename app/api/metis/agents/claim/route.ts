import { NextResponse } from "next/server"
import type { Hash } from "viem"
import { isHash, WaitForTransactionReceiptTimeoutError } from "viem"
import { getHubChainClient } from "@/lib/agent-hub/client"
import { getAgentHub } from "@/lib/agent-hub/config"
import { invalidateHubSnapshot } from "@/lib/agent-hub/reads"
import { AgentRegistrationMismatchError, verifyAgentRegistration } from "@/lib/agent-hub/registration-verification"
import { storeAgentDirect } from "@/lib/data/kv"
import {
  claimAgentDraft,
  deleteAgentDraft,
  getAgentDraft,
  getOnchainAgentId,
  releaseAgentDraftClaim,
  storeOnchainAgentLink,
} from "@/lib/data/onchain-agents"
import { getClientIp, hitRateLimit, LIMITS, rateLimitHeaders } from "@/lib/rate-limit"

const RECEIPT_TIMEOUT_MS = 30_000
const MAX_AGENT_ID_LENGTH = 100

const refuse = (error: string, status: number, code?: string) =>
  NextResponse.json(code ? { code, error } : { error }, { status })

/**
 * Step two of putting an agent on-chain: after the wallet called `registerAgent`
 * on the W3GPT Agent Hub, read the transaction back from the chain and, if the
 * hub listed the drafted agent for the drafted wallet, publish the agent and
 * link it to its identity. Nothing from the request is recorded except the
 * transaction hash to look at; calling it twice returns the same link.
 */
export async function POST(request: Request) {
  const limit = await hitRateLimit(LIMITS.agentClaim, getClientIp(request.headers))
  if (!limit.ok) {
    return NextResponse.json({ error: "Too many requests" }, { headers: rateLimitHeaders(limit), status: 429 })
  }

  try {
    const body = await request.json()
    const chainId = Number(body?.chainId)
    const agentId = typeof body?.agentId === "string" ? body.agentId : ""
    const txHash = typeof body?.txHash === "string" ? body.txHash : ""
    const hub = getAgentHub(chainId)
    const client = getHubChainClient(chainId)
    if (!(hub && client)) {
      return refuse("The agents platform is not available on that chain", 400, "unsupported_chain")
    }
    if (!(agentId && agentId.length <= MAX_AGENT_ID_LENGTH && isHash(txHash))) {
      return refuse("agentId and txHash are required", 400)
    }

    const draft = await getAgentDraft(chainId, agentId)
    if (!draft) {
      // Already recorded (a retry), or never drafted, or expired.
      const onchainAgentId = await getOnchainAgentId(agentId, chainId)
      return onchainAgentId
        ? NextResponse.json({ agentId, chainId, onchainAgentId })
        : refuse("No pending registration for this agent. It may have expired.", 404, "draft_not_found")
    }

    let verified: ReturnType<typeof verifyAgentRegistration>
    try {
      const receipt = await client.waitForTransactionReceipt({ hash: txHash as Hash, timeout: RECEIPT_TIMEOUT_MS })
      verified = verifyAgentRegistration(
        { receipt },
        { agentUri: draft.agentUri, hubAddress: hub.address, ownerAddress: draft.ownerAddress }
      )
    } catch (error) {
      if (error instanceof AgentRegistrationMismatchError) {
        return refuse(error.message, 400, "registration_mismatch")
      }
      if (error instanceof WaitForTransactionReceiptTimeoutError) {
        // The draft stays, so the same request works once the transaction is confirmed.
        return refuse("The registration transaction is not confirmed yet. Try again in a moment.", 409, "not_confirmed")
      }
      throw error
    }

    if (!(await claimAgentDraft(chainId, agentId))) {
      return refuse("This registration is already being recorded", 409)
    }
    try {
      if (draft.agent) {
        await storeAgentDirect({ ...draft.agent, id: agentId })
      }
      const link = await storeOnchainAgentLink({
        agentId,
        agentUri: draft.agentUri,
        chainId,
        linkedAt: Date.now(),
        onchainAgentId: verified.onchainAgentId,
        owner: verified.owner,
        txHash: txHash as Hash,
      })
      await Promise.all([deleteAgentDraft(chainId, agentId), invalidateHubSnapshot(chainId)])
      return NextResponse.json({ agentId, chainId, onchainAgentId: link.onchainAgentId, owner: link.owner })
    } finally {
      await releaseAgentDraftClaim(chainId, agentId)
    }
  } catch (error) {
    console.error("agent claim failed", error)
    return refuse("Failed to record the agent registration", 500)
  }
}
