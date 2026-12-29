import type { AbiParameter } from "viem"
import { isAddress } from "viem"

// Turns what a person typed for each constructor parameter into the value viem encodes.
// The parameter's type decides how the text is read. Reading it as JSON alone changed
// values without a word: 1000000000000000000000001 became a rounded number, and a token
// named 2048 was refused because it is not a text in JSON.

type Component = AbiParameter & { components?: readonly AbiParameter[] }
type Options = {
  /** Read "My Token" with its quotes as My Token. For fields where people type JSON. */
  quoted?: boolean
}

const LIST_TYPE = /^(?<item>.+)\[(?<size>\d*)\]$/u
const INTEGER_TYPE = /^u?int\d*$/u
const BYTES_TYPE = /^bytes\d*$/u
const INTEGER = /^(?:-?\d+|0x[\da-f]+)$/iu
const POWER = /^(?<digits>\d+)e(?<zeros>\d{1,2})$/iu
const HEX = /^0x(?:[\da-f]{2})*$/iu
const JSON_TOKEN = /"(?:[^"\\]|\\.)*"|[^\s[\]{},:"]+/gu
const PLAIN_LIST = /^\[(?<items>[^"[\]{}]+)\]$/u

const readInteger = (text: string) => {
  const power = POWER.exec(text)?.groups
  if (power) {
    return BigInt(power.digits) * 10n ** BigInt(power.zeros)
  }
  return INTEGER.test(text) ? BigInt(text) : undefined
}

const isSingleQuoted = (text: string) => text.startsWith("'") || text.endsWith("'")

// Quoting every bare word first keeps all digits of a number, and lets people leave out
// the quotes around addresses and names. What stays unclear is refused, because a stray
// quote or an empty item would end up in the contract for good.
const readJson = (text: string): unknown => {
  if (text.match(JSON_TOKEN)?.some(isSingleQuoted)) {
    return
  }
  try {
    return JSON.parse(text.replace(JSON_TOKEN, (token) => (token.startsWith('"') ? token : JSON.stringify(token))))
  } catch {
    // Not JSON even then, for example [First name, Second name].
    const items = PLAIN_LIST.exec(text)
      ?.groups?.items.split(",")
      .map((item) => item.trim())
    return items?.every(Boolean) ? items : undefined
  }
}

const unquote = (text: string) => {
  if (!(text.startsWith('"') && text.endsWith('"'))) {
    return text
  }
  try {
    return String(JSON.parse(text))
  } catch {
    return text
  }
}

const readList = (value: unknown, itemOf: (item: unknown, index: number) => unknown, label: string) => {
  const list = typeof value === "string" ? readJson(value.trim()) : value
  if (!Array.isArray(list)) {
    throw new TypeError(`${label}: enter a list, for example [1, 2, 3] or ["First name", "Second name"]`)
  }
  return list.map(itemOf)
}

const readTuple = (value: unknown, components: readonly AbiParameter[], label: string) => {
  const fields = typeof value === "string" ? readJson(value.trim()) : value
  if (Array.isArray(fields) && fields.length === components.length) {
    return components.map((component, index) => readValue(component, fields[index], label))
  }
  const named =
    fields && typeof fields === "object" && !Array.isArray(fields) ? (fields as Record<string, unknown>) : {}
  return components.map((component) => {
    if (!(component.name && Object.hasOwn(named, component.name))) {
      throw new Error(`${label}: enter ${components.map(({ name, type }) => name || type).join(", ")}`)
    }
    return readValue(component, named[component.name], `${label}.${component.name}`)
  })
}

const readScalar = (type: string, text: string, label: string) => {
  const trimmed = text.trim()
  if (INTEGER_TYPE.test(type)) {
    const integer = readInteger(trimmed)
    if (integer === undefined) {
      throw new Error(`${label}: enter a whole number`)
    }
    return integer
  }
  if (type === "bool") {
    const answer = trimmed.toLowerCase()
    if (answer !== "true" && answer !== "false") {
      throw new Error(`${label}: enter true or false`)
    }
    return answer === "true"
  }
  if (type === "address" && !isAddress(trimmed)) {
    throw new Error(`${label}: this is not a valid address`)
  }
  if (BYTES_TYPE.test(type) && !HEX.test(trimmed)) {
    throw new Error(`${label}: enter bytes as hex, for example 0x1234`)
  }
  return trimmed
}

const readValue = (parameter: Component, value: unknown, label: string): unknown => {
  const { type, components = [] } = parameter
  const list = LIST_TYPE.exec(type)?.groups
  if (list) {
    return readList(
      value,
      (item, index) => readValue({ ...parameter, type: list.item }, item, `${label}[${index}]`),
      label
    )
  }
  if (type === "tuple") {
    return readTuple(value, components, label)
  }
  const text = String(value)
  return type === "string" ? text : readScalar(type, text, label)
}

/** The arguments for `inputs`, in order. Throws an error that names the field to correct. */
export const parseConstructorArgs = (
  inputs: readonly AbiParameter[],
  values: readonly string[],
  { quoted = false }: Options = {}
): unknown[] => {
  if (inputs.length !== values.length) {
    throw new Error(`Constructor parameters: ${inputs.length} expected, ${values.length} given`)
  }
  return inputs.map((input, index) => {
    const value = values[index]
    const isList = LIST_TYPE.test(input.type) || input.type === "tuple"
    return readValue(input, quoted && !isList ? unquote(value) : value, input.name || `Parameter ${index + 1}`)
  })
}
