import "server-only"
import type { Abi } from "viem"
import { toEventSelector, toEventSignature, toFunctionSelector, toFunctionSignature } from "viem"
import type { z } from "zod"
import type { Principal } from "@/lib/connect/artifacts"
import { findBuild } from "@/lib/connect/artifacts"
import type { Build, inspectInput } from "@/lib/connect/schema"
import { ConnectError } from "@/lib/connect/storage"

type Request = z.infer<typeof inspectInput>
const byteCount = (value: string) => (value.length - 2) / 2
export function sizes(build: Build) {
  const runtimeBytes = byteCount(build.runtime)
  const creationBytes = byteCount(build.creation)
  const initCodeBytes = creationBytes + byteCount(build.constructorData)
  return {
    creationBytes,
    initCodeBytes,
    runtimeBytes,
    runtimeBytesRemaining: 24_576 - runtimeBytes,
    initCodeBytesRemaining: 49_152 - initCodeBytes,
  }
}

function content(build: Build, section: Request["section"]): unknown[] {
  if (section === "methods") {
    return Object.entries(build.methods).map(([signature, selector]) => ({ signature, selector: `0x${selector}` }))
  }
  if (!(build.abi && build.storage && build.gas)) {
    throw new ConnectError("RECOMPILE_REQUIRED")
  }
  if (section === "storage") {
    return build.storage
  }
  if (section === "gas") {
    return Object.entries(build.gas).map(([signature, gas]) => ({ signature, gas: gas === "infinite" ? null : gas }))
  }
  return build.abi.map(describeEntry)
}
export function describeEntry(entry: Abi[number]) {
  if (entry.type === "event") {
    return { entry, signature: toEventSignature(entry), topic: entry.anonymous ? null : toEventSelector(entry) }
  }
  if (entry.type === "function" || entry.type === "error") {
    const signature = toFunctionSignature(
      entry.type === "function" ? entry : { ...entry, type: "function", outputs: [], stateMutability: "pure" }
    )
    return { entry, signature, selector: toFunctionSelector(signature) }
  }
  return { entry }
}

export async function inspectArtifact(
  principal: Principal,
  { artifactId, section = "abi", offset = 0, limit = 20 }: Request
) {
  const { build, metadata, expiresAt } = await findBuild(principal, artifactId)
  const rows = content(build, section)
  const result = page(rows, offset, limit)
  return {
    artifactId,
    compilerVersion: metadata.compilerVersion,
    chainId: metadata.chainId,
    expiresAt,
    sizes: sizes(build),
    section,
    ...result,
    ...(section === "storage" && build.storageLayoutSha256 ? { storageLayoutSha256: build.storageLayoutSha256 } : {}),
    ...(section === "gas"
      ? { note: "Static solc execution estimates. Null means unbounded or unavailable. These are not network fees." }
      : {}),
  }
}

export function page(rows: unknown[], offset: number, limit: number) {
  if (offset > rows.length) {
    throw new ConnectError("INVALID_REQUEST")
  }
  const entries: unknown[] = []
  let bytes = 0
  for (const row of rows.slice(offset, offset + limit)) {
    bytes += Buffer.byteLength(JSON.stringify(row))
    if (bytes > 24_576) {
      if (!entries.length) {
        throw new ConnectError("TOO_LARGE")
      }
      break
    }
    entries.push(row)
  }
  const cursor = offset + entries.length

  return { offset, total: rows.length, nextOffset: cursor < rows.length ? cursor : null, entries }
}
