"use client"

import { useTheme } from "next-themes"
import { Prism as SyntaxHighlighter } from "react-syntax-highlighter"
import { coldarkCold, coldarkDark } from "react-syntax-highlighter/dist/cjs/styles/prism"
import { useIsClient } from "@/lib/hooks/use-is-client"

/** Read-only source. The chat's CodeBlock has a deploy button of its own, for a single file. */
export function SoliditySource({ value }: { value: string }) {
  const isClient = useIsClient()
  const { resolvedTheme } = useTheme()
  return (
    <SyntaxHighlighter
      codeTagProps={{ style: { fontFamily: "var(--font-mono)", fontSize: "0.85rem" } }}
      customStyle={{
        background: "transparent",
        borderTop: "1px solid var(--border)",
        margin: 0,
        maxHeight: "32rem",
        overflow: "auto",
        padding: "1rem",
      }}
      language="solidity"
      PreTag="div"
      style={isClient && resolvedTheme !== "dark" ? coldarkCold : coldarkDark}
    >
      {value}
    </SyntaxHighlighter>
  )
}
