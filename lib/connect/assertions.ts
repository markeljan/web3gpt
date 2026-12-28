import type { Abi, AbiEvent, AbiFunction, AbiParameter, Hex } from "viem"
import {
  encodeAbiParameters,
  keccak256,
  stringToHex,
  toEventSelector,
  toEventSignature,
  toFunctionSelector,
  toFunctionSignature,
} from "viem"
import type { Build, CaseResult, TestCase } from "@/lib/connect/schema"

const selector = /^0x[\da-fA-F]{8}$/u
const isBytes = /^0x(?:[\da-fA-F]{2})*$/u
const numberPattern = /^-?(?:0|[1-9]\d*)$/u
const integerType = /^u?int\d+$/u
const bytesType = /^bytes(?:\d+)?$/u
function argument(type: string, value: string) {
  if (integerType.test(type) && numberPattern.test(value) && value.length <= 79) {
    return BigInt(value)
  }
  if (type === "bool" && (value === "true" || value === "false")) {
    return value === "true"
  }
  if (type === "string" || ((type === "address" || bytesType.test(type)) && isBytes.test(value))) {
    return value
  }
  throw new Error("Unsupported constructor argument")
}

export function encodeArguments(inputs: readonly AbiParameter[], args: string[]): Hex {
  if (inputs.length !== args.length || args.some((v) => !v.isWellFormed())) {
    throw new Error("Constructor argument count mismatch")
  }
  return encodeAbiParameters(
    inputs,
    inputs.map(({ type }, index) => argument(type, args[index]))
  )
}

function errorArguments(name: string, abi: Abi): readonly AbiParameter[] {
  if (name === "Error(string)") {
    return [{ type: "string" }]
  }
  if (name === "Panic(uint256)") {
    return [{ type: "uint256" }]
  }
  for (const item of abi) {
    if (
      item.type === "error" &&
      toFunctionSignature({ ...item, type: "function", outputs: [], stateMutability: "pure" }) === name
    ) {
      return item.inputs
    }
  }
  throw new Error("Unknown error signature")
}

function expectedRevert(name: string, abi: Abi, args?: string[]) {
  if (selector.test(name)) {
    if (args) {
      throw new Error("A selector alone has no argument types")
    }
    return { selector: name.toLowerCase() }
  }
  const inputs = errorArguments(name, abi)
  return { selector: toFunctionSelector(name), argumentsHex: args && encodeArguments(inputs, args).toLowerCase() }
}

// Dynamic indexed scalars use the hash of their contents, without the
// offsets, lengths or padding present in a normal ABI tuple.
function indexedValue(field: AbiParameter, value: string): Hex {
  if (!value.isWellFormed()) {
    throw new Error("Invalid Unicode")
  }
  if (field.type === "string") {
    return keccak256(stringToHex(value))
  }
  if (field.type === "bytes") {
    if (!isBytes.test(value)) {
      throw new Error("Invalid indexed bytes")
    }
    return keccak256(value as Hex)
  }
  return encodeArguments([field], [value])
}

type EventLog = { topics: Hex[]; data: Hex }
type EventExpectation = { topic: Hex; payload?: { topics: Hex[]; data: string } }

function expectedEvent(name: string, abi: Abi, args?: string[]): EventExpectation {
  const event = abi.find(
    (item): item is AbiEvent => item.type === "event" && !item.anonymous && toEventSignature(item) === name
  )
  if (!event) {
    throw new Error("Unknown event signature")
  }
  const topic = toEventSelector(name)
  if (!args) {
    return { topic }
  }
  if (event.inputs.length !== args.length) {
    throw new Error("Wrong event argument count")
  }
  const topics = [topic]
  const fields: AbiParameter[] = []
  const values: string[] = []
  for (const [index, input] of event.inputs.entries()) {
    if (input.indexed) {
      topics.push(indexedValue(input, args[index]).toLowerCase() as Hex)
    } else {
      fields.push(input)
      values.push(args[index])
    }
  }
  return { topic, payload: { topics, data: encodeArguments(fields, values).toLowerCase() } }
}

function eventFailure(event: EventExpectation, logs: EventLog[]): CaseResult["reason"] {
  const matching = logs.filter((log) => log.topics[0] === event.topic)
  if (!matching.length) {
    return "MISSING_EVENT"
  }
  const { payload } = event
  if (
    payload &&
    !matching.some(
      (log) =>
        log.data === payload.data &&
        log.topics.length === payload.topics.length &&
        log.topics.every((topic, i) => topic === payload.topics[i])
    )
  ) {
    return "EVENT_ARGUMENTS"
  }
}

function encodeCall(test: TestCase, build: Pick<Build, "abi" | "methods">) {
  if (isBytes.test(test.call)) {
    if (test.args || test.returns) {
      throw new Error("Raw calldata needs raw assertions")
    }
    return { data: test.call as Hex }
  }
  if (!Object.hasOwn(build.methods, test.call)) {
    throw new Error("Unknown signature")
  }
  const signature = `0x${build.methods[test.call]}` as Hex
  const fn = build.abi?.find(
    (item): item is AbiFunction => item.type === "function" && toFunctionSignature(item) === test.call
  )
  if (!fn) {
    // Preserve zero-argument calls on builds created before ABI retention.
    if (!test.call.endsWith("()") || test.args || test.returns) {
      throw new Error("ABI required")
    }
    return { data: signature }
  }
  const args = encodeArguments(fn.inputs, test.args ?? [])
  return {
    data: `${signature}${args.slice(2)}` as Hex,
    expected: test.returns && encodeArguments(fn.outputs, test.returns),
  }
}

const outcomes = { success: "return", return: "return", revert: "revert", exception: "exception" } as const

// A call that only has to succeed says nothing about what the contract does, and
// neither does its gas or an empty return.
export function checksResult({ expect, emits, output = "0x", returns = [] }: TestCase) {
  return outcomes[expect] !== "return" || Boolean(emits) || output !== "0x" || returns.length > 0
}

export function prepareCase(test: TestCase, build: Pick<Build, "abi" | "methods">) {
  const outputs = Number(test.output !== undefined) + Number(test.returns !== undefined)
  if (
    outputs !== Number(test.expect === "return") ||
    (test.revertWith && test.expect !== "revert") ||
    (test.exception && test.expect !== "exception") ||
    (test.emits && outcomes[test.expect] !== "return") ||
    (test.eventArgs && !test.emits) ||
    (test.revertArgs && !test.revertWith)
  ) {
    throw new Error("Inconsistent assertion")
  }
  const { data, expected } = encodeCall(test, build)
  return {
    data,
    output: (expected ?? test.output)?.toLowerCase(),
    event: test.emits ? expectedEvent(test.emits, build.abi ?? [], test.eventArgs) : undefined,
    revert: test.revertWith ? expectedRevert(test.revertWith, build.abi ?? [], test.revertArgs) : undefined,
  }
}

export function checkCase(
  test: TestCase,
  check: ReturnType<typeof prepareCase>,
  actual: Pick<CaseResult, "outcome" | "exception"> & {
    data: Hex
    logs: EventLog[]
    gas: bigint
  }
): CaseResult["reason"] {
  if (actual.outcome !== outcomes[test.expect] || (test.exception && actual.exception !== test.exception)) {
    return "OUTCOME"
  }
  if (check.output !== undefined && actual.data !== check.output) {
    return "RETURN_VALUE"
  }
  if (check.revert && actual.data.slice(0, 10) !== check.revert.selector) {
    return "REVERT_SELECTOR"
  }
  if (check.revert?.argumentsHex && actual.data.slice(10) !== check.revert.argumentsHex.slice(2)) {
    return "REVERT_ARGUMENTS"
  }
  if (check.event) {
    const reason = eventFailure(check.event, actual.logs)
    if (reason) {
      return reason
    }
  }
  if (test.maxGas !== undefined && actual.gas > BigInt(test.maxGas)) {
    return "GAS_BUDGET"
  }
}
