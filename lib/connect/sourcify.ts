import "server-only"
import type { Address, Hash, Hex } from "viem"
import { z } from "zod"
import type { Artifact, Expected, Metadata } from "@/lib/connect/artifacts"
import type { Submission, Verification } from "@/lib/connect/explorer"
import { sourceMatches } from "@/lib/connect/explorer"
import { matchesRuntime } from "@/lib/connect/runtime"
import { sourcifyRequest } from "@/lib/connect/sourcify-http"
import { put, read } from "@/lib/connect/storage"

const bytes = /^0x(?:[0-9a-fA-F]{2})+$/u
const versionPrefix = /^v/u
const id = z.object({ verificationId: z.uuid() })
const job = id.extend({ isJobCompleted: z.boolean(), error: z.unknown().optional() })
const contract = z.object({
  address: z.string(),
  chainId: z.string(),
  creationMatch: z.string().nullable(),
  runtimeMatch: z.string().nullable(),
  deployment: z.object({ transactionHash: z.string() }),
  compilation: z.object({ language: z.string(), compilerVersion: z.string(), fullyQualifiedName: z.string() }),
  stdJsonInput: z.object({
    language: z.literal("Solidity"),
    sources: z.record(z.string(), z.object({ content: z.string() })),
  }),
  runtimeBytecode: z.object({ onchainBytecode: z.string().regex(bytes) }),
})
const fields =
  "compilation.language,compilation.compilerVersion,compilation.fullyQualifiedName,deployment.transactionHash,stdJsonInput,runtimeBytecode.onchainBytecode"
const name = (metadata: Metadata) => `${metadata.contractName}.sol:${metadata.contractName}`
const compiler = (version: string) => version.replace(versionPrefix, "")

// Only called by verify_contract, which people ask for separately, and only for a
// confirmed deployment. No secrets, RPC details or personal identifiers.
export async function submitSourcify({ build, metadata }: Artifact, address: Address, hash: Hash): Promise<Submission> {
  const result = await sourcifyRequest(
    `verify/${metadata.chainId}/${address}`,
    JSON.stringify({
      stdJsonInput: JSON.parse(build.input),
      contractIdentifier: name(metadata),
      compilerVersion: compiler(metadata.compilerVersion),
      creationTransactionHash: hash,
    })
  )
  if (result.status === 400 || result.status === 422) {
    return { state: "failed" }
  }
  const ticket = id.safeParse(result.value)
  if (result.status === 202 && ticket.success) {
    return { state: "submitted", guid: ticket.data.verificationId }
  }
  // An already-verified or ambiguous submission can only succeed via readback.
  return { state: "unknown" }
}

// Sourcify leaves immutable values out of its own exact match, as we do here.
export function matchSourcify(
  value: unknown,
  { metadata, immutableReferences }: Expected,
  address: Address,
  hash: Hash
): Verification {
  const parsed = contract.safeParse(value)
  if (!parsed.success) {
    return "unknown"
  }
  const result = parsed.data
  const { compilation } = result
  if (
    result.chainId !== String(metadata.chainId) ||
    result.address.toLowerCase() !== address.toLowerCase() ||
    result.creationMatch !== "exact_match" ||
    result.runtimeMatch !== "exact_match" ||
    result.deployment.transactionHash.toLowerCase() !== hash ||
    compilation.language.toLowerCase() !== "solidity" ||
    compiler(compilation.compilerVersion) !== compiler(metadata.compilerVersion) ||
    compilation.fullyQualifiedName !== name(metadata) ||
    !matchesRuntime(result.runtimeBytecode.onchainBytecode as Hex, metadata.runtimeBytecodeHash, immutableReferences) ||
    !sourceMatches(JSON.stringify(result.stdJsonInput), metadata)
  ) {
    return "mismatch"
  }
  return "verified"
}

export async function sourcifyStatus(
  submission: Submission,
  address: Address,
  expected: Expected,
  hash: Hash,
  key: string
): Promise<Verification> {
  const { metadata } = expected
  if (submission.state === "failed") {
    return "failed"
  }
  // A new submission must not inherit the cached failure of the one before.
  const attempt = submission.state === "submitted" ? submission.guid : submission.state
  const cache = `${key}:sourcify:${hash}:${metadata.artifactId}:${attempt}`
  const prior = await read<Verification>(cache)
  if (prior) {
    return prior
  }
  // verify_contract asks again after four seconds. Anything faster waits for its turn.
  if (!(await put(`${cache}:poll`, true, 3))) {
    return "pending"
  }
  if (submission.state === "submitted") {
    const reply = await sourcifyRequest(`verify/${submission.guid}`)
    const result = job.safeParse(reply.value)
    if (!result.success || reply.status !== 200 || result.data.verificationId !== submission.guid) {
      return "unknown"
    }
    if (!result.data.isJobCompleted) {
      return "pending"
    }
    if (result.data.error) {
      await put(cache, "failed", 300)
      return "failed"
    }
  }
  const record = await sourcifyRequest(`contract/${metadata.chainId}/${address}?fields=${fields}`)
  if (record.status !== 200) {
    return "unknown"
  }
  const result = matchSourcify(record.value, expected, address, hash)
  if (result === "verified" || result === "mismatch") {
    await put(cache, result, 300)
  }
  return result
}
