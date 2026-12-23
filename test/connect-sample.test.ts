import { expect, test } from "bun:test"
import { site } from "@/test/helpers/connect"

const { GET } = await import("@/app/connect/demo/route")

test("public sample uses the real sandbox, rejects input, caches success and issues no deployable record", async () => {
  const url = `${site}/connect/demo`
  const reject = await GET(new Request(`${url}?source=PRIVATE`))
  expect(reject.status).toBe(400)
  expect(await reject.text()).not.toContain("PRIVATE")
  const foreign = await GET(new Request(url, { headers: { origin: "https://other.invalid" } }))
  expect(foreign.status).toBe(403)
  const result = await GET(new Request(url))
  expect(result.status).toBe(200)
  const sample = await result.json()
  expect(sample).toMatchObject({ mode: "fixed_example", cached: false, broadcast: false, chainId: 80_002 })
  expect(sample.checks.map((v: { passed: boolean }) => v.passed)).toEqual([true, true, true])
  expect(sample.sourceUnits).toBe(2)
  // Pinned compiler and fixture. The constructor and previous writes must not
  // pre-warm count or make its original storage price appear dirty.
  expect(sample.checks.map((c: { gasUsed: string }) => c.gasUsed)).toEqual(["6408", "2259", "207"])
  expect(sample.sizes.runtimeBytes).toBeGreaterThan(0)
  expect(sample.checks[0]).toMatchObject({
    call: "add(uint256)",
    emits: "Changed(uint256)",
    args: ["1"],
    eventArgs: ["42"],
  })
  expect(sample.checks[1].returns).toEqual(["42"])
  expect(sample.checks.at(-1)).toMatchObject({ outcome: "revert", revertWith: "NotAllowed()", revertArgs: [] })
  expect(sample).not.toHaveProperty("testId")
  expect(sample).not.toHaveProperty("approvalUrl")
  expect(JSON.stringify(sample)).not.toContain("pragma solidity")
  const cached = await (await GET(new Request(url))).json()
  expect(cached).toEqual({ ...sample, cached: true })
}, 30_000)
