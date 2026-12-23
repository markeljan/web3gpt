import type { Hex } from "viem"
import {
  getContractAddress,
  isAddressEqual,
  keccak256,
  parseTransaction,
  recoverTransactionAddress,
  serializeTransaction,
  toHex,
} from "viem"
import type { Quote } from "@/lib/connect/chain"

export function unsigned(quote: Omit<Quote, "unsignedTxHash">, data: Hex) {
  return {
    chainId: quote.chainId,
    nonce: quote.nonce,
    gas: BigInt(quote.gas),
    maxFeePerGas: BigInt(quote.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(quote.maxPriorityFeePerGas),
    type: "eip1559" as const,
    value: 0n,
    data,
  }
}

const rawPattern = /^0x02(?:[0-9a-fA-F]{2})+$/u

export function matchesQuote(quote: Quote, data: Hex) {
  const tx = unsigned(quote, data)
  return (
    (tx.chainId === 80_002 || tx.chainId === 11_155_111) &&
    quote.valueWei === "0" &&
    quote.to === null &&
    quote.maxCostWei === String(tx.gas * tx.maxFeePerGas) &&
    isAddressEqual(quote.expectedAddress, getContractAddress({ from: quote.account, nonce: BigInt(tx.nonce) })) &&
    quote.dataHash === keccak256(data) &&
    quote.unsignedTxHash === keccak256(serializeTransaction(tx))
  )
}

// This request is for an EIP-1559 creation only. Never fall back to a wallet
// operation that sends before these exact bytes have been checked.
export function walletRequest(quote: Quote, data: Hex) {
  if (!matchesQuote(quote, data)) {
    throw new Error("Invalid creation request")
  }
  return {
    from: quote.account,
    chainId: toHex(quote.chainId),
    nonce: toHex(quote.nonce),
    type: "0x2",
    gas: toHex(BigInt(quote.gas)),
    maxFeePerGas: toHex(BigInt(quote.maxFeePerGas)),
    maxPriorityFeePerGas: toHex(BigInt(quote.maxPriorityFeePerGas)),
    value: "0x0",
    data,
  }
}

export async function checkedSignature(quote: Quote, data: Hex, raw: unknown) {
  try {
    if (
      typeof raw !== "string" ||
      raw.length < 136 ||
      raw.length > 99_500 ||
      !rawPattern.test(raw) ||
      !matchesQuote(quote, data)
    ) {
      return null
    }
    const signed = raw.toLowerCase() as `0x02${string}`
    const { r, s, yParity } = parseTransaction(signed)
    if (!(r && s && (yParity === 0 || yParity === 1))) {
      return null
    }
    // Reserialize the approved transaction with just the supplied signature.
    // Reject fee, nonce, recipient, value, calldata, access list or chain edits.
    const canonical = serializeTransaction(unsigned(quote, data), { r, s, yParity })
    if (canonical !== signed) {
      return null
    }
    const signer = await recoverTransactionAddress({ serializedTransaction: canonical })
    return isAddressEqual(signer, quote.account) ? canonical : null
  } catch {
    // Viem errors can contain a serialized transaction. Keep them local.
    return null
  }
}

export type SignOnlyProvider = { request: (input: { method: string; params?: unknown[] }) => Promise<unknown> }

export async function requestWalletSignature(provider: SignOnlyProvider, quote: Quote, data: Hex, expiresAt: number) {
  const tx = walletRequest(quote, data)
  if (Date.now() >= expiresAt) {
    return null
  }
  const accounts = await provider.request({ method: "eth_requestAccounts" })
  if (
    !Array.isArray(accounts) ||
    typeof accounts[0] !== "string" ||
    accounts[0].toLowerCase() !== quote.account.toLowerCase()
  ) {
    return null
  }
  const chain = await provider.request({ method: "eth_chainId" })
  if (typeof chain !== "string" || chain.toLowerCase() !== tx.chainId || Date.now() >= expiresAt) {
    return null
  }
  const signature = await provider.request({ method: "eth_signTransaction", params: [tx] })
  if (Date.now() >= expiresAt) {
    return null
  }
  return checkedSignature(quote, data, signature)
}
