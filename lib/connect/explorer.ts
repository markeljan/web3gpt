import "server-only"
import type { Address } from "viem"
import { z } from "zod"
import type { Artifact, Metadata } from "@/lib/connect/artifacts"
import { sha256 } from "@/lib/connect/artifacts"
import { explorerRequest } from "@/lib/connect/explorer-http"
import { verificationForm } from "@/lib/solidity/verification"

export type Submission = { state: "submitted"; guid: string } | { state: "failed" | "unknown" | "published" }
export type Verification =
  | "unrequested"
  | "awaiting_approval"
  | "pending"
  | "unknown"
  | "failed"
  | "mismatch"
  | "verified"
  | "declined"
const guidPattern = /^[A-Za-z0-9_-]{8,128}$/u
const response = z.object({ status: z.string(), result: z.string() })
const published = z.object({
  status: z.literal("1"),
  result: z
    .array(
      z.object({
        SourceCode: z.string(),
        ContractName: z.string(),
        CompilerVersion: z.string(),
        SimilarMatch: z.string().optional(),
      })
    )
    .length(1),
})
const standard = z.object({ sources: z.record(z.string(), z.object({ content: z.string() })) })
const already = /already verified/iu

// Only called after a separate, owner-approved source release. Standard JSON is
// the exact byte-for-byte compiler input. No presumed MIT license for user code.
export async function submit(artifact: Artifact, address: Address): Promise<Submission> {
  const { build, metadata } = artifact
  const params = verificationForm({
    compilerVersion: build.compilerVersion,
    contractAddress: address,
    contractName: metadata.contractName,
    encodedConstructorArgs: build.constructorData.slice(2),
    fileName: `${metadata.contractName}.sol`,
    sourceCode: build.input,
    license: "1",
  })
  const reply = response.parse(await explorerRequest(metadata.chainId, params, true))
  if (already.test(reply.result)) {
    return { state: "published" }
  }
  if (reply.status === "1" && guidPattern.test(reply.result)) {
    return { state: "submitted", guid: reply.result }
  }
  return { state: "failed" }
}

export function sourceMatches(value: string, metadata: Metadata) {
  const dependencies = metadata.dependencies ?? []
  if (!dependencies.length && sha256(value) === metadata.sourceSha256) {
    return true
  }
  try {
    // Etherscan commonly surrounds the complete Standard JSON with extra braces.
    const json = value.startsWith("{{") && value.endsWith("}}") ? value.slice(1, -1) : value
    const { sources } = standard.parse(JSON.parse(json))
    const source = sources[`${metadata.contractName}.sol`]?.content
    return (
      Object.keys(sources).length === 1 + dependencies.length &&
      typeof source === "string" &&
      sha256(source) === metadata.sourceSha256 &&
      dependencies.every(
        ({ path, sha256: digest }) => Object.hasOwn(sources, path) && sha256(sources[path].content) === digest
      )
    )
  } catch {
    return false
  }
}

export async function verificationStatus(
  submission: Submission,
  address: Address,
  metadata: Metadata
): Promise<Verification> {
  if (submission.state === "failed") {
    return "failed"
  }
  if (submission.state === "submitted") {
    const params = new URLSearchParams({ module: "contract", action: "checkverifystatus", guid: submission.guid })
    const reply = response.parse(await explorerRequest(metadata.chainId, params))
    if (reply.result.includes("Fail - Unable to verify")) {
      return "failed"
    }
    if (reply.result === "Pending in queue" || reply.result === "In progress") {
      return "pending"
    }
    if (!((reply.status === "1" && reply.result === "Pass - Verified") || already.test(reply.result))) {
      return "unknown"
    }
  }
  // A submission GUID, an "already verified" response and a similar contract
  // are not proof. The caller has also checked the complete on-chain runtime.
  const params = new URLSearchParams({ module: "contract", action: "getsourcecode", address })
  const result = published.safeParse(await explorerRequest(metadata.chainId, params))
  if (!result.success) {
    return "unknown"
  }
  const [record] = result.data.result
  if (!record.SourceCode) {
    return submission.state === "unknown" ? "unknown" : "pending"
  }
  if (
    record.SimilarMatch ||
    record.ContractName !== metadata.contractName ||
    record.CompilerVersion !== metadata.compilerVersion ||
    !sourceMatches(record.SourceCode, metadata)
  ) {
    return "mismatch"
  }
  return "verified"
}
