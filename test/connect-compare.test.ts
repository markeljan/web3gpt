import { expect, test } from "bun:test"
import { login } from "@/test/helpers/connect"

const { authenticate } = await import("@/lib/connect/oauth")
const { compile } = await import("@/lib/connect/artifacts")
const { compareArtifacts } = await import("@/lib/connect/compare")
const { failure } = await import("@/lib/connect/storage")

const source = `// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;
// PRIVATE_BASELINE
contract Book {
  struct Record { uint128 first; uint128 second; }
  mapping(address=>Record) private archive;
  uint32 public price;
  event Value(uint indexed num);
  function value() public view returns (uint32) {return price;}
}`

test("artifact comparison flags ABI, nested and packed layout changes independently", async () => {
  const principal = await authenticate((await login()).request)
  const compileBook = async (text: string, chainId: 80_002 | 11_155_111 = 80_002) =>
    (await compile(principal, { contractName: "Book", source: text, chainId })).artifactId
  const before = await compileBook(source)
  const compare = (after: string, offset = 0, limit = 20) =>
    compareArtifacts(principal, { before, after, offset, limit })
  const same = await compare(before)
  expect(same).toMatchObject({
    total: 0,
    entries: [],
    nextOffset: null,
    runtimeChanged: false,
    sizes: { runtimeDelta: 0, initCodeDelta: 0 },
  })
  const nested = await compileBook(source.replace("uint128 first; uint128 second;", "uint128 second; uint128 first;"))
  const change = await compare(nested)
  expect(change.changes).toMatchObject({ storage: 0, layoutChanged: true, abi: 0, source: 1 })
  const other = source
    .replace("uint32 public price;", "uint16 private unit; uint32 public price;")
    .replace("uint indexed", "uint")
    .replace("returns (uint32)", "returns (uint64)")
  const revised = await compileBook(other)
  const first = await compare(revised, 0, 1)
  expect(first.nextOffset).toBe(1)
  expect(first.changes).toMatchObject({ layoutChanged: true, storage: 2, abi: 2, removedOrModifiedAbi: 2 })
  const next = await compare(revised, 1)
  expect(next.nextOffset).toBeNull()
  const changes = [...first.entries, ...next.entries]
  expect(changes).toHaveLength(first.total)
  expect(changes).toContainEqual(expect.objectContaining({ kind: "storage", key: "1:2", change: "added" }))
  expect(changes).toContainEqual(
    expect.objectContaining({
      key: "function value()",
      change: "changed",
      after: expect.objectContaining({ outputs: ["uint64"] }),
    })
  )
  expect(changes).toContainEqual(
    expect.objectContaining({
      key: "event Value(uint256)",
      change: "changed",
      after: expect.objectContaining({ indexed: [false] }),
    })
  )
  expect(JSON.stringify(changes)).not.toContain("PRIVATE_BASELINE")
  const shifted = await compileBook(source.replace("struct Record", "uint constant BASE = 1; struct Record"))
  expect((await compare(shifted)).changes.layoutChanged).toBe(false)
  const otherChain = await compileBook(source, 11_155_111)
  expect(await compare(otherChain).catch(failure)).toMatchObject({ code: "WRONG_CHAIN" })
  expect(
    await compareArtifacts({ ...principal, owner: "other" }, { before, after: revised }).catch(failure)
  ).toMatchObject({ code: "NOT_FOUND" })
  expect(await compare(revised, 4000).catch(failure)).toMatchObject({ code: "INVALID_REQUEST" })
}, 60_000)
