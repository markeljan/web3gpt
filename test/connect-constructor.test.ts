import { expect, test } from "bun:test"
import { login } from "@/test/helpers/connect"

const { compile, runTests } = await import("@/lib/connect/artifacts")
const { authenticate } = await import("@/lib/connect/oauth")
const { failure } = await import("@/lib/connect/storage")
const { compileInSandbox } = await import("@/lib/connect/worker")

const cases = [{ call: "ok()", expect: "return" as const, returns: ["true"] }]

test.each([
  ['revert("PRIVATE_REASON");', "CONSTRUCTOR_REVERTED", "CONSTRUCTOR_FAILED"],
  ["for (;;) {}", "CONSTRUCTOR_OUT_OF_GAS", "CONSTRUCTOR_FAILED"],
  ["assembly { return(0, 65537) }", "CONSTRUCTOR_CODE_TOO_LARGE", "CONSTRUCTOR_FAILED"],
  ["assembly { invalid() }", "CONSTRUCTOR_HALTED", "CONSTRUCTOR_FAILED"],
  ["assembly { return(0, 0) }", "CONSTRUCTOR_OTHER_CODE", "RUNTIME_MISMATCH"],
])(
  "constructor { %s } is a warning at compile and the reason why tests refuse it",
  async (body, problem, code) => {
    const grant = await authenticate((await login()).request)
    /* eslint-disable no-await-in-loop -- at most two workers may run at once. */
    for (const chainId of [80_002, 11_155_111] as const) {
      const artifact = await compile(grant, {
        chainId,
        contractName: "Broken",
        source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
contract Broken {
  constructor() { ${body} }
  function ok() external pure returns (bool) { return true; }
}`,
      })
      const diagnostic = { code: problem, kind: "Constructor", hint: expect.any(String) }
      expect(artifact.diagnostics[0]).toEqual({ ...diagnostic, severity: "warning" })
      const refused = await runTests(grant, { artifactId: artifact.artifactId, cases }).catch(failure)
      expect(refused).toMatchObject({ code, diagnostics: [{ ...diagnostic, severity: "error" }] })
      expect(JSON.stringify([artifact, refused])).not.toContain("PRIVATE_")
    }
    /* eslint-enable no-await-in-loop */
  },
  30_000
)

test("a library on its own is refused with advice that fits it", async () => {
  const compiled = await compileInSandbox({
    chainId: 80_002,
    contractName: "Twice",
    source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
library Twice {
  function twice(uint256 value) public pure returns (uint256) { return value * 2; }
}`,
  })
  expect(compiled).toMatchObject({
    kind: "compiled",
    build: { diagnostics: [{ code: "CONSTRUCTOR_OTHER_CODE", hint: expect.stringContaining("A library") }] },
  })
}, 20_000)

test("a constructor that depends on its arguments is judged with them", async () => {
  const grant = await authenticate((await login()).request)
  const build = (limit: string) =>
    compile(grant, {
      chainId: 11_155_111,
      contractName: "Limited",
      constructorArgs: [limit],
      source: `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
contract Limited {
  uint256 public immutable limit;
  constructor(uint256 value) { require(value > 0); limit = value; }
  function ok() external pure returns (bool) { return true; }
}`,
    })
  expect((await build("0")).diagnostics).toEqual([expect.objectContaining({ code: "CONSTRUCTOR_REVERTED" })])
  const { artifactId, diagnostics } = await build("7")
  expect(diagnostics).toEqual([])
  const tested = await runTests(grant, { artifactId, cases })
  expect(tested).toMatchObject({ passed: true, runner: "sepolia-glamsterdam-v3", testId: expect.any(String) })
  expect(Number(tested.creationGasUsed)).toBeGreaterThan(183_600)
}, 20_000)
