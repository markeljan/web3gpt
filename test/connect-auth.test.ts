import { beforeEach, expect, test } from "bun:test"
import { renderToReadableStream } from "react-dom/server"
import { scopes } from "@/lib/connect/schema"
import {
  allScopes,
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
const { read, put, remove, keyFor } = await import("@/lib/connect/storage")
const mcp = (await import("@/app/mcp/route")).POST
const metadata = (await import("@/app/.well-known/oauth-protected-resource/mcp/route")).GET
const authorization = (await import("@/app/.well-known/oauth-authorization-server/route")).GET
const { default: ConnectPage, generateMetadata } = await import("@/app/connect/page")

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
  "http://127.0.0.1:33418/other",
  "http://127.0.0.1:33418/?next=bad",
  "http://127.0.0.1.evil.test/",
  "http://192.168.1.2:33418/",
  "http://localhost:33418/",
  "https://vscode.dev/redirect?url=bad",
  "https://evil.vscode.dev/redirect",
  "vscode://evil.extension/callback",
  "https://www.cursor.com/agents/mcp/oauth/callback/next",
  "https://cursor.com.evil.test/agents/mcp/oauth/callback",
  "cursor://evil.extension/oauth/callback",
])("reject invalid redirect %s", async (target) => {
  const response = await handlers.register(registerBody(target))
  expect(response.status).toBe(400)
  const refusal = await response.json()
  expect(refusal.error).toBe("invalid_redirect_uri")
  // Cursor tries again with one address when the text says that the redirect was refused.
  expect(refusal.error_description).toContain("redirect")
  expect(JSON.stringify(refusal)).not.toContain(target)
})

// Every address that VS Code 1.105 to 1.151 and Cursor 3.36 register, in one request.
const vscode = [
  "https://insiders.vscode.dev/redirect",
  "https://vscode.dev/redirect",
  "http://127.0.0.1/",
  "http://127.0.0.1:33418/",
]
const cursor = [
  "cursor://anysphere.cursor-mcp/oauth/callback",
  "https://www.cursor.com/agents/mcp/oauth/callback",
  "http://localhost:8787/callback",
]
test.each([
  ["VS Code", vscode, "http://127.0.0.1:33418/", "Local app"],
  ["VS Code when its port is taken", vscode, "http://127.0.0.1:49152/", "Local app"],
  ["VS Code in a remote window", vscode, "https://vscode.dev/redirect", "VS Code"],
  ["Cursor", cursor, "http://localhost:8787/callback", "Local app"],
  ["Cursor on the web", cursor, "https://www.cursor.com/agents/mcp/oauth/callback", "Cursor"],
  ["Cursor through its own link scheme", cursor, "cursor://anysphere.cursor-mcp/oauth/callback", "Cursor"],
])("%s can sign in", async (_client, registered, callback, label) => {
  const { target, exchange } = await authCode("contracts.read", callback, "none", registered)
  expect(target.href.split("?")[0]).toBe(callback)
  expect(target.searchParams.get("state")).toBe("opaque-user-state")
  expect((await exchange()).status).toBe(200)
  expect((await connections("123")).map((grant) => grant.label)).toEqual([label])
})

test("one unknown address refuses the whole registration, and a sign-in keeps to the registered paths", async () => {
  expect((await handlers.register(registerBody([...cursor, "https://bad.example/callback"]))).status).toBe(400)
  const { params } = await loginStart(undefined, "http://127.0.0.1:33418/")
  for (const other of ["http://127.0.0.1:33418/callback", "https://vscode.dev/redirect"]) {
    params.set("redirect_uri", other)
    // eslint-disable-next-line no-await-in-loop -- one sign-in at a time.
    expect((await handlers.authorize(new Request(`${site}/oauth/authorize?${params}`))).status).toBe(400)
  }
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

// Other servers' maintainers saw the portal send this in December 2026.
test("OpenAI's plugin portal names no resource and no scope, and gets a connection that lasts", async () => {
  const callback = "https://chatgpt.com/connector_platform_oauth_redirect"
  const { params, client, verifier } = await loginStart(undefined, callback)
  const state = `openai_platform_oauth_relay__${"a".repeat(4000)}`
  params.delete("resource")
  params.delete("scope")
  params.set("state", state)
  params.set("ui_locales", "en-US")
  const started = await handlers.authorize(new Request(`${site}/oauth/authorize?${params}`))
  expect(started.status).toBe(303)
  const consent = new URL(started.headers.get("location") ?? "").searchParams.get("consent") ?? ""
  const cookie = started.headers.get("set-cookie")?.split(";")[0] ?? ""
  const allowed = await handlers.consent(
    post(
      "/oauth/authorize",
      { consent, decision: "allow", ...Object.fromEntries(scopes.map((scope) => [scope, "yes"])) },
      { cookie, origin: site }
    )
  )
  const target = new URL(allowed.headers.get("location") ?? "")
  expect(target.searchParams.get("state")).toBe(state)
  const token = (fields: Record<string, string>) =>
    handlers.token(post("/oauth/token", { client_id: client.client_id, ...fields }))
  const code = {
    code: target.searchParams.get("code") ?? "",
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: callback,
  }
  // Naming another resource is still refused, here and when the sign-in starts.
  expect((await token({ ...code, resource: "https://other.example/mcp" })).status).toBe(400)
  const tokens = await (await token(code)).json()
  expect(tokens.scope).toBe(allScopes)
  const renewed = await token({ grant_type: "refresh_token", refresh_token: tokens.refresh_token })
  expect(renewed.status).toBe(200)
  params.set("resource", "https://other.example/mcp")
  expect((await handlers.authorize(new Request(`${site}/oauth/authorize?${params}`))).status).toBe(400)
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
  expect(grant.label).toBe("Local app")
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

test("a grant from before version 2 only reads and builds until the person agrees again", async () => {
  const { request, tokens, flow, access } = await login()
  const grant = await authenticate(request)
  expect(grant.scope).toEqual([...scopes])
  const { granted: _granted, terms: _terms, ...older } = grant
  await remove(`grant:${grant.id}`)
  await put(`grant:${grant.id}`, older, 3600)
  const narrowed = await authenticate(request)
  expect(narrowed.scope).toEqual(["contracts.read", "contracts.build"])
  expect((await connections("123"))[0].scope).toEqual(narrowed.scope)
  // The assistant learns that it has to ask again, and for what.
  const refused = await mcp(
    new Request(`${site}/mcp`, {
      method: "POST",
      headers: { accept: "application/json, text/event-stream", "content-type": "application/json", ...access },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "deploy_contract" } }),
    })
  )
  expect(refused.status).toBe(403)
  expect(refused.headers.get("www-authenticate")).toContain(`scope="${scopes.join(" ")}"`)
  // Reading and building go on, also after the client renews its access with the scopes it knows.
  const renewal = await handlers.token(
    post("/oauth/token", {
      grant_type: "refresh_token",
      client_id: flow.auth.client.client_id,
      resource: flow.auth.resource,
      refresh_token: tokens.refresh_token,
      scope: allScopes,
    })
  )
  expect(renewal.status).toBe(200)
  expect((await renewal.json()).scope).toBe("contracts.read contracts.build offline_access")
})

test("a connection stays signed in for 90 days", async () => {
  const { request, tokens, flow } = await login()
  const { expiresAt } = await authenticate(request)
  expect(Math.round((expiresAt - Date.now()) / 86_400_000)).toBe(90)
  fakeStore.advance(89 * 86_400_000)
  const renewal = await handlers.token(
    post("/oauth/token", {
      grant_type: "refresh_token",
      client_id: flow.auth.client.client_id,
      resource: flow.auth.resource,
      refresh_token: tokens.refresh_token,
    })
  )
  expect(renewal.status).toBe(200)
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

test.each(["deploy", "verify", "status"])(
  "a ?%s= link from the old approval step has nothing to approve",
  async (key) => {
    const props = { searchParams: Promise.resolve({ [key]: "9946fba4-c64c-4450-b965-2936b404a068" }) }
    const page = await new Response(await renderToReadableStream(await ConnectPage(props))).text()
    expect(page).toContain("You no longer approve anything here")
    expect(page).toContain("check the deployment’s status")
    expect(page).not.toContain("<form")
    expect((await generateMetadata(props)).robots).toEqual({ follow: false, index: false })
  }
)
