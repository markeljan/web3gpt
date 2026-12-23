import type { Abi, AbiFunction, AbiParameter, Hex } from "viem"
import { encodeAbiParameters, toEventSelector, toEventSignature, toFunctionSelector, toFunctionSignature } from "viem"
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

function errorSelector(name: string, abi: Abi) {
  if (selector.test(name)) {
    return name.toLowerCase()
  }
  if (name === "Error(string)" || name === "Panic(uint256)") {
    return toFunctionSelector(name)
  }
  for (const item of abi) {
    if (
      item.type === "error" &&
      toFunctionSignature({ ...item, type: "function", outputs: [], stateMutability: "pure" }) === name
    ) {
      return toFunctionSelector(name)
    }
  }
  throw new Error("Unknown error signature")
}

function eventTopic(name: string, abi: Abi) {
  const event = abi.find((i) => i.type === "event" && !i.anonymous && toEventSignature(i) === name)
  if (!event) {
    throw new Error("Unknown event signature")
  }
  return toEventSelector(name)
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

export function prepareCase(test: TestCase, build: Pick<Build, "abi" | "methods">) {
  const outputs = Number(test.output !== undefined) + Number(test.returns !== undefined)
  if (
    outputs !== Number(test.expect === "return") ||
    (test.revertWith && test.expect !== "revert") ||
    (test.emits && test.expect === "revert")
  ) {
    throw new Error("Inconsistent assertion")
  }
  const { data, expected } = encodeCall(test, build)
  return {
    data,
    output: (expected ?? test.output)?.toLowerCase(),
    topic: test.emits && eventTopic(test.emits, build.abi ?? []),
    selector: test.revertWith && errorSelector(test.revertWith, build.abi ?? []),
  }
}

export function checkCase(
  test: TestCase,
  check: ReturnType<typeof prepareCase>,
  actual: {
    outcome: CaseResult["outcome"]
    data: Hex
    topics: string[]
    gas: bigint
  }
): CaseResult["reason"] {
  if (actual.outcome !== (test.expect === "revert" ? "revert" : "return")) {
    return "OUTCOME"
  }
  if (check.output !== undefined && actual.data !== check.output) {
    return "RETURN_VALUE"
  }
  if (check.selector && actual.data.slice(0, 10) !== check.selector) {
    return "REVERT_SELECTOR"
  }
  if (check.topic && !actual.topics.includes(check.topic)) {
    return "MISSING_EVENT"
  }
  if (test.maxGas !== undefined && actual.gas > BigInt(test.maxGas)) {
    return "GAS_BUDGET"
  }
}
