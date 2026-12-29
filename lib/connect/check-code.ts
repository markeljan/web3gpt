import "server-only"
import type { Address, Hash } from "viem"
import {
  getAddress,
  getContractAddress,
  isAddress,
  isAddressEqual,
  keccak256,
  TransactionReceiptNotFoundError,
} from "viem"
import type { z } from "zod"
import type { Metadata, Principal } from "@/lib/connect/artifacts"
import { findBuild } from "@/lib/connect/artifacts"
import type { Client } from "@/lib/connect/chain"
import { network, onNetwork } from "@/lib/connect/chain"
import { matchesRuntime } from "@/lib/connect/runtime"
import type { checkCodeInput } from "@/lib/connect/schema"
import { ConnectError, limit } from "@/lib/connect/storage"

const blockHashPattern = /^0x[0-9a-f]{64}$/iu
const bytesPattern = /^0x(?:[0-9a-f]{2})*$/iu
const coverage =
  "The comparison covers deployed code and, if supplied, the direct creation transaction. It does not check published source, proxy implementations, storage or security."
const immutableCoverage =
  "Immutable values are left out, so expectedRuntimeHash is not the hash of the deployed code. A creation_match covers the constructor arguments that set them."

// A public chain can establish a bytecode match without disclosing the build
// to the RPC. This is deliberately separate from explorer publication.
async function creation(client: Client, metadata: Metadata, address: Address, hash: Hash, anchor: bigint) {
  const receipt = await client.getTransactionReceipt({ hash }).catch((error) => {
    if (error instanceof TransactionReceiptNotFoundError) {
      return null
    }
    throw error
  })
  if (!receipt || receipt.blockNumber > anchor) {
    return { status: "pending" } as const
  }
  if (receipt.transactionHash !== hash || receipt.to !== null) {
    return { status: "creation_mismatch" } as const
  }
  const block = await client.getBlock({ blockNumber: receipt.blockNumber })
  if (block.number !== receipt.blockNumber || block.hash !== receipt.blockHash || !blockHashPattern.test(block.hash)) {
    return { status: "pending" } as const
  }
  if (receipt.status === "reverted") {
    return { status: "reverted" } as const
  }
  if (receipt.status !== "success" || !receipt.contractAddress || !isAddressEqual(receipt.contractAddress, address)) {
    return { status: "creation_mismatch" } as const
  }
  const tx = await client.getTransaction({ hash })
  if (
    tx.hash !== hash ||
    tx.to !== null ||
    tx.blockHash !== receipt.blockHash ||
    tx.blockNumber !== receipt.blockNumber ||
    tx.chainId !== metadata.chainId ||
    !isAddressEqual(tx.from, receipt.from) ||
    !Number.isSafeInteger(tx.nonce) ||
    tx.nonce < 0 ||
    !isAddressEqual(getContractAddress({ from: tx.from, nonce: BigInt(tx.nonce) }), address) ||
    !bytesPattern.test(tx.input) ||
    keccak256(tx.input) !== metadata.initCodeHash
  ) {
    return { status: "creation_mismatch" } as const
  }
  return {
    status: "creation_match",
    creationBlock: String(receipt.blockNumber),
    creationBlockHash: receipt.blockHash,
    confirmations: String(anchor - receipt.blockNumber + 2n),
    costWei: String(receipt.gasUsed * receipt.effectiveGasPrice),
  } as const
}

async function anchoredBlock(client: Client, height: bigint) {
  const block = await client.getBlock({ blockNumber: height })
  if (block.number !== height || !blockHashPattern.test(block.hash)) {
    throw new ConnectError("UNAVAILABLE")
  }
  return block.hash
}

export async function checkDeployedCode(principal: Principal, input: z.infer<typeof checkCodeInput>) {
  if (process.env.VERCEL_ENV === "preview") {
    throw new ConnectError("CODE_CHECK_DISABLED")
  }
  if (!isAddress(input.address)) {
    throw new ConnectError("INVALID_REQUEST")
  }
  const { artifactId, chainId } = input
  const { metadata, build } = await findBuild(principal, artifactId)
  if (chainId !== metadata.chainId) {
    throw new ConnectError("WRONG_CHAIN")
  }
  const address = getAddress(input.address)
  const hash = input.transactionHash?.toLowerCase() as Hash | undefined
  const { explorer } = network(chainId)
  const summary = {
    artifactId,
    chainId,
    address,
    explorerUrl: `${explorer}/address/${address}`,
    ...(hash ? { transactionHash: hash, transactionUrl: `${explorer}/tx/${hash}` } : {}),
    expectedRuntimeHash: metadata.runtimeBytecodeHash,
    sourceVerification: "not_checked",
    ...(metadata.hasImmutables
      ? { immutableValues: "not_checked", note: `${coverage} ${immutableCoverage}` }
      : { note: coverage }),
  }
  await limit("code-check", principal.owner, 20)
  return onNetwork(chainId, async (client) => {
    const head = await client.getBlockNumber({ cacheTime: 0 })
    if (head < 1n) {
      return { ...summary, status: "pending" }
    }
    const height = head - 1n
    const blockHash = await anchoredBlock(client, height)
    const code = await client.getCode({ address, blockNumber: height })
    if (code !== undefined && !bytesPattern.test(code)) {
      throw new ConnectError("UNAVAILABLE")
    }
    const runtimeHash = code && code !== "0x" ? keccak256(code) : null
    const result = hash
      ? await creation(client, metadata, address, hash, height)
      : ({ status: "runtime_match" } as const)
    if ((await anchoredBlock(client, height)) !== blockHash) {
      return { ...summary, status: "pending" }
    }
    if ((await client.getChainId()) !== chainId) {
      throw new ConnectError("UNAVAILABLE")
    }
    const observed = { ...summary, blockHash, blockNumber: String(height), runtimeHash }
    if (result.status === "pending" || result.status === "reverted" || result.status === "creation_mismatch") {
      return { ...observed, ...result }
    }
    if (!(code && runtimeHash)) {
      return { ...observed, status: "no_code" }
    }
    if (!matchesRuntime(code, metadata.runtimeBytecodeHash, build.immutableReferences)) {
      return { ...observed, status: "runtime_mismatch" }
    }
    return { ...observed, ...result }
  })
}
