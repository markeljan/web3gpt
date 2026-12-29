"use client"

import type { ReactNode } from "react"
import { highlightCode } from "@/components/code-highlighter"
import { HighlighterContext } from "@/components/highlighted-code"

/** For pages that have code in them from the start. The colours are then part of the page that the server sends. */
export const HighlighterProvider = ({ children }: { children: ReactNode }) => (
  <HighlighterContext value={highlightCode}>{children}</HighlighterContext>
)
