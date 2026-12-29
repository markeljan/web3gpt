import "server-only"
import { createHash, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import { invalid, json, privateHeaders, readJson, readText } from "@/lib/connect/http"
import { ownerExists } from "@/lib/connect/reviewer"
import type { Scope } from "@/lib/connect/schema"
import { scopes } from "@/lib/connect/schema"
import {
  ConnectError,
  DAY,
  grantLifetime,
  hash,
  keyFor,
  limit,
  origin,
  put,
  random,
  read,
  remove,
  resource,
} from "@/lib/connect/storage"
import { redis } from "@/lib/redis"

const accessLifetime = 900
const consentLifetime = 600
const codeLifetime = 90
const registrationLifetime = 365 * DAY
const methods = ["none", "client_secret_basic", "client_secret_post"] as const
const scopeList = [...scopes, "offline_access"]
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/u
const tokenPattern = /^[A-Za-z0-9_-]{43}$/u
// Loopback addresses of apps on the person's own computer. VS Code uses the root path.
const localCallback =
  /^http:\/\/(?:(?:127\.0\.0\.1|localhost)(?::[1-9]\d{0,4})?\/callback(?:\/[A-Za-z0-9_-]{1,128})?|127\.0\.0\.1(?::[1-9]\d{0,4})?\/)$/u
// Every other address that may receive an authorization code. VS Code and Cursor
// register all of theirs at once, so refusing one address refuses the whole client.
const callbacks = new Map([
  ["https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT"],
  ["https://claude.ai/api/mcp/auth_callback", "Claude"],
  ["https://vscode.dev/redirect", "VS Code"],
  ["https://insiders.vscode.dev/redirect", "VS Code"],
  ["https://www.cursor.com/agents/mcp/oauth/callback", "Cursor"],
  ["cursor://anysphere.cursor-mcp/oauth/callback", "Cursor"],
])
const bearer = /^Bearer (?<value>[\w-]{43})$/iu
const basic = /^Basic (?<value>[\w+/]+=*)$/iu
const scopeSpaces = / +/u

type Client = { redirects: string[]; method: (typeof methods)[number]; secretHash?: string }
type Authorization = {
  clientId: string
  redirect: string
  challenge: string
  state: string
  scope: Scope[]
  offline: boolean
  browserHash: string
}
// Raise this when a permission starts to allow more than its text said before. People
// then agree again before it is used. Version 2: deploying and publishing no longer
// stop for an approval on this site.
const TERMS = 2
const unchangedScopes: ReadonlySet<Scope> = new Set(["contracts.read", "contracts.build"])

type StoredGrant = {
  id: string
  clientId: string
  label: string
  owner: string
  scope: Scope[]
  expiresAt: number
  resource: string
  offline: boolean
  terms?: number
}
/** `scope` is what the grant allows today, and `granted` everything the person once chose. */
export type Grant = StoredGrant & { granted: Scope[] }
type Code = { grantId: string; clientId: string; redirect: string; challenge: string }

type Problem =
  | "invalid_client"
  | "invalid_grant"
  | "invalid_scope"
  | "invalid_target"
  | "invalid_redirect_uri"
  | "unsupported_grant_type"
  | "invalid_client_metadata"
export class OAuthError extends Error {
  readonly problem: Problem
  constructor(problem: Problem) {
    super(problem)
    this.problem = problem
  }
}

export const resourceMetadata = () => ({
  resource: resource(),
  resource_name: "W3GPT",
  authorization_servers: [origin()],
  bearer_methods_supported: ["header"],
  scopes_supported: scopes,
  resource_documentation: `${origin()}/connect`,
})
export const serverMetadata = () => ({
  issuer: origin(),
  authorization_response_iss_parameter_supported: true,
  authorization_endpoint: `${origin()}/oauth/authorize`,
  token_endpoint: `${origin()}/oauth/token`,
  registration_endpoint: `${origin()}/oauth/register`,
  revocation_endpoint: `${origin()}/oauth/revoke`,
  token_endpoint_auth_methods_supported: methods,
  revocation_endpoint_auth_methods_supported: methods,
  grant_types_supported: ["authorization_code", "refresh_token"],
  response_types_supported: ["code"],
  code_challenge_methods_supported: ["S256"],
  scopes_supported: scopeList,
})

function callbackLabel(redirect: string) {
  if (callbacks.has(redirect)) {
    return callbacks.get(redirect)
  }
  if (URL.canParse(redirect) && localCallback.test(redirect)) {
    return "Local app"
  }
}

function validCallback(client: Client, redirect: string) {
  if (!callbackLabel(redirect)) {
    return false
  }
  return client.redirects.some((uri) => {
    if (uri === redirect) {
      return true
    }
    // RFC 8252 native clients choose an ephemeral port for each login.
    if (!(localCallback.test(uri) && localCallback.test(redirect))) {
      return false
    }
    const a = new URL(uri)
    const b = new URL(redirect)
    return a.hostname === b.hostname && a.pathname === b.pathname
  })
}
const registration = z.object({
  redirect_uris: z.array(z.string().max(256)).min(1).max(4),
  token_endpoint_auth_method: z.enum(methods).default("client_secret_basic"),
  grant_types: z.array(z.enum(["authorization_code", "refresh_token"])).optional(),
  response_types: z.array(z.literal("code")).optional(),
})
export async function register(request: Request) {
  const result = registration.safeParse(await readJson(request))
  if (!result.success) {
    throw new OAuthError("invalid_client_metadata")
  }
  const { redirect_uris: redirects, token_endpoint_auth_method: method } = result.data
  if (!redirects.every(callbackLabel)) {
    throw new OAuthError("invalid_redirect_uri")
  }
  const clientId = random()
  const secret = method === "none" ? undefined : random()
  await limit("dcr", "global", 3000, DAY)
  const stored = await put(
    `client:${clientId}`,
    { redirects, method, secretHash: secret && hash(secret) } satisfies Client,
    registrationLifetime
  )
  if (!stored) {
    throw new ConnectError("UNAVAILABLE")
  }
  const now = Math.floor(Date.now() / 1000)
  return json(
    {
      client_id: clientId,
      client_id_issued_at: now,
      redirect_uris: redirects,
      token_endpoint_auth_method: method,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      ...(secret ? { client_secret: secret, client_secret_expires_at: now + registrationLifetime } : {}),
    },
    201
  )
}

export async function form(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/x-www-form-urlencoded") {
    return invalid()
  }
  const params = new URLSearchParams(await readText(request, 8192))
  if (new Set(params.keys()).size !== params.size) {
    return invalid()
  }
  return params
}

// There is only one resource here, so a request that names none means this one (RFC 8707).
// OpenAI's plugin portal sends neither a resource nor a scope.
function checkResource(params: URLSearchParams) {
  if ((params.get("resource") || resource()) !== resource()) {
    throw new OAuthError("invalid_target")
  }
}

function parseScopes(raw: string | null) {
  const requested = raw?.trim() ? raw.trim().split(scopeSpaces) : scopeList
  if (!requested.every((item) => scopeList.includes(item))) {
    throw new OAuthError("invalid_scope")
  }
  const scope = scopes.filter((s) => requested.includes(s))
  if (scope.length === 0) {
    throw new OAuthError("invalid_scope")
  }
  return { scope, offline: requested.includes("offline_access") }
}

export const consentCookie = () => (origin().startsWith("https:") ? "__Host-w3gpt-consent" : "w3gpt-consent")
const redirectTo = (location: string, headers: Record<string, string> = {}) =>
  new Response(null, { status: 303, headers: { ...privateHeaders, Location: location, ...headers } })
function cookieHeader(value: string, lifetime: number) {
  const secure = origin().startsWith("https:") ? "; Secure" : ""
  return `${consentCookie()}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${lifetime}${secure}`
}

export async function authorize(request: Request) {
  const params = new URL(request.url).searchParams
  if (request.url.length <= 8192 && params.getAll("resource").length > 1) {
    return json(
      {
        error: "invalid_request",
        error_description:
          "Send one resource parameter. Codex adds it automatically. Remove any oauth_resource override for W3GPT and restart sign-in.",
      },
      400
    )
  }
  if (
    request.url.length > 8192 ||
    new Set(params.keys()).size !== params.size ||
    params.get("response_type") !== "code" ||
    params.get("code_challenge_method") !== "S256"
  ) {
    return invalid()
  }
  checkResource(params)
  const clientId = params.get("client_id") ?? ""
  const client = await read<Client>(`client:${clientId}`)
  if (!client) {
    throw new OAuthError("invalid_client")
  }
  const redirect = params.get("redirect_uri") ?? ""
  if (!validCallback(client, redirect)) {
    throw new OAuthError("invalid_redirect_uri")
  }
  const state = params.get("state") ?? ""
  const challenge = params.get("code_challenge") ?? ""
  // The portal's state is long. It makes ChatGPT pass the answer on to the portal.
  if (!tokenPattern.test(challenge) || state.length > 4096 || !state) {
    return invalid()
  }
  const browser = random()
  const id = random()
  await put(
    `consent:${id}`,
    {
      clientId,
      redirect,
      challenge,
      state,
      ...parseScopes(params.get("scope")),
      browserHash: hash(browser),
    } satisfies Authorization,
    consentLifetime
  )
  // Keep OAuth state, redirect details and PKCE out of app URLs and analytics.
  return redirectTo(`${origin()}/connect?consent=${id}`, { "Set-Cookie": cookieHeader(browser, consentLifetime) })
}

async function pending(id: string, browser?: string) {
  if (!(tokenPattern.test(id) && browser)) {
    throw new ConnectError("FORBIDDEN")
  }
  const auth = await read<Authorization>(`consent:${id}`)
  if (!auth || auth.browserHash !== hash(browser)) {
    throw new ConnectError("FORBIDDEN")
  }
  return auth
}

export async function consentView(id: string, browser?: string) {
  const { redirect, scope, offline } = await pending(id, browser)
  return { redirect, scope, offline, label: callbackLabel(redirect) }
}

export async function decideConsent(owner: string, params: URLSearchParams, browser?: string) {
  const id = params.get("consent") ?? ""
  const auth = await pending(id, browser)
  const { redirect, clientId, challenge, offline, state } = auth
  const target = new URL(redirect)
  target.searchParams.set("state", state)
  target.searchParams.set("iss", origin())
  const scope = auth.scope.filter((s) => params.get(s) === "yes")
  if (!["allow", "deny"].includes(params.get("decision") ?? "")) {
    return invalid()
  }
  const approved = params.get("decision") === "allow"
  if (approved && !scope.length) {
    throw new OAuthError("invalid_scope")
  }
  if (!(await put(`decision:${id}`, true, consentLifetime))) {
    throw new ConnectError("ALREADY_USED")
  }
  if (approved) {
    await limit("connections", owner, 12, DAY)
    const grantId = random()
    const code = random()
    const lifetime = offline ? grantLifetime : accessLifetime + codeLifetime
    const grant: StoredGrant = {
      id: grantId,
      terms: TERMS,
      owner,
      scope,
      clientId,
      offline,
      expiresAt: Date.now() + lifetime * 1000,
      label: callbackLabel(redirect) ?? "Local app",
      resource: resource(),
    }
    const index = keyFor(`connections:${owner}`)
    await redis.zadd(index, { member: grantId, score: grant.expiresAt })
    await redis.expire(index, grantLifetime)
    await put(`grant:${grantId}`, grant, lifetime)
    await put(`code:${code}`, { clientId, grantId, challenge, redirect } satisfies Code, codeLifetime)
    target.searchParams.set("code", code)
  } else {
    target.searchParams.set("error", "access_denied")
  }
  await remove(`consent:${id}`)
  return redirectTo(target.toString(), { "Set-Cookie": cookieHeader("", 0) })
}

async function authenticateClient(request: Request, params: URLSearchParams) {
  const header = request.headers.get("authorization")
  const credentials = header?.match(basic)?.[1]
  if (header && (!credentials || params.has("client_secret"))) {
    throw new OAuthError("invalid_client")
  }
  const [id, secret, extra] = credentials
    ? Buffer.from(credentials, "base64").toString().split(":")
    : [params.get("client_id"), params.get("client_secret")]
  if (
    extra !== undefined ||
    !id ||
    !tokenPattern.test(id) ||
    (params.has("client_id") && params.get("client_id") !== id)
  ) {
    throw new OAuthError("invalid_client")
  }
  const client = await read<Client>(`client:${id}`)
  if (!client) {
    throw new OAuthError("invalid_client")
  }
  const method = credentials ? "client_secret_basic" : "client_secret_post"
  if (client.method === "none") {
    if (header || secret) {
      throw new OAuthError("invalid_client")
    }
  } else if (
    method !== client.method ||
    !secret ||
    !client.secretHash ||
    !timingSafeEqual(Buffer.from(hash(secret)), Buffer.from(client.secretHash))
  ) {
    throw new OAuthError("invalid_client")
  }
  return id
}

export async function activeGrant(id: string): Promise<Grant | null> {
  const grant = await read<StoredGrant>(`grant:${id}`)
  if (!grant || grant.expiresAt <= Date.now() || grant.resource !== resource() || !ownerExists(grant.owner)) {
    return null
  }
  const { scope: granted } = grant
  const scope = grant.terms === TERMS ? granted : granted.filter((s) => unchangedScopes.has(s))
  return { ...grant, scope, granted }
}

async function exchangeCode(clientId: string, params: URLSearchParams) {
  const code = params.get("code") ?? ""
  const verifier = params.get("code_verifier") ?? ""
  const record = await read<Code>(`code:${code}`)
  if (
    !record ||
    record.clientId !== clientId ||
    record.redirect !== params.get("redirect_uri") ||
    !verifierPattern.test(verifier)
  ) {
    throw new OAuthError("invalid_grant")
  }
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  if (!timingSafeEqual(Buffer.from(record.challenge), Buffer.from(challenge))) {
    throw new OAuthError("invalid_grant")
  }
  if (!(await put(`used-code:${code}`, true, codeLifetime))) {
    await remove(`grant:${record.grantId}`)
    throw new OAuthError("invalid_grant")
  }
  return activeGrant(record.grantId)
}

async function rotate(clientId: string, params: URLSearchParams) {
  const token = params.get("refresh_token") ?? ""
  const grantId = await read<string>(`refresh:${token}`)
  const grant = grantId && (await activeGrant(grantId))
  if (!grant || grant.clientId !== clientId || !grant.offline) {
    throw new OAuthError("invalid_grant")
  }
  if (params.has("scope")) {
    // A client repeats the scopes of its first sign-in, or the ones of the last answer.
    const requested = parseScopes(params.get("scope")).scope.join(" ")
    if (requested !== grant.granted.join(" ") && requested !== grant.scope.join(" ")) {
      throw new OAuthError("invalid_scope")
    }
  }
  if (!(await put(`used-refresh:${token}`, true, grantLifetime))) {
    await remove(`grant:${grantId}`)
    throw new OAuthError("invalid_grant")
  }
  return grant
}

export async function tokenResponse(request: Request) {
  const params = await form(request)
  checkResource(params)
  const clientId = await authenticateClient(request, params)
  const kind = params.get("grant_type")
  if (kind !== "authorization_code" && kind !== "refresh_token") {
    throw new OAuthError("unsupported_grant_type")
  }
  const grant = kind === "authorization_code" ? await exchangeCode(clientId, params) : await rotate(clientId, params)
  if (!grant) {
    throw new OAuthError("invalid_grant")
  }
  const ttl = Math.floor((grant.expiresAt - Date.now()) / 1000)
  if (ttl < 1) {
    throw new OAuthError("invalid_grant")
  }
  const access = random()
  const refresh = grant.offline ? random() : null
  const expires = Math.min(ttl, accessLifetime)
  await put(`access:${access}`, grant.id, expires)
  if (refresh) {
    await put(`refresh:${refresh}`, grant.id, ttl)
  }
  return json({
    token_type: "Bearer",
    access_token: access,
    expires_in: expires,
    scope: [...grant.scope, ...(refresh ? ["offline_access"] : [])].join(" "),
    ...(refresh ? { refresh_token: refresh } : {}),
  })
}

export async function authenticate(request: Request) {
  const token = request.headers.get("authorization")?.match(bearer)?.[1]
  if (!token) {
    throw new ConnectError("UNAUTHORIZED")
  }
  const id = await read<string>(`access:${token}`)
  const grant = id && (await activeGrant(id))
  if (!grant) {
    throw new ConnectError("UNAUTHORIZED")
  }
  return grant
}

export async function revokeToken(request: Request) {
  const params = await form(request)
  const clientId = await authenticateClient(request, params)
  const token = params.get("token")
  if (!token) {
    return invalid()
  }
  const id = (await read<string>(`refresh:${token}`)) ?? (await read<string>(`access:${token}`))
  const grant = id && (await activeGrant(id))
  if (grant && grant.clientId === clientId) {
    await remove(`grant:${grant.id}`)
  }
  return new Response(null, { status: 200, headers: privateHeaders })
}

export async function revokeGrant(owner: string, id: string) {
  const grant = await activeGrant(id)
  if (!grant || grant.owner !== owner) {
    throw new ConnectError("NOT_FOUND")
  }
  await remove(`grant:${id}`)
}

export async function connections(owner: string) {
  const ids = await redis.zrange<string[]>(keyFor(`connections:${owner}`), 0, 99, { rev: true })
  const grants = await Promise.all(ids.map(activeGrant))
  return grants.flatMap((grant) =>
    grant && grant.owner === owner
      ? [{ id: grant.id, label: grant.label, scope: grant.scope, expiresAt: grant.expiresAt }]
      : []
  )
}
