"use client"

import type { CSSProperties } from "react"
import { createContext, memo, useContext, useSyncExternalStore } from "react"

type HighlightCode = typeof import("@/components/code-highlighter").highlightCode

/** Set by `HighlighterProvider` on pages that come with the highlighter. */
export const HighlighterContext = createContext<HighlightCode | undefined>(undefined)

let downloaded: { highlightCode: HighlightCode } | undefined
let download: Promise<void> | undefined
const codeBlocks = new Set<() => void>()

/** Starts the download early, so that the colours are there before the first line of code. */
export const preloadHighlighter = async () => {
  download ??= import("@/components/code-highlighter").then(
    (module) => {
      downloaded = module
      for (const update of codeBlocks) {
        update()
      }
    },
    () => {
      // The code stays readable without its colours. The next code block tries again.
      download = undefined
    }
  )
  await download
}

const subscribe = (update: () => void) => {
  codeBlocks.add(update)
  void preloadHighlighter()
  return () => codeBlocks.delete(update)
}

const noSubscription = () => () => undefined

type HighlightedCodeProps = {
  code: string
  fontSize: string
  language?: string
  /** Where the box sits: padding, borders, scrolling. */
  style: CSSProperties
}

/**
 * Source code with colours. The highlighter is a fifth of the scripts of the home page, so it is only
 * downloaded once there is code to show. Until then the code shows without colours, in the same place.
 */
export const HighlightedCode = memo(({ code, fontSize, language, style }: HighlightedCodeProps) => {
  const included = useContext(HighlighterContext)
  const highlighter = useSyncExternalStore(
    included ? noSubscription : subscribe,
    () => downloaded,
    () => undefined
  )
  const highlightCode = included ?? highlighter?.highlightCode

  const boxStyle: CSSProperties = {
    background: "transparent",
    lineHeight: 1.5,
    margin: 0,
    tabSize: 4,
    textAlign: "left",
    whiteSpace: "pre",
    ...style,
  }
  const codeStyle: CSSProperties = { fontFamily: "var(--font-mono)", fontSize, whiteSpace: "pre" }

  if (highlightCode) {
    return highlightCode(code, { boxStyle, codeStyle, language })
  }
  return (
    <div style={boxStyle}>
      <code style={codeStyle}>{code}</code>
    </div>
  )
})
