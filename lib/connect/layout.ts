import { createHash } from "node:crypto"
import type { Contract } from "solc"

type Layout = Contract["storageLayout"]
type Field = Layout["storage"][number]
type DetailedType = Layout["types"][string] & {
  key?: string
  value?: string
  base?: string
  members?: Field[]
}

// solc type IDs include AST node numbers. Assign local indices when a type
// is first reached from a field. This also handles recursive mappings in a
// bounded pass. Names stay in the digest, so a rename requires review.
export function storageDigest(layout: Layout) {
  const index = new Map<string, number>()
  function reference(type?: string) {
    if (!type) {
      return null
    }
    if (!index.has(type)) {
      index.set(type, index.size)
    }
    return index.get(type) ?? null
  }
  const field = ({ label, slot, offset, type }: Field) => ({ label, slot, offset, type: reference(type) })
  const fields = layout.storage.map(field)
  const types: {
    label: string
    bytes: string
    encoding: string
    key: number | null
    value: number | null
    base: number | null
    members: ReturnType<typeof field>[]
  }[] = []
  for (const id of index.keys()) {
    const info: DetailedType = layout.types[id]
    types.push({
      label: info.label,
      bytes: info.numberOfBytes,
      encoding: info.encoding,
      key: reference(info.key),
      value: reference(info.value),
      base: reference(info.base),
      members: info.members?.map(field) ?? [],
    })
  }
  return `0x${createHash("sha256").update(JSON.stringify({ fields, types })).digest("hex")}`
}
