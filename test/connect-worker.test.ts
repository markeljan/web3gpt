import { expect, mock, test } from "bun:test"
import { toHex } from "viem"
import { compileInput, testInput } from "@/lib/connect/schema"

mock.module("server-only", () => ({}))
const { compileInSandbox, testInSandbox } = await import("@/lib/connect/worker")

const base = {
  chainId: 80_002,
  contractName: "Counter",
  constructorArgs: ["41"],
  source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
contract Counter {
 uint public count;
 constructor(uint initial){count=initial;}
 function inc() external {count++;}
 function fail() external pure {revert("PRIVATE_ERROR");}
 function spin() external pure {for(;;){}}
 function broken() external pure {assembly{invalid()}}
 function chain() external view returns(uint){return block.chainid;}
}`,
} as const

test("pinned builds are reproducible, stateful EVM runs are isolated, revert excludes out-of-gas", async () => {
  const input = compileInput.parse(base)
  const a = await compileInSandbox(input)
  expect(a.kind).toBe("compiled")
  if (a.kind !== "compiled") {
    throw new Error("Compilation unavailable")
  }
  const b = await compileInSandbox(input)
  expect(b).toEqual(a)
  expect(a.build.compilerVersion).toBe("v0.8.39+commit.ce47f2c8")
  expect(JSON.parse(a.build.input).settings.evmVersion).toBe("cancun")
  const first = await testInSandbox(input.chainId, a.build, [
    { call: "chain()", expect: "return", output: toHex(80_002, { size: 32 }) },
    { call: "inc()", expect: "success" },
    { call: "count()", expect: "return", output: toHex(42, { size: 32 }) },
    { call: "fail()", expect: "revert" },
    { call: "spin()", expect: "revert" },
  ])
  expect(first.kind).toBe("tested")
  if (first.kind === "tested") {
    expect(first.results.map((r) => r.passed)).toEqual([true, true, true, true, false])
  }
  expect(JSON.stringify(first)).not.toContain("PRIVATE_ERROR")
  const halted = await testInSandbox(input.chainId, a.build, [
    { call: "spin()", expect: "exception" },
    { call: "spin()", expect: "exception", exception: "OUT_OF_GAS" },
    { call: "broken()", expect: "exception", exception: "INVALID_OPCODE" },
    { call: "spin()", expect: "exception", exception: "INVALID_OPCODE" },
    { call: "spin()", expect: "success" },
    { call: "fail()", expect: "exception" },
    { call: "inc()", expect: "exception" },
  ])
  if (halted.kind !== "tested") {
    throw new Error("Missing exception results")
  }
  expect(halted.results.map(({ passed }) => passed)).toEqual([true, true, true, false, false, false, false])
  expect(halted.results.map(({ exception }) => exception)).toEqual([
    "OUT_OF_GAS",
    "OUT_OF_GAS",
    "INVALID_OPCODE",
    "OUT_OF_GAS",
    "OUT_OF_GAS",
    undefined,
    undefined,
  ])
  expect(halted.results[4]).toMatchObject({ outcome: "exception", reason: "OUTCOME", gasUsed: "3000000" })
  const second = await testInSandbox(input.chainId, a.build, [
    { call: "count()", expect: "return", output: toHex(41, { size: 32 }) },
  ])
  expect(second).toMatchObject({ kind: "tested", results: [{ index: 0, passed: true }] })
  const invalid = await testInSandbox(input.chainId, a.build, [{ call: "missing()", expect: "success" }])
  expect(invalid).toEqual({ kind: "error", code: "INVALID_TEST" })
}, 30_000)

test("imports and incompatible pragmas stay offline and diagnostics never quote source", async () => {
  const source = 'pragma solidity 0.8.1; import "https://private.invalid/NEVER_SEND_THIS"; contract Counter {}'
  const result = await compileInSandbox(compileInput.parse({ ...base, source }))
  expect(result).toMatchObject({ kind: "error", code: "COMPILE_ERROR" })
  expect(JSON.stringify(result)).not.toContain("NEVER_SEND_THIS")
  const remote = await compileInSandbox(compileInput.parse({ ...base, source: source.replace("0.8.1", "^0.8.1") }))
  expect(remote).toMatchObject({ kind: "error", code: "COMPILE_ERROR" })
  expect(JSON.stringify(remote)).not.toContain("NEVER_SEND_THIS")
}, 20_000)

test("rejects unknown fields, oversized programs, mainnets and unbounded suites", () => {
  expect(compileInput.safeParse({ ...base, source: " ".repeat(49_153) }).success).toBe(false)
  expect(compileInput.safeParse({ ...base, chainId: 137 }).success).toBe(false)
  expect(compileInput.safeParse({ ...base, chainId: 1088 }).success).toBe(false)
  expect(compileInput.safeParse({ ...base, command: "sh" }).success).toBe(false)
  expect(
    testInput.safeParse({
      artifactId: toHex(0, { size: 32 }),
      cases: new Array(13).fill({ call: "0x", expect: "success" }),
    }).success
  ).toBe(false)
})

test("a constructor cannot silently substitute the runtime used for a passing test record", async () => {
  const input = compileInput.parse({
    chainId: 80_002,
    contractName: "Counter",
    source: `pragma solidity ^0.8.30;
      contract Counter {
        constructor() { assembly { mstore(0, 0) return(0, 1) } }
        function inc() external pure { revert(); }
      }`,
  })
  const result = await compileInSandbox(input)
  if (result.kind !== "compiled") {
    throw new Error("Missing test artifact")
  }
  expect(result.build.hasImmutables).toBe(false)
  const run = await testInSandbox(input.chainId, result.build, [{ call: "inc()", expect: "success" }])
  expect(run).toMatchObject({ kind: "error", code: "RUNTIME_MISMATCH" })
}, 20_000)
