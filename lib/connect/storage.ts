import "server-only"
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto"
import type { Diagnostic } from "@/lib/connect/schema"
import { redis } from "@/lib/redis"

export const DAY = 86_400
export const grantLifetime = 7 * DAY

export const messages = {
  NOT_CONFIGURED: "This W3GPT connector is not enabled on this origin.",
  INVALID_REQUEST: "Check the required fields and use a supported testnet.",
  TOO_LARGE: "Request or source exceeds the size limit.",
  UNAUTHORIZED: "Connect to W3GPT again to continue.",
  FORBIDDEN: "This account or connection does not have permission.",
  NOT_FOUND: "No matching record for this account. It may have expired.",
  RATE_LIMITED: "Too many requests. Wait before trying again.",
  COMPILE_ERROR:
    "Check the file locations, hints and UTF-8 byte offsets. Supply every imported file and use solc 0.8.39.",
  INVALID_ARGUMENTS: "Check the number and types of the scalar constructor arguments.",
  INVALID_TEST:
    "Use an exact ABI signature and scalar arguments or raw calldata. Check the return, revert and event conditions.",
  CODE_CHECK_DISABLED: "Public testnet code checks are disabled on this host.",
  INVALID_READ:
    "Use the exact view or pure signature and matching scalar arguments. Returns must be addresses, integers or booleans.",
  READ_FAILED:
    "No reliable value was returned. Check the getter and whether the provider supports canonical block reads.",
  RECOMPILE_REQUIRED:
    "This build predates ABI inspection. Recompile the same sources to inspect the interface or storage.",
  RUNTIME_MISMATCH: "The constructor installed different code from the compiled runtime. No test record was issued.",
  CONSTRUCTOR_FAILED: "Creation failed in the local EVM. Check the constructor and gas budget.",
  UNSUPPORTED_ARTIFACT:
    "Provide one named, deployable contract within EVM size limits and without external libraries. Deployment requires a fixed runtime without immutable references.",
  SANDBOX_FAILED: "Compiler worker unavailable or resource limit reached. Try a smaller contract or fewer tests.",
  TEST_FAILED:
    "Run a fresh passing test suite against this exact artifact with the current runner before requesting deployment.",
  WRONG_CHAIN: "The requested network, artifact or RPC chain does not match.",
  INVALID_SIGNATURE:
    "The signed transaction does not match the approved account and every field. Nothing was broadcast.",
  DEPLOY_DISABLED: "Testnet deployment is disabled. No transaction was sent.",
  VERIFY_DISABLED: "Explorer verification is not configured.",
  COST_LIMIT: "This estimate exceeds the testnet gas limit, spending limit or available balance.",
  STALE_PLAN: "The approval window or transaction changed. Check status before requesting a new preview.",
  REQUEST_CONFLICT: "This request ID is already bound to another plan.",
  ALREADY_USED: "This approval was already used. Check the existing deployment status.",
  NOT_CONFIRMED: "No matching confirmed contract-creation receipt and runtime code yet.",
  AMBIGUOUS: "The outcome is uncertain. Check status using the same ID. Do not send again.",
  UNAVAILABLE: "A required service is unavailable. Check status before retrying.",
} as const
export type ErrorCode = keyof typeof messages

export class ConnectError extends Error {
  readonly code: ErrorCode
  readonly diagnostics?: Diagnostic[]
  constructor(code: ErrorCode, diagnostics?: Diagnostic[]) {
    super(messages[code])
    this.code = code
    this.diagnostics = diagnostics
  }
}
export function failure(error: unknown) {
  const { code, diagnostics } = error instanceof ConnectError ? error : new ConnectError("UNAVAILABLE")
  return { code, message: messages[code], ...(diagnostics ? { diagnostics } : {}) }
}

export const hash = (value: string) => createHash("sha256").update(value).digest("hex")
export const random = () => randomBytes(32).toString("base64url")
const secretPattern = /^[a-zA-Z0-9_-]{43,128}$/u

export function connectOrigin() {
  const url = process.env.W3GPT_CONNECT_ORIGIN
  const secret = process.env.W3GPT_CONNECT_SECRET
  if (!(url && URL.canParse(url) && secret && secretPattern.test(secret))) {
    return null
  }
  if (process.env.VERCEL_ENV === "preview" && url !== `https://${process.env.VERCEL_URL}`) {
    return null
  }
  const parsed = new URL(url)
  const local =
    !process.env.VERCEL && ["localhost", "127.0.0.1"].includes(parsed.hostname) && parsed.protocol === "http:"
  return url === parsed.origin && (local || parsed.protocol === "https:") ? url : null
}

export function origin() {
  const value = connectOrigin()
  if (!value) {
    throw new ConnectError("NOT_CONFIGURED")
  }
  return value
}
export const resource = () => `${origin()}/mcp`

// Never put a raw credential, source or account ID in a key or value. Including
// the origin in both key derivation and namespacing separates preview grants.
export const keyFor = (name: string) => `connect:v1:${hash(`${origin()}:${name}`)}`

function encryptionKey() {
  const site = origin()
  const key = process.env.W3GPT_CONNECT_SECRET
  if (!key) {
    throw new ConnectError("NOT_CONFIGURED")
  }
  return Buffer.from(hkdfSync("sha256", key, site, "w3gpt/connect/v1", 32))
}

function seal(key: string, value: unknown) {
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv)
  cipher.setAAD(Buffer.from(key))
  const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()])
  return `v1.${Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url")}`
}

export async function read<T>(name: string): Promise<T | null> {
  const key = keyFor(name)
  const stored = await redis.get<string>(key)
  if (!stored) {
    return null
  }
  if (!stored.startsWith("v1.")) {
    throw new ConnectError("UNAVAILABLE")
  }
  const bytes = Buffer.from(stored.slice(3), "base64url")
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), bytes.subarray(0, 12))
  decipher.setAAD(Buffer.from(key))
  decipher.setAuthTag(bytes.subarray(12, 28))
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"))
}

// Append once. No check-then-set races, and a timeout never frees a claim.
export async function put(name: string, value: unknown, ttl: number) {
  const key = keyFor(name)
  return (await redis.set(key, seal(key, value), { nx: true, ex: ttl })) === "OK"
}
export async function remove(name: string) {
  await redis.del(keyFor(name))
}

export async function limit(bucket: string, subject: string, max: number, seconds = 600) {
  const key = keyFor(`limit:${bucket}:${subject}:${Math.floor(Date.now() / (1000 * seconds))}`)
  const count = await redis.incr(key)
  if (count === 1) {
    await redis.expire(key, seconds + 60)
  }
  if (!(count > 0 && count <= max)) {
    throw new ConnectError("RATE_LIMITED")
  }
}
