import { expect, test } from "bun:test"
import type { AbiParameter } from "viem"
import { decodeAbiParameters, encodeAbiParameters } from "viem"
import { parseConstructorArgs } from "@/lib/constructor-args"

const MAX_UINT = 2n ** 256n - 1n
const ADDRESS = "0x2222222222222222222222222222222222222222"
const one = (type: string, text: string, quoted = false) =>
  parseConstructorArgs([{ name: "value", type }], [text], { quoted })[0]

test.each([
  ["uint256", "1000000000000000000000001", 1_000_000_000_000_000_000_000_001n],
  ["uint256", String(MAX_UINT), MAX_UINT],
  ["uint256", " 42 ", 42n],
  ["uint256", "0x2a", 42n],
  ["uint256", "5e18", 5n * 10n ** 18n],
  ["int8", "-3", -3n],
  ["bool", "TRUE", true],
  ["bool", "false", false],
  ["address", ` ${ADDRESS} `, ADDRESS],
  ["bytes32", `0x${"ab".repeat(32)}`, `0x${"ab".repeat(32)}`],
  ["bytes", "0x", "0x"],
  ["string", "2048", "2048"],
  ["string", " My Token ", " My Token "],
  ["string", 'Say "hi"', 'Say "hi"'],
  ["string", "", ""],
])("reads %s from %p", (type, text, expected) => {
  expect(one(type, text)).toBe(expected as string)
})

test.each([
  ["uint256", "", "whole number"],
  ["uint256", "1.5", "whole number"],
  ["uint256", "ten", "whole number"],
  ["uint256", "1e999", "whole number"],
  ["bool", "1", "true or false"],
  ["bool", "", "true or false"],
  ["address", "", "not a valid address"],
  ["address", "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD".replace("5aA", "5AA"), "not a valid address"],
  ["bytes32", "0xabc", "bytes as hex"],
  ["bytes", "hello", "bytes as hex"],
  ["uint256[]", "1", "enter a list"],
  ["address[]", "{}", "enter a list"],
  // Each of these used to deploy with the quotes in the names, or with a list of the wrong length.
  ["string[]", '["Alice", Bob Smith]', "enter a list"],
  ["string[]", '["a, b", c d]', "enter a list"],
  ["string[]", '["Alice, Bob]', "enter a list"],
  ["string[]", "['Alice','Bob']", "enter a list"],
  ["string[]", "['Alice Smith', 'Bob']", "enter a list"],
  ["string[]", "[First name, Second name,]", "enter a list"],
  ["string[]", "[[First name, Second name]]", "enter a list"],
])("refuses %s from %p and names the field", (type, text, reason) => {
  expect(() => one(type, text)).toThrow("value")
  expect(() => one(type, text)).toThrow(reason)
})

test("quotes around a text are dropped only where people type JSON", () => {
  expect(one("string", '"My Token"', true)).toBe("My Token")
  expect(one("address", `"${ADDRESS}"`, true)).toBe(ADDRESS)
  expect(one("uint256", '"42"', true)).toBe(42n)
  // An own-wallet link carries the exact text, and quotes can be part of a name.
  expect(one("string", '"My Token"')).toBe('"My Token"')
  expect(one("string", '"unfinished \\"', true)).toBe('"unfinished \\"')
})

test("lists and structs keep every digit, with or without quotes", () => {
  expect(one("uint256[]", `[1, ${MAX_UINT}]`)).toEqual([1n, MAX_UINT])
  expect(one("address[]", `[${ADDRESS}, "${ADDRESS}"]`)).toEqual([ADDRESS, ADDRESS])
  expect(one("string[2]", "[First name, Second name]")).toEqual(["First name", "Second name"])
  expect(one("string[]", '["Alice", Bob]')).toEqual(["Alice", "Bob"])
  expect(one("string[]", `["it's \\"in\\", quotes", O'Neill]`)).toEqual(['it\'s "in", quotes', "O'Neill"])
  expect(one("uint8[2][]", "[[1, 2], [3, 4]]")).toEqual([
    [1n, 2n],
    [3n, 4n],
  ])
  expect(one("bool[]", "[]")).toEqual([])
  const components = [
    { name: "owner", type: "address" },
    { name: "cap", type: "uint256" },
  ]
  const struct = { components, name: "config", type: "tuple" }
  const expected = [ADDRESS, MAX_UINT]
  expect(parseConstructorArgs([struct], [`[${ADDRESS}, ${MAX_UINT}]`])).toEqual([expected])
  expect(parseConstructorArgs([struct], [`{"owner": "${ADDRESS}", "cap": ${MAX_UINT}}`])).toEqual([expected])
  expect(() => parseConstructorArgs([struct], [`{"owner": "${ADDRESS}"}`])).toThrow("config: enter owner, cap")
  // A struct with named fields is encoded by viem from an object or from a list.
  const encoded = encodeAbiParameters([struct] as AbiParameter[], [expected])
  expect(decodeAbiParameters([struct] as AbiParameter[], encoded)).toEqual([{ cap: MAX_UINT, owner: ADDRESS }])
})

test("a parameter without a name is called by its position, and the number of values must fit", () => {
  expect(() => parseConstructorArgs([{ type: "bool" }, { type: "uint8" }], ["true", "x"])).toThrow(
    "Parameter 2: enter a whole number"
  )
  expect(() => parseConstructorArgs([{ type: "bool" }], [])).toThrow("1 expected, 0 given")
  expect(parseConstructorArgs([], [])).toEqual([])
})
