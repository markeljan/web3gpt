import "server-only"
import type { z } from "zod"
import type { Artifact, Principal } from "@/lib/connect/artifacts"
import { findBuild, sha256 } from "@/lib/connect/artifacts"
import { describeEntry, page, sizes } from "@/lib/connect/inspect"
import type { compareInput } from "@/lib/connect/schema"
import { ConnectError } from "@/lib/connect/storage"

type Comparison = z.infer<typeof compareInput>
type Kind = "source" | "abi" | "storage" | "gas"
type Change = { kind: Kind; key: string; change: "added" | "removed" | "changed"; before?: unknown; after?: unknown }
type Rows = Map<string, unknown>

function entries({ build, metadata }: Artifact) {
  if (!(build.abi && build.storage && build.gas)) {
    throw new ConnectError("RECOMPILE_REQUIRED")
  }
  const source: Rows = new Map([[`${metadata.contractName}.sol`, metadata.sourceSha256]])
  for (const dependency of metadata.dependencies ?? []) {
    source.set(dependency.path, dependency.sha256)
  }
  const abi: Rows = new Map()
  for (const item of build.abi) {
    const describe = describeEntry(item)
    const key = describe.signature ? `${item.type} ${describe.signature}` : item.type
    // Record full ABI differences, including indexed event parameters, return
    // types, mutability and tuple shapes. Avoid copying large nested tuples.
    const hash = sha256(JSON.stringify(item))
    const summary = {
      hash,
      selector: describe.selector,
      topic: describe.topic,
      ...("stateMutability" in item ? { mutability: item.stateMutability } : {}),
      ...(item.type === "function" ? { outputs: item.outputs.map((o) => o.type) } : {}),
      ...(item.type === "event" ? { indexed: item.inputs.map((i) => i.indexed ?? false) } : {}),
    }
    if (abi.has(key) && JSON.stringify(abi.get(key)) !== JSON.stringify(summary)) {
      throw new ConnectError("UNSUPPORTED_ARTIFACT")
    }
    abi.set(key, summary)
  }
  const storage: Rows = new Map(build.storage.map((s) => [`${s.slot}:${s.offset}`, s]))
  const gas: Rows = new Map(Object.entries(build.gas).map(([k, v]) => [k, v === "infinite" ? null : v]))
  return { source, abi, storage, gas }
}

function diff(kind: Kind, left: Rows, right: Rows) {
  const changes: Change[] = []
  const keys = Array.from(new Set([...left.keys(), ...right.keys()])).sort()
  for (const key of keys) {
    const before = left.get(key)
    const after = right.get(key)
    if (!left.has(key)) {
      changes.push({ kind, key, change: "added", after })
    } else if (!right.has(key)) {
      changes.push({ kind, key, change: "removed", before })
    } else if (JSON.stringify(before) !== JSON.stringify(after)) {
      changes.push({ kind, key, change: "changed", before, after })
    }
  }
  return changes
}

export async function compareArtifacts(principal: Principal, { before, after, offset = 0, limit = 20 }: Comparison) {
  const [a, b] = await Promise.all([findBuild(principal, before), findBuild(principal, after)])
  if (a.metadata.chainId !== b.metadata.chainId) {
    throw new ConnectError("WRONG_CHAIN")
  }
  const left = entries(a)
  const right = entries(b)
  const abi = diff("abi", left.abi, right.abi)
  const storage = diff("storage", left.storage, right.storage)
  const source = diff("source", left.source, right.source)
  const gas = diff("gas", left.gas, right.gas)
  const from = sizes(a.build)
  const to = sizes(b.build)
  const layoutChanged =
    a.build.storageLayoutSha256 && b.build.storageLayoutSha256
      ? a.build.storageLayoutSha256 !== b.build.storageLayoutSha256
      : null
  return {
    before,
    after,
    chainId: a.metadata.chainId,
    expiresAt: Math.min(a.expiresAt, b.expiresAt),
    compilerChanged: a.metadata.compilerVersion !== b.metadata.compilerVersion,
    constructorArgsChanged: a.metadata.constructorArgsSha256 !== b.metadata.constructorArgsSha256,
    runtimeChanged: a.metadata.runtimeBytecodeHash !== b.metadata.runtimeBytecodeHash,
    sizes: {
      before: from,
      after: to,
      runtimeDelta: to.runtimeBytes - from.runtimeBytes,
      initCodeDelta: to.initCodeBytes - from.initCodeBytes,
    },
    changes: {
      abi: abi.length,
      removedOrModifiedAbi: abi.filter((x) => x.change !== "added").length,
      storage: storage.length,
      layoutChanged,
      source: source.length,
      gas: gas.length,
    },
    ...page([...abi, ...storage, ...source, ...gas], offset, limit),
    note: "Use inspect_artifact for the full ABI. Storage rows cover top-level fields. layoutChanged also checks nested types and names, or is null for older records. Review changes manually before an upgrade.",
  }
}
