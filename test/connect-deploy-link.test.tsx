import { afterAll, beforeEach, expect, mock, spyOn, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { encodeAbiParameters } from "viem"
import type { DeployLink } from "@/lib/data/deploy-link"
import { fakeStore, identity, login, site } from "@/test/helpers/connect"

// A person who wants to use their own wallet gets a link. Its page reads the contract
// back from IPFS. These tests follow one contract the whole way, with IPFS as a map.

const cid = `bafybei${"a".repeat(52)}`
const gateway = "https://ipfs.example"
process.env.NEXT_PUBLIC_IPFS_GATEWAY = gateway
process.env.PINATA_JWT = "mock-only"
process.env.VERCEL_ENV = "production"

type Upload = { sources: Record<string, { content: string }>; extra: Record<string, string> }
const ipfs = { uploads: [] as Upload[], cid: cid as string | null }
mock.module("@/lib/data/ipfs", () => ({
  ipfsUploadDir: (sources: Upload["sources"], ...rest: [unknown, unknown, unknown, Upload["extra"]]) => {
    ipfs.uploads.push({ extra: rest[3], sources })
    return Promise.resolve(ipfs.cid)
  },
}))
let answer: () => Response | Promise<Response> = () => new Response(null, { status: 404 })
const requests: string[] = []
const fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
  Object.assign(
    (input: RequestInfo | URL) => {
      requests.push(String(input))
      return Promise.resolve(answer())
    },
    { preconnect: globalThis.fetch.preconnect }
  )
)
const wallet: { address?: string; chainId?: number } = {}
mock.module("wagmi", () => ({
  useAccount: () => wallet,
  useSwitchChain: () => ({ switchChainAsync: () => Promise.resolve() }),
}))
mock.module("@/lib/hooks/use-wallet-deploy", () => ({ useWalletDeploy: () => ({ deploy: () => Promise.resolve() }) }))
mock.module("@/components/connect-button", () => ({ ConnectButton: () => "Connect Wallet" }))

const { authenticate } = await import("@/lib/connect/oauth")
const { compile, findBuild } = await import("@/lib/connect/artifacts")
const { createDeployLink } = await import("@/lib/connect/deploy-link")
const { failure } = await import("@/lib/connect/storage")
const { loadDeployLink } = await import("@/lib/data/deploy-link")
const { parseConstructorArgs } = await import("@/lib/constructor-args")
const { compileContractSource } = await import("@/lib/solidity/compile")
const { DeployFromWallet } = await import("@/components/deploy-link/deploy-from-wallet")
const { POST: prepare } = await import("@/app/api/wallet-deploy/prepare/route")

beforeEach(() => {
  fakeStore.clear()
  identity.user = "123"
  ipfs.uploads = []
  ipfs.cid = cid
  requests.length = 0
  process.env.VERCEL_ENV = "production"
})
afterAll(() => fetchSpy.mockRestore())

const selectedNetwork = /<option value="\d+" selected="">/u
const header = "// SPDX-License-Identifier: MIT\npragma solidity ^0.8.30;\n"
const project = {
  chainId: 11_155_111 as const,
  contractName: "Vault",
  source: `${header}import {Named} from "./lib/Named.sol";
contract Vault is Named {
  address public immutable owner;
  uint256 public cap;
  bytes32 public digest;
  constructor(address owner_, uint256 cap_, int8 shift, bool open, bytes32 salt, bytes memory data, string memory name_)
    Named(name_)
  {
    owner = owner_;
    cap = cap_;
    digest = keccak256(abi.encode(shift, open, salt, data));
  }
}`,
  dependencies: [
    {
      path: "lib/Named.sol",
      source: `${header}import "../Text.sol"; contract Named is Text { constructor(string memory n) Text(n) {} }`,
    },
    {
      path: "Text.sol",
      source: `${header}contract Text { string public name; constructor(string memory n) { name = n; } }`,
    },
  ],
  constructorArgs: [
    "0x2222222222222222222222222222222222222222",
    String(2n ** 256n - 1n),
    "-3",
    "true",
    `0x${"ab".repeat(32)}`,
    "0x1234",
    ' 2048 <script>alert("x")</script> ',
  ],
}

async function ready(scope?: string) {
  const grant = await authenticate((await login(scope)).request)
  const { artifactId } = await compile(grant, project)
  const create = (): Promise<Record<string, unknown>> => createDeployLink(grant, { artifactId }).catch(failure)
  return { artifactId, create, grant }
}
const published = () => ipfs.uploads[0].extra["deployment.json"]
const load = async (body: BodyInit | null, status = 200) => {
  answer = () => new Response(body, { status })
  return await loadDeployLink(cid)
}

test("the page gets back exactly what was built in the chat: values, files and bytecode", async () => {
  const { artifactId, create, grant } = await ready()
  const result = await create()
  expect(result).toMatchObject({
    url: `${site}/deploy/${cid}`,
    ipfsUrl: `${gateway}/ipfs/${cid}`,
    contractName: "Vault",
    network: { chainId: project.chainId },
  })
  expect(result.message).toContain("public on IPFS")
  expect(Object.keys(ipfs.uploads[0].sources).toSorted()).toEqual(["Text.sol", "Vault.sol", "lib/Named.sol"])

  const loaded = await load(published())
  if (loaded.state !== "found") {
    throw new Error("The link did not load")
  }
  const { link } = loaded
  expect(requests).toEqual([`${gateway}/ipfs/${cid}/deployment.json`])
  expect(link.parameters.map(({ value }) => value)).toEqual(project.constructorArgs)
  expect(link.parameters.map(({ name, type }) => `${type} ${name}`)).toEqual([
    "address owner_",
    "uint256 cap_",
    "int8 shift",
    "bool open",
    "bytes32 salt",
    "bytes data",
    "string name_",
  ])

  const { build } = await findBuild(grant, artifactId)
  const inputs = build.abi?.find((item) => item.type === "constructor")?.inputs ?? []
  const args = parseConstructorArgs(
    inputs,
    link.parameters.map(({ value }) => value)
  )
  expect(encodeAbiParameters(inputs, args)).toBe(build.constructorData)
  const { [`${link.contractName}.sol`]: sourceCode, ...sources } = link.sources
  const request = { chainId: link.chainId, contractName: link.contractName, sourceCode, sources }
  expect((await compileContractSource({ ...request, exact: true })).bytecode).toBe(build.creation)
  // The ordinary compile of the chat renames imports, and that changes the metadata hash.
  expect((await compileContractSource(request)).bytecode).not.toBe(build.creation)
  const prepared = await prepare(
    new Request(`${site}/api/wallet-deploy/prepare`, {
      body: JSON.stringify({ ...request, exact: true }),
      headers: { "content-type": "application/json" },
      method: "POST",
    })
  )
  expect(await prepared.json()).toMatchObject({ agentHub: null, bytecode: build.creation })
  // Nothing else was fetched on the way.
  expect(requests).toHaveLength(1)
}, 30_000)

test("the page shows every value and file as text, on the network of the build", async () => {
  const { create } = await ready()
  await create()
  const loaded = await load(published())
  if (loaded.state !== "found") {
    throw new Error("The link did not load")
  }
  const render = (changes: Partial<DeployLink> = {}) =>
    renderToStaticMarkup(<DeployFromWallet link={{ ...loaded.link, ...changes }} />)
  const page = render()
  expect(page).toContain("Deploy Vault")
  expect(page.match(/<input /gu)).toHaveLength(project.constructorArgs.length)
  expect(page).toContain(`value="${project.constructorArgs[1]}"`)
  expect(page).not.toContain("<script>")
  expect(page).toContain('<option value="11155111" selected="">')
  expect(page).toContain("lib/Named.sol")
  expect(page).toContain("Connect Wallet")
  expect(page).not.toContain("is a mainnet")
  expect(render({ parameters: [] })).toContain("takes no constructor parameters")
  // A network W3GPT no longer deploys to falls back to one it does.
  expect(render({ chainId: 44_787 })).toMatch(selectedNetwork)
  expect(render({ chainId: 1088 })).toContain("spends real METIS")

  Object.assign(wallet, { address: "0x1", chainId: 80_002 })
  expect(render()).toContain("Switch wallet to Sepolia")
  wallet.chainId = 11_155_111
  expect(render()).toContain("Deploy on Sepolia")
}, 30_000)

test("one build is uploaded once, and only its owner with the permission to publish can do it", async () => {
  const { artifactId, create } = await ready()
  const first = await create()
  expect(await create()).toEqual(first)
  expect(ipfs.uploads).toHaveLength(1)

  const limited = await ready("contracts.read contracts.build contracts.deploy")
  expect(await limited.create()).toMatchObject({ code: "FORBIDDEN" })
  identity.user = "456"
  const other = await authenticate((await login()).request)
  expect(await createDeployLink(other, { artifactId }).catch(failure)).toMatchObject({ code: "NOT_FOUND" })
  expect(ipfs.uploads).toHaveLength(1)
}, 30_000)

test("a failed upload can be tried again, and a preview never uploads", async () => {
  const { create } = await ready()
  ipfs.cid = null
  expect(await create()).toMatchObject({ code: "UNAVAILABLE" })
  ipfs.cid = cid
  expect(await create()).toMatchObject({ url: `${site}/deploy/${cid}` })
  process.env.VERCEL_ENV = "preview"
  expect(await create()).toMatchObject({ code: "LINK_DISABLED" })
  expect(ipfs.uploads).toHaveLength(2)
}, 30_000)

test("only a well-formed deployment of W3GPT opens, and a slow gateway is not a wrong link", async () => {
  const { create } = await ready()
  await create()
  const good = JSON.parse(published()) as DeployLink
  const change = (changes: Record<string, unknown>) => JSON.stringify({ ...good, ...changes })
  expect((await load(JSON.stringify(good))).state).toBe("found")
  const wrong = [
    "{",
    "[]",
    change({ version: 2 }),
    change({ contractName: "../Vault" }),
    change({ contractName: "Other" }),
    change({ sources: {} }),
    change({ parameters: [{ name: "list", type: "uint256[]", value: "1" }] }),
    change({ parameters: [{ name: "cap", type: "uint256", value: 1 }] }),
    change({ extra: true }),
    change({ sources: { "Vault.sol": "x".repeat(256 * 1024) } }),
  ]
  for (const body of wrong) {
    // eslint-disable-next-line no-await-in-loop -- one answer of the gateway at a time.
    expect(await load(body)).toEqual({ state: "missing" })
  }
  expect(await load(new Uint8Array([0xff, 0xfe]))).toEqual({ state: "missing" })
  expect(await load(null, 400)).toEqual({ state: "missing" })
  expect(await load(null, 404)).toEqual({ state: "missing" })
  expect(await load(null, 403)).toEqual({ state: "missing" })
  expect(await load(null, 502)).toEqual({ state: "unavailable" })
  answer = () => Promise.reject(new DOMException("timed out", "TimeoutError"))
  expect(await loadDeployLink(cid)).toEqual({ state: "unavailable" })

  requests.length = 0
  for (const path of ["", "abc", `${cid}/../x`, `${cid}?`, cid.toUpperCase(), "Qm".padEnd(46, "a")]) {
    // eslint-disable-next-line no-await-in-loop -- each one must be refused before any request.
    expect(await loadDeployLink(path)).toEqual({ state: "missing" })
  }
  expect(requests).toEqual([])
}, 30_000)
