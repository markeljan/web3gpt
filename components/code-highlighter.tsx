"use client"

import type { CSSProperties } from "react"
import type { SyntaxHighlighterProps } from "react-syntax-highlighter"
import bash from "react-syntax-highlighter/dist/esm/languages/prism/bash"
import c from "react-syntax-highlighter/dist/esm/languages/prism/c"
import cpp from "react-syntax-highlighter/dist/esm/languages/prism/cpp"
import csharp from "react-syntax-highlighter/dist/esm/languages/prism/csharp"
import css from "react-syntax-highlighter/dist/esm/languages/prism/css"
import dart from "react-syntax-highlighter/dist/esm/languages/prism/dart"
import diff from "react-syntax-highlighter/dist/esm/languages/prism/diff"
import docker from "react-syntax-highlighter/dist/esm/languages/prism/docker"
import go from "react-syntax-highlighter/dist/esm/languages/prism/go"
import graphql from "react-syntax-highlighter/dist/esm/languages/prism/graphql"
import haskell from "react-syntax-highlighter/dist/esm/languages/prism/haskell"
import ini from "react-syntax-highlighter/dist/esm/languages/prism/ini"
import java from "react-syntax-highlighter/dist/esm/languages/prism/java"
import javascript from "react-syntax-highlighter/dist/esm/languages/prism/javascript"
import json from "react-syntax-highlighter/dist/esm/languages/prism/json"
import kotlin from "react-syntax-highlighter/dist/esm/languages/prism/kotlin"
import lua from "react-syntax-highlighter/dist/esm/languages/prism/lua"
import makefile from "react-syntax-highlighter/dist/esm/languages/prism/makefile"
import markdown from "react-syntax-highlighter/dist/esm/languages/prism/markdown"
import markup from "react-syntax-highlighter/dist/esm/languages/prism/markup"
import objectivec from "react-syntax-highlighter/dist/esm/languages/prism/objectivec"
import perl from "react-syntax-highlighter/dist/esm/languages/prism/perl"
import php from "react-syntax-highlighter/dist/esm/languages/prism/php"
import python from "react-syntax-highlighter/dist/esm/languages/prism/python"
import ruby from "react-syntax-highlighter/dist/esm/languages/prism/ruby"
import rust from "react-syntax-highlighter/dist/esm/languages/prism/rust"
import scala from "react-syntax-highlighter/dist/esm/languages/prism/scala"
import solidity from "react-syntax-highlighter/dist/esm/languages/prism/solidity"
import sql from "react-syntax-highlighter/dist/esm/languages/prism/sql"
import swift from "react-syntax-highlighter/dist/esm/languages/prism/swift"
import toml from "react-syntax-highlighter/dist/esm/languages/prism/toml"
import typescript from "react-syntax-highlighter/dist/esm/languages/prism/typescript"
import yaml from "react-syntax-highlighter/dist/esm/languages/prism/yaml"
import SyntaxHighlighter from "react-syntax-highlighter/dist/esm/prism-light"
import { coldarkCold, coldarkDark } from "react-syntax-highlighter/dist/esm/styles/prism"

type HighlightOptions = Pick<SyntaxHighlighterProps, "language"> & {
  boxStyle: CSSProperties
  codeStyle: CSSProperties
}

// Prism knows about 300 languages, five times the size of these. Code in any other one shows without colours.
const LANGUAGES = {
  bash,
  c,
  cpp,
  csharp,
  css,
  dart,
  diff,
  docker,
  go,
  graphql,
  haskell,
  ini,
  java,
  javascript,
  json,
  kotlin,
  lua,
  makefile,
  markdown,
  markup,
  objectivec,
  perl,
  php,
  python,
  ruby,
  rust,
  scala,
  solidity,
  sql,
  swift,
  toml,
  typescript,
  yaml,
}

for (const [name, language] of Object.entries(LANGUAGES)) {
  SyntaxHighlighter.registerLanguage(name, language)
}

// Both themes in one, because the server doesn't know which one a visitor has. The browser picks the colour.
const theme = Object.fromEntries(
  Object.entries(coldarkCold).map(([selector, light]) => {
    const dark = coldarkDark[selector]
    return [
      selector,
      light.color && dark?.color ? { ...light, color: `light-dark(${light.color}, ${dark.color})` } : light,
    ]
  })
)

/** Code goes through `HighlightedCode`, which loads this file only where there is code. */
export const highlightCode = (code: string, { boxStyle, codeStyle, language }: HighlightOptions) => (
  <SyntaxHighlighter
    codeTagProps={{ style: codeStyle }}
    customStyle={boxStyle}
    language={language || undefined}
    PreTag="div"
    style={theme}
  >
    {code}
  </SyntaxHighlighter>
)
