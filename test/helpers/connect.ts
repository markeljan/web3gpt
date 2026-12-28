import { mock } from "bun:test"
import { createHash, randomBytes } from "node:crypto"
import { NextRequest } from "next/server"
import { FakeRedis } from "@/test/helpers/fake-redis"

// Only tests import this module. No bypass, fake session or signer is reachable
// in the application. Tests use the same OAuth HTTP handlers as deployed Next.
export const fakeStore = new FakeRedis()
export const identity = { user: "123" as string | null }
mock.module("server-only", () => ({}))
mock.module("@/lib/redis", () => ({ redis: fakeStore }))
mock.module("@/lib/auth", () => ({ getSession: () => (identity.user ? { user: { id: identity.user } } : null) }))

export const site = "https://connect.example"
process.env.W3GPT_CONNECT_ORIGIN = site
process.env.W3GPT_CONNECT_SECRET = randomBytes(32).toString("base64url")

export const handlers = {
  register: (await import("@/app/oauth/register/route")).POST,
  authorize: (await import("@/app/oauth/authorize/route")).GET,
  consent: (await import("@/app/oauth/authorize/route")).POST,
  token: (await import("@/app/oauth/token/route")).POST,
  revoke: (await import("@/app/oauth/revoke/route")).POST,
  disconnect: (await import("@/app/connect/revoke/route")).POST,
}
export const allScopes = "contracts.read contracts.build contracts.deploy contracts.verify offline_access"
export function post(path: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
  return new NextRequest(site + path, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields),
  })
}
export function registerBody(callbacks: string | string[], method = "none") {
  return new Request(`${site}/oauth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "untrusted_label",
      redirect_uris: [callbacks].flat(),
      token_endpoint_auth_method: method,
    }),
  })
}

export async function loginStart(
  scope = allScopes,
  callback = "http://127.0.0.1:52764/callback",
  method = "none",
  registered: string | string[] = callback
) {
  const registration = await handlers.register(registerBody(registered, method))
  const client = await registration.json()
  const verifier = randomBytes(32).toString("base64url")
  const resource = `${site}/mcp`
  const params = new URLSearchParams({
    resource,
    client_id: client.client_id,
    redirect_uri: callback,
    scope,
    response_type: "code",
    state: "opaque-user-state",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  })
  const response = await handlers.authorize(new Request(`${site}/oauth/authorize?${params}`))
  const consent = new URL(response.headers.get("location") ?? "").searchParams.get("consent") ?? ""
  const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? ""
  const choose = (decision = "allow", headers = { cookie, origin: site }) =>
    handlers.consent(
      post(
        "/oauth/authorize",
        { consent, decision, ...Object.fromEntries(scope.split(" ").map((name) => [name, "yes"])) },
        headers
      )
    )
  return { client, choose, params, response, consent, cookie, verifier, resource, callback }
}

export async function authCode(scope = allScopes, callback?: string, method = "none", registered?: string[]) {
  const auth = await loginStart(scope, callback, method, registered)
  const allowed = await auth.choose()
  const target = new URL(allowed.headers.get("location") ?? "")
  const params = {
    resource: auth.resource,
    code: target.searchParams.get("code") ?? "",
    client_id: auth.client.client_id,
    redirect_uri: auth.callback,
    code_verifier: auth.verifier,
    grant_type: "authorization_code",
  }
  const exchange = (updates: Record<string, string> = {}, headers?: Record<string, string>) =>
    handlers.token(post("/oauth/token", { ...params, ...updates }, headers))
  return { auth, target, exchange }
}

export async function login(scope = allScopes) {
  const flow = await authCode(scope)
  const tokens = await (await flow.exchange()).json()
  const access = { authorization: `Bearer ${tokens.access_token}` }
  const request = new Request(`${site}/mcp`, { headers: access })
  return { flow, tokens, access, request }
}
