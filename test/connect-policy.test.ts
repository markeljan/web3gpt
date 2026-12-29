import { afterEach, expect, test } from "bun:test"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { authCode, fakeStore, login, loginStart, site } from "@/test/helpers/connect"

const { features } = await import("@/lib/connect/deployments")
const { connectOrigin, failure } = await import("@/lib/connect/storage")
const { rpcFetch, privateRequest, boundedRequest } = await import("@/lib/connect/outbound")
const { authenticate, connections } = await import("@/lib/connect/oauth")
const { compile } = await import("@/lib/connect/artifacts")

const changed = [
  "W3GPT_CONNECT_ORIGIN",
  "W3GPT_CONNECT_SECRET",
  "W3GPT_CONNECT_AGENT",
  "W3GPT_CONNECT_AGENT_SEPOLIA",
  "W3GPT_CONNECT_VERIFY",
  "ETHERSCAN_API_KEY",
  "DEPLOYER_PRIVATE_KEY",
  "PINATA_JWT",
  "VERCEL_ENV",
  "VERCEL_URL",
]
const previous = new Map(changed.map((name) => [name, process.env[name]]))
afterEach(() => {
  for (const [name, value] of previous) {
    if (value === undefined) {
      delete process.env[name]
    } else {
      process.env[name] = value
    }
  }
  fakeStore.clear()
})

test("previews cannot use production credentials or enable external actions", () => {
  const key = generatePrivateKey()
  process.env.DEPLOYER_PRIVATE_KEY = key.slice(2)
  process.env.W3GPT_CONNECT_AGENT = privateKeyToAccount(key).address
  process.env.W3GPT_CONNECT_VERIFY = "etherscan"
  process.env.ETHERSCAN_API_KEY = "mock-only"
  process.env.PINATA_JWT = "mock-only"
  process.env.VERCEL_ENV = "preview"
  process.env.VERCEL_URL = "preview.example"
  expect(connectOrigin()).toBeNull()
  process.env.W3GPT_CONNECT_ORIGIN = "https://preview.example"
  expect(connectOrigin()).toBe("https://preview.example")
  expect(features()).toEqual({
    codeCheckEnabled: false,
    deployLinkEnabled: false,
    deploymentEnabled: false,
    deploymentReadEnabled: false,
    verificationEnabled: false,
    verificationProvider: null,
  })
  process.env.W3GPT_CONNECT_VERIFY = "sourcify"
  expect(features().verificationEnabled).toBe(false)
  process.env.W3GPT_CONNECT_ORIGIN = "https://preview.example/path"
  expect(connectOrigin()).toBeNull()
  process.env.W3GPT_CONNECT_ORIGIN = site
  delete process.env.VERCEL_ENV
  process.env.W3GPT_CONNECT_SECRET = "too-short"
  expect(connectOrigin()).toBeNull()
})

test("each capability needs its own configuration, and deployments need production's named account", () => {
  const off = {
    codeCheckEnabled: true,
    deployLinkEnabled: false,
    deploymentEnabled: false,
    deploymentReadEnabled: true,
    verificationEnabled: false,
    verificationProvider: null,
  }
  for (const name of changed.slice(2)) {
    delete process.env[name]
  }
  expect(features()).toEqual(off)
  const key = generatePrivateKey()
  const { address } = privateKeyToAccount(key)
  process.env.VERCEL_ENV = "production"
  // The key alone is not enough: it also signs for the web chat.
  process.env.DEPLOYER_PRIVATE_KEY = key.slice(2)
  expect(features()).toEqual(off)
  process.env.W3GPT_CONNECT_AGENT = privateKeyToAccount(generatePrivateKey()).address
  expect(features()).toEqual(off)
  process.env.W3GPT_CONNECT_AGENT = address
  expect(features()).toEqual({ ...off, deployer: address, deploymentEnabled: true })
  delete process.env.VERCEL_ENV
  expect(features()).toEqual(off)
  process.env.VERCEL_ENV = "production"
  process.env.DEPLOYER_PRIVATE_KEY = "0".repeat(64)
  expect(features()).toEqual(off)
  process.env.ETHERSCAN_API_KEY = "mock-only"
  expect(features()).toEqual(off)
  process.env.W3GPT_CONNECT_VERIFY = "etherscan"
  expect(features()).toEqual({ ...off, verificationEnabled: true, verificationProvider: "etherscan" })
  delete process.env.ETHERSCAN_API_KEY
  expect(features()).toEqual(off)
  process.env.W3GPT_CONNECT_VERIFY = "sourcify"
  process.env.PINATA_JWT = "mock-only"
  expect(features()).toEqual({
    ...off,
    deployLinkEnabled: true,
    verificationEnabled: true,
    verificationProvider: "sourcify",
  })
})

test("provider requests refuse insecure URLs or unrecognized methods before transport", async () => {
  expect(() => privateRequest(new URL("http://rpc.invalid/key"), "rpc", "{}")).toThrow()
  expect(() => privateRequest(new URL("https://rpc.invalid/key#fragment"), "rpc", "{}")).toThrow()
  expect(() => boundedRequest(new URL("https://outside.invalid/server/v2/verify/80002"), "sourcify", "{}")).toThrow()
  expect(() => boundedRequest(new URL("https://sourcify.dev/other"), "sourcify")).toThrow()
  const issue = await rpcFetch("https://rpc.invalid/PRIVATE", { method: "GET" }).catch(failure)
  expect(issue).toMatchObject({ code: "UNAVAILABLE" })
  expect(JSON.stringify(issue)).not.toContain("PRIVATE")
})

test("non-renewable grants expire, Basic client credentials are exact, invalid consent cannot consume the decision", async () => {
  const { choose } = await loginStart("contracts.read")
  expect((await choose("other")).status).toBe(400)
  expect((await choose("deny")).status).toBe(303)
  const auth = await authCode(
    "contracts.read",
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "client_secret_basic"
  )
  const { client_id, client_secret } = auth.auth.client
  const headers = (suffix: string) => ({
    authorization: `Basic ${Buffer.from(`${client_id}:${client_secret}${suffix}`).toString("base64")}`,
  })
  expect((await auth.exchange({}, headers(":extra"))).status).toBe(401)
  const response = await auth.exchange({}, headers(""))
  expect(response.status).toBe(200)
  const result = await response.json()
  expect(result.refresh_token).toBeUndefined()
  expect(result.expires_in).toBeLessThanOrEqual(900)
  expect(await connections("123")).toHaveLength(1)
  fakeStore.advance(991_000)
  expect(await connections("123")).toEqual([])
})

test("UTF-8 byte limit and malformed Unicode fail before reaching solc", async () => {
  const grant = await authenticate((await login()).request)
  const args = { chainId: 80_002 as const, contractName: "Counter" }
  expect(await compile(grant, { ...args, source: "🎯".repeat(15_000) }).catch(failure)).toMatchObject({
    code: "TOO_LARGE",
  })
  expect(await compile(grant, { ...args, source: "contract Counter {} // \uD800" }).catch(failure)).toMatchObject({
    code: "INVALID_REQUEST",
  })
})
