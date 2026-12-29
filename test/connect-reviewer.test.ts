import { beforeEach, expect, mock, test } from "bun:test"
import { renderToReadableStream } from "react-dom/server"
import { scopes } from "@/lib/connect/schema"
import { fakeStore, handlers, identity, loginStart, post, site } from "@/test/helpers/connect"

// The consent cookie as the browser sends it to the page.
const browser = { cookie: "" }
mock.module("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => ({ value: browser.cookie.split("=")[1] }) }),
}))
const { default: ConnectPage } = await import("@/app/connect/page")
const { authenticate } = await import("@/lib/connect/oauth")

const password = "only-for-this-test_0123456789-ABCDEF"
const chatgpt = "https://chatgpt.com/connector_platform_oauth_redirect"

beforeEach(() => {
  fakeStore.clear()
  identity.user = null
  process.env.W3GPT_CONNECT_REVIEWER_PASSWORD = password
})

async function start() {
  const auth = await loginStart(undefined, chatgpt)
  browser.cookie = auth.cookie
  const page = async (reviewer?: string) => {
    const query = { consent: auth.consent, ...(reviewer ? { reviewer } : {}) }
    const element = await ConnectPage({ searchParams: Promise.resolve(query) })
    const html = await new Response(await renderToReadableStream(element)).text()
    return html.replaceAll("<!-- -->", "")
  }
  const signIn = (fields: Record<string, string> = {}) =>
    handlers.consent(
      post(
        "/oauth/authorize",
        {
          consent: auth.consent,
          decision: "allow",
          name: "reviewer",
          password,
          ...Object.fromEntries(scopes.map((scope) => [scope, "yes"])),
          ...fields,
        },
        { cookie: auth.cookie, origin: site }
      )
    )
  return { auth, page, signIn }
}

async function connect() {
  const { auth, signIn } = await start()
  const target = new URL((await signIn()).headers.get("location") ?? "")
  const tokens = await handlers.token(
    post("/oauth/token", {
      grant_type: "authorization_code",
      client_id: auth.client.client_id,
      code: target.searchParams.get("code") ?? "",
      code_verifier: auth.verifier,
      redirect_uri: chatgpt,
      resource: auth.resource,
    })
  )
  const { access_token: token } = await tokens.json()
  return new Request(`${site}/mcp`, { headers: { authorization: `Bearer ${token}` } })
}

test("the consent page offers reviewers a test account, next to GitHub and to a session", async () => {
  const { auth, page } = await start()
  const link = `href="/connect?consent=${auth.consent}&amp;reviewer=1"`
  const signedOut = await page()
  expect(signedOut).toContain("Continue with GitHub")
  expect(signedOut).toContain(link)
  identity.user = "123"
  const signedIn = await page()
  expect(signedIn).toContain("Signed in as 123.")
  expect(signedIn).toContain(link)
  // Someone who maintains the listing has a session and still needs the test account.
  const form = await page("1")
  expect(form).toContain("Connect ChatGPT to W3GPT")
  expect(form).toContain('name="password"')
  expect(form).toContain('name="contracts.deploy"')
  expect(form).not.toContain("Signed in as")
  // It has no session, so it can't manage its connections on this site.
  expect(form).not.toContain("on the Connect page")
  expect(form).not.toContain("is wrong")
})

test("a reviewer connects with a name and a password, and each connection has limits of its own", async () => {
  const first = await authenticate(await connect())
  const second = await authenticate(await connect())
  expect(first.scope).toEqual([...scopes])
  expect(first.label).toBe("ChatGPT")
  expect(first.owner).toStartWith("reviewer:")
  expect(first.owner).not.toContain(password)
  expect(second.owner).not.toBe(first.owner)
})

test.each([
  ["name", { name: "someone" }],
  ["password", { password: `${password}x` }],
  ["empty password", { password: "" }],
])("a wrong %s leads back to the form, and the request stays open", async (_field, wrong) => {
  const { auth, page, signIn } = await start()
  const refused = await signIn(wrong)
  expect(refused.status).toBe(303)
  expect(refused.headers.get("location")).toBe(`${site}/connect?consent=${auth.consent}&reviewer=retry`)
  expect(await page("retry")).toContain("The user name or password is wrong.")
  // A copied password often brings a space along.
  const accepted = await signIn({ name: " Reviewer ", password: `${password} ` })
  expect(accepted.headers.get("location")).toStartWith(`${chatgpt}?`)
})

test("a new password ends the connections of the old one, and so does none", async () => {
  const request = await connect()
  process.env.W3GPT_CONNECT_REVIEWER_PASSWORD = password.toLowerCase()
  await expect(authenticate(request)).rejects.toThrow()
  process.env.W3GPT_CONNECT_REVIEWER_PASSWORD = password
  expect((await authenticate(request)).owner).toStartWith("reviewer:")
  delete process.env.W3GPT_CONNECT_REVIEWER_PASSWORD
  await expect(authenticate(request)).rejects.toThrow()
})

test("a line break after the password in the settings changes nothing", async () => {
  process.env.W3GPT_CONNECT_REVIEWER_PASSWORD = `${password}\n`
  const request = await connect()
  process.env.W3GPT_CONNECT_REVIEWER_PASSWORD = password
  expect((await authenticate(request)).owner).toStartWith("reviewer:")
})

test.each([undefined, "", "too-short"])("there is no test account while its password is %p", async (value) => {
  const { page, signIn } = await start()
  if (value === undefined) {
    delete process.env.W3GPT_CONNECT_REVIEWER_PASSWORD
  } else {
    process.env.W3GPT_CONNECT_REVIEWER_PASSWORD = value
  }
  for (const reviewer of [undefined, "1"]) {
    // eslint-disable-next-line no-await-in-loop -- one page at a time.
    const html = await page(reviewer)
    expect(html).toContain("Continue with GitHub")
    expect(html).not.toContain("test account")
    expect(html).not.toContain('name="password"')
  }
  const refused = await signIn({ password: value ?? "" })
  expect(refused.headers.get("location")).toStartWith(`${site}/connect?`)
})
