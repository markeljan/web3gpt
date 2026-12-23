import type { CompileInput } from "@/lib/connect/schema"

// Source-unit names exist only inside solc Standard JSON. Never use them for
// filesystem or URL lookups. Canonical order makes a retry independent of the
// order in which an IDE supplied the files.
export const MAX_SOURCE_BYTES = 49_152
export const MAX_DEPENDENCIES = 8
export const unitName = /^(?:@?[A-Za-z0-9_-]+\/){0,10}[A-Za-z0-9_][A-Za-z0-9_.-]*\.sol$/u

export function projectSources(input: CompileInput) {
  const entry = `${input.contractName}.sol`
  const files = [...(input.dependencies ?? [])].sort((a, b) => (a.path < b.path ? -1 : Number(a.path > b.path)))
  const names = new Set([entry])
  const sources: Record<string, { content: string }> = { [entry]: { content: input.source } }
  let size = Buffer.byteLength(input.source)
  if (!input.source.isWellFormed() || files.length > MAX_DEPENDENCIES) {
    return { error: "INVALID_REQUEST" } as const
  }
  for (const { path, source } of files) {
    if (names.has(path) || path.length > 144 || !unitName.test(path) || !source || !source.isWellFormed()) {
      return { error: "INVALID_REQUEST" } as const
    }
    size += Buffer.byteLength(source)
    names.add(path)
    sources[path] = { content: source }
  }
  if (size > MAX_SOURCE_BYTES) {
    return { error: "TOO_LARGE" } as const
  }
  return { error: null, entry, files, sources, size }
}
