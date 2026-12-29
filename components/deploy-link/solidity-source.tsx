"use client"

import { HighlightedCode } from "@/components/highlighted-code"

const SOURCE_BOX_STYLE = {
  borderTop: "1px solid var(--border)",
  maxHeight: "32rem",
  overflow: "auto",
  padding: "1rem",
} as const

/** Read-only source. The chat's CodeBlock has a deploy button of its own, for a single file. */
export function SoliditySource({ value }: { value: string }) {
  return <HighlightedCode code={value} fontSize="0.85rem" language="solidity" style={SOURCE_BOX_STYLE} />
}
