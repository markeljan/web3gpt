import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { highlightCode } from "@/components/code-highlighter"
import { HighlightedCode } from "@/components/highlighted-code"
import { HighlighterProvider } from "@/components/highlighter-provider"

const CODE = `pragma solidity ^0.8.0;\n\ncontract Greeter {\n\tstring public text = "<b>Hi & bye</b>";\n}\n`
const BOX = { borderTop: "1px solid red", overflowX: "auto", padding: "1.5rem 1rem", width: "100%" } as const

const block = <HighlightedCode code={CODE} fontSize="0.9rem" language="solidity" style={BOX} />

const stylesOf = (html: string, tag: string) => {
  const style = html.match(new RegExp(`<${tag}[^>]* style="(?<rules>[^"]*)"`, "u"))?.groups?.rules ?? ""
  return Object.fromEntries(
    style
      .replaceAll("&quot;", '"')
      .split(";")
      .map((rule) => rule.split(":"))
  )
}

const textOf = (html: string) =>
  html
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")

// The colours arrive after the code on every page without a HighlighterProvider. Nothing may move then.
test("code sits in the same place with and without its colours", () => {
  const plain = renderToStaticMarkup(block)
  const coloured = renderToStaticMarkup(<HighlighterProvider>{block}</HighlighterProvider>)
  expect(plain).not.toContain("<span")
  expect(coloured).toContain("<span")
  expect(textOf(plain)).toBe(CODE)
  expect(textOf(coloured)).toBe(CODE)

  expect(stylesOf(coloured, "code")).toEqual(stylesOf(plain, "code"))
  const plainBox = stylesOf(plain, "div")
  const colouredBox = stylesOf(coloured, "div")
  expect(colouredBox).toMatchObject(plainBox)
  // What the theme alone sets: none of it may move the text.
  const added = Object.keys(colouredBox).filter(
    (name) => !(name in plainBox || /^(?:normal|none)$/u.test(colouredBox[name]))
  )
  expect(added.toSorted()).toEqual(["-moz-tab-size", "-o-tab-size", "color", "font-family", "overflow"])
})

test("colours follow the theme without a new render", () => {
  expect(
    renderToStaticMarkup(highlightCode("contract A {}", { boxStyle: {}, codeStyle: {}, language: "solidity" }))
  ).toContain('<span class="token" style="color:light-dark(#a04900, #e9ae7e)">contract</span>')
})

test("the languages of a contract project have colours, and any other language stays readable", () => {
  const samples = {
    html: "<b>x</b>",
    javascript: "const x = 1",
    json: '{ "x": 1 }',
    python: "def x(): return 1",
    rust: "fn x() { 1 }",
    shell: 'echo "x"',
    solidity: "uint256 x = 1;",
    toml: "x = 1",
    typescript: "const x: number = 1",
    yaml: "x: 1",
  }
  for (const [language, code] of Object.entries(samples)) {
    const html = renderToStaticMarkup(highlightCode(code, { boxStyle: {}, codeStyle: {}, language }))
    expect({ hasColours: html.includes('<span class="token'), language, text: textOf(html) }).toEqual({
      hasColours: true,
      language,
      text: code,
    })
  }
  const unknown = renderToStaticMarkup(highlightCode("(x <1>)", { boxStyle: {}, codeStyle: {}, language: "clarity" }))
  expect(textOf(unknown)).toBe("(x <1>)")
})
