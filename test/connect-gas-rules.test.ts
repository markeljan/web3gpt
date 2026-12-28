import { expect, mock, test } from "bun:test"
import type { CompileInput } from "@/lib/connect/schema"

mock.module("server-only", () => ({}))
const { compileInSandbox, testInSandbox } = await import("@/lib/connect/worker")

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
contract Child { uint256 public x = 7; }
contract Costs {
  uint256 public total = 1;
  mapping(uint256 => uint256) private slots;
  function overwrite() external { total = 2; }
  function grow() external { for (uint256 i; i < 6; ++i) slots[i] = 1; }
  function undo() external { slots[7] = 1; revert(); }
  function spawn() external { new Child(); }
  function pairing() external view { (bool ok,) = address(8).staticcall(new bytes(192)); require(ok); }
}`

// What each network charged for the same creation and calls on 2026-12-28, less
// the intrinsic gas of the transaction. docs/connect-operations.md says how to
// measure again. A difference means that a network or EthereumJS changed a price.
const charged: [CompileInput["chainId"], Record<string, number>][] = [
  [
    11_155_111,
    {
      create: 1_306_786,
      "total()": 2303,
      "overwrite()": 12_236,
      "grow()": 661_076,
      "undo()": 12_344,
      "spawn()": 491_230,
      "pairing()": 79_638,
    },
  ],
  [
    80_002,
    {
      create: 155_520,
      "total()": 5663,
      "overwrite()": 5136,
      "grow()": 138_596,
      "undo()": 23_184,
      "spawn()": 79_596,
      "pairing()": 119_138,
    },
  ],
]

test.each(charged)(
  "chain %i: a local run costs what the network charges",
  async (chainId, expected) => {
    const compiled = await compileInSandbox({ chainId, contractName: "Costs", source })
    if (compiled.kind !== "compiled") {
      throw new Error("Missing gas fixture")
    }
    const calls = Object.keys(expected).slice(1)
    const tested = await testInSandbox(
      chainId,
      compiled.build,
      calls.map((call) => ({ call, expect: call === "undo()" ? "revert" : "success" }))
    )
    if (tested.kind !== "tested") {
      throw new Error("Missing gas results")
    }
    expect(tested.results.every(({ passed }) => passed)).toBe(true)
    const measured = calls.map((call, index) => [call, Number(tested.results[index].gasUsed)])
    expect(Object.fromEntries([["create", Number(tested.creationGasUsed)], ...measured])).toEqual(expected)
  },
  20_000
)
