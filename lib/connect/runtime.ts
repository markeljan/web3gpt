import type { Hash, Hex } from "viem"
import { bytesToHex, hexToBytes, keccak256 } from "viem"
import type { Build } from "@/lib/connect/schema"

export type ImmutableReferences = Build["immutableReferences"]

// solc leaves zeros in the runtime where an immutable goes, and the constructor
// writes the value there at creation. Put the zeros back so that every other
// byte of installed code can be compared with the build. All slots of one
// immutable must hold the same value. Nothing is returned if the code can't fit.
export function runtimeTemplate(code: Hex, references: ImmutableReferences = {}): Hex | undefined {
  const bytes = hexToBytes(code)
  for (const slots of Object.values(references)) {
    const values = new Set<Hex>()
    for (const { start, length } of slots) {
      const end = start + length
      if (!Number.isSafeInteger(start) || start < 0 || length !== 32 || end > bytes.length) {
        return
      }
      values.add(bytesToHex(bytes.subarray(start, end)))
      bytes.fill(0, start, end)
    }
    if (values.size !== 1) {
      return
    }
  }
  return bytesToHex(bytes)
}

export function matchesRuntime(code: Hex, runtimeHash: Hash, references: ImmutableReferences) {
  const template = runtimeTemplate(code, references)
  return template !== undefined && keccak256(template) === runtimeHash
}
