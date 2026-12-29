import "server-only"
import type { Address, Hash, Hex } from "viem"
import { BaseError, getAddress, isAddress, isAddressEqual } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { networks } from "@/lib/connect/schema"
import { pause } from "@/lib/pause"
import { redis } from "@/lib/redis"
import { assertTimeToSend } from "@/lib/solidity/deploy-deadline"

const sepolia = 11_155_111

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

// The account W3GPT Connect deploys from, which is the web chat's own. Naming its
// address is the opt-in, and only production can use it. The second name is the one
// from when sponsorship was for Sepolia alone, and keeps working.
export function connectDeployer(): Address | null {
  const pinned = process.env.W3GPT_CONNECT_AGENT || process.env.W3GPT_CONNECT_AGENT_SEPOLIA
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

const isShared = (chainId: number) => networks.some((id) => id === chainId)

// Long enough for a sent transaction to reach the pending pool, where the next
// nonce already counts it. Short, because a broadcast that failed leaves its nonce
// unused, and the next deployment needs exactly that one. The chain accepts each
// nonce only once, so running out can never cause a second deployment.
export const NONCE_RESERVATION_SECONDS = 300

// The web chat and W3GPT Connect sign with one account. Each must reserve the exact
// pending nonce before it signs, and keeps the reservation if the RPC doesn't answer.
export async function reserveAgentNonce(chainId: number, address: Address, nonce: number) {
  if (!(isShared(chainId) && Number.isSafeInteger(nonce)) || nonce < 0 || connectDeployer() !== address) {
    return false
  }
  const network = chainId === sepolia ? "sepolia" : chainId
  const key = `agent:${network}:nonce:${address.toLowerCase()}:${nonce}`
  return (await redis.set(key, "reserved", { nx: true, ex: NONCE_RESERVATION_SECONDS })) === "OK"
}

class NonceReservedError extends Error {}

// viem estimates gas and fills the nonce before calling signTransaction.
// A constructor that reverts during estimation must never reserve a nonce.
export function webDeploymentSigner(account: AgentAccount, chainId: number, data: Hex, sendBy?: number): AgentAccount {
  if (!isShared(chainId) || connectDeployer() !== account.address) {
    return account
  }
  return {
    ...account,
    async signTransaction(tx, options) {
      if (tx.chainId !== chainId || tx.to || tx.value || tx.data !== data || tx.nonce === undefined) {
        throw new Error("Unexpected deployment transaction")
      }
      assertTimeToSend(sendBy)
      if (!(await reserveAgentNonce(chainId, account.address, tx.nonce))) {
        throw new NonceReservedError("Another deployment is being sent from this wallet. Nothing was sent. Try again.")
      }
      assertTimeToSend(sendBy)
      return account.signTransaction(tx, options)
    },
  }
}

const RESERVATION_ATTEMPTS = 5

/**
 * Sends a web deployment, waiting its turn while another one holds the nonce. Only
 * that case is tried again: nothing has been signed when it happens.
 */
export async function sendInTurn(send: () => Promise<Hash>, attempts = RESERVATION_ATTEMPTS): Promise<Hash> {
  try {
    return await send()
  } catch (error) {
    // viem wraps what the signer throws.
    const reserved = error instanceof BaseError && error.walk((cause) => cause instanceof NonceReservedError)
    if (!reserved || attempts <= 1) {
      throw error
    }
    await pause(2000)
    return sendInTurn(send, attempts - 1)
  }
}
