import { beforeEach, expect, test } from "bun:test"
import {
  authCode,
  fakeStore,
  handlers,
  identity,
  login,
  loginStart,
  post,
  registerBody,
  site,
} from "@/test/helpers/connect"

const { authenticate, connections } = await import("@/lib/connect/oauth")
const { read, put, keyFor } = await import("@/lib/connect/storage")
const metadata = (await import("@/app/.well-known/oauth-protected-resource/mcp/route")).GET
const authorization = (await import("@/app/.well-known/oauth-authorization-server/route")).GET

beforeEach(() => {
  fakeStore.clear()
  identity.user = "123"
})

test("resource discovery, safe DCR, S256 binding and exact callbacks", async () => {
  const discovery = await (await metadata(new Request(`${site}/.well-known/oauth-protected-resource/mcp`))).json()
  expect(discovery.resource).toBe(`${site}/mcp`)
  const server = await (await authorization(new Request(`${site}/.well-known/oauth-authorization-server`))).json()
  expect(server.code_challenge_methods_supported).toEqual(["S256"])
  expect(server.issuer).toBe(site)
  const { auth, target, exchange } = await authCode(undefined, "https://chatgpt.com/connector_platform_oauth_redirect")
  expect(target.searchParams.get("iss")).toBe(site)
  expect(target.searchParams.get("state")).toBe("opaque-user-state")
  expect(auth.response.headers.get("set-cookie")).toContain("HttpOnly")
  expect(auth.response.headers.get("location")).not.toContain("opaque-user-state")
  expect((await exchange({ code_verifier: "invalid" })).status).toBe(400)
  expect((await exchange({ resource: "https://other.example/mcp" })).status).toBe(400)
  expect((await exchange({ redirect_uri: "http://127.0.0.1:52764/callback" })).status).toBe(400)
  const results = await Promise.all([exchange(), exchange()])
  expect(results.map((r) => r.status).sort()).toEqual([200, 400])
  expect(await connections("123")).toHaveLength(0)
})

test.each([
  "https://bad.example/callback",
  "http://127.0.0.1.evil.test/callback",
  "https://chatgpt.com/connector_platform_oauth_redirect?next=bad",
  "http://localhost:99999/callback",
  "javascript:evil",
])("reject invalid redirect %s", async (target) => {
  const response = await handlers.register(registerBody(target))
  expect(response.status).toBe(400)
  expect(JSON.stringify(await response.json())).not.toContain(target)
})

test("a repeated OAuth resource gets safe Codex guidance and no redirect or consent cookie", async () => {
  const { params, resource } = await loginStart()
  params.append("resource", resource)
  const response = await handlers.authorize(new Request(`${site}/oauth/authorize?${params}`))
  expect(response.status).toBe(400)
  expect(response.headers.has("location")).toBe(false)
  expect(response.headers.has("set-cookie")).toBe(false)
  const result = await response.json()
  expect(result.error).toBe("invalid_request")
  expect(result.error_description).toContain("oauth_resource")
  expect(JSON.stringify(result)).not.toContain("opaque-user-state")
})

test("consent is cookie, session and origin bound, deniable and single-use", async () => {
  const { choose, cookie } = await loginStart()
  expect((await choose("allow", { cookie: "", origin: site })).status).toBe(403)
  expect((await choose("allow", { cookie, origin: "https://other.example" })).status).toBe(403)
  identity.user = null
  expect((await choose()).status).toBe(401)
  identity.user = "123"
  const denial = await choose("deny")
  expect(denial.headers.get("location")).toContain("access_denied")
  expect((await choose()).status).toBe(403)
  expect(await connections("123")).toEqual([])
})

test("scoped access, expiry, refresh rotation and reuse detection invalidate the family", async () => {
  const { tokens, request, flow } = await login("contracts.read offline_access")
  const grant = await authenticate(request)
  expect(grant.scope).toEqual(["contracts.read"])
  expect(grant.owner).toBe("123")
  expect(grant.label).toBe("Local CLI")
  expect(await connections("999")).toEqual([])
  expect((await connections("123")).length).toBe(1)
  const refresh = () =>
    handlers.token(
      post("/oauth/token", {
        grant_type: "refresh_token",
        client_id: flow.auth.client.client_id,
        resource: flow.auth.resource,
        refresh_token: tokens.refresh_token,
      })
    )
  fakeStore.advance(901_000)
  await expect(authenticate(request)).rejects.toThrow()
  const next = await (await refresh()).json()
  expect(next.refresh_token).not.toBe(tokens.refresh_token)
  const renewed = new Request(request.url, { headers: { authorization: `Bearer ${next.access_token}` } })
  expect((await authenticate(renewed)).id).toBe(grant.id)
  expect((await refresh()).status).toBe(400)
  await expect(authenticate(renewed)).rejects.toThrow()
})

test("a local CLI cannot steal a hosted authorization code or impersonate a client", async () => {
  const { auth, exchange } = await authCode(undefined, "https://claude.ai/api/mcp/auth_callback", "client_secret_post")
  expect((await exchange()).status).toBe(401)
  expect((await exchange({ client_secret: "incorrect" })).status).toBe(401)
  expect((await exchange({ client_secret: auth.client.client_secret })).status).toBe(200)
  const { client } = await loginStart()
  const params = new URLSearchParams(auth.params)
  params.set("client_id", client.client_id)
  expect((await handlers.authorize(new Request(`${site}/oauth/authorize?${params}`))).status).toBe(400)
})

test("users revoke only their own grants and revoked access fails immediately", async () => {
  const { request } = await login()
  const { id } = await authenticate(request)
  const revoke = () => handlers.disconnect(post("/connect/revoke", { grant: id }, { origin: site }))
  identity.user = "999"
  expect((await revoke()).status).toBe(404)
  identity.user = "123"
  expect((await revoke()).status).toBe(303)
  await expect(authenticate(request)).rejects.toThrow()
})

test("no secrets in storage or cross-key substitution, revocation endpoint is idempotent", async () => {
  const { request, tokens, flow } = await login()
  expect(fakeStore.keys().join(" ")).not.toContain(tokens.access_token)
  await put("one", { source: "PRIVATE_SOURCE" }, 20)
  const encrypted = await fakeStore.get<string>(keyFor("one"))
  expect(encrypted).not.toContain("PRIVATE_SOURCE")
  await fakeStore.set(keyFor("other"), encrypted)
  await expect(read("other")).rejects.toThrow()
  const revoke = () =>
    handlers.revoke(post("/oauth/revoke", { client_id: flow.auth.client.client_id, token: tokens.access_token }))
  expect((await revoke()).status).toBe(200)
  expect((await revoke()).status).toBe(200)
  await expect(authenticate(request)).rejects.toThrow()
})
