import "server-only"
import type { Address, Hex } from "viem"
import { getAddress, isAddress, isAddressEqual } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { redis } from "@/lib/redis"
import { assertTimeToSend } from "@/lib/solidity/deploy-deadline"

export const agentSepolia = 11_155_111

type AgentAccount = ReturnType<typeof getDeployerAccount>
const signingKey = /^[a-fA-F0-9]{64}$/u
export function getDeployerAccount() {
  const key = process.env.DEPLOYER_PRIVATE_KEY
  if (!key) {
    throw new Error("DEPLOYER_PRIVATE_KEY is not set")
  }
  try {
    if (signingKey.test(key)) {
      return privateKeyToAccount(`0x${key}`)
    }
  } catch {
    // Never propagate a library exception containing key material.
  }
  throw new Error("Invalid agent deployment configuration")
}

// Explicit production opt-in. An arbitrary caller cannot supply an address,
// choose an unapproved network, or select a different server credential.
export function agentSponsorAddress() {
  const pinned = process.env.W3GPT_CONNECT_AGENT_SEPOLIA
  if (process.env.VERCEL_ENV !== "production" || !pinned || !isAddress(pinned)) {
    return null
  }
  try {
    const address = getAddress(pinned)
    return isAddressEqual(getDeployerAccount().address, address) ? address : null
  } catch {
    return null
  }
}

// Both the web API and the OAuth connector must reserve the exact pending
// nonce before signing. Keep the reservation even on a lost RPC response.
export async function reserveAgentNonce(address: Address, nonce: number) {
  if (!Number.isSafeInteger(nonce) || nonce < 0 || agentSponsorAddress() !== address) {
    return false
  }
  const key = `agent:sepolia:nonce:${address.toLowerCase()}:${nonce}`
  return (await redis.set(key, "reserved", { nx: true, ex: 86_400 })) === "OK"
}

// viem estimates gas and fills the nonce before calling signTransaction.
// A constructor that reverts during estimation must never reserve a nonce.
export function webDeploymentSigner(account: AgentAccount, chainId: number, data: Hex, sendBy?: number): AgentAccount {
  if (chainId !== agentSepolia || agentSponsorAddress() !== account.address) {
    return account
  }
  return {
    ...account,
    async signTransaction(tx, options) {
      if (tx.chainId !== agentSepolia || tx.to || tx.value || tx.data !== data || tx.nonce === undefined) {
        throw new Error("Unexpected Sepolia deployment transaction")
      }
      assertTimeToSend(sendBy)
      if (!(await reserveAgentNonce(account.address, tx.nonce))) {
        throw new Error("Sepolia deployment nonce is reserved. Check the pending transaction.")
      }
      assertTimeToSend(sendBy)
      return account.signTransaction(tx, options)
    },
  }
}
