import { afterAll, beforeEach, expect, mock, test } from "bun:test"

process.env.AUTH_GITHUB_ID = "test-client"
process.env.AUTH_GITHUB_SECRET = "test-secret"
process.env.AUTH_SECRET = "test-secret-with-at-least-32-characters"

const social = mock(() => Promise.resolve<{ error: null | { status: number } }>({ error: null }))
const isInMiniApp = mock(() => Promise.resolve(true))
const openUrl = mock(() => Promise.resolve())
const openTab = mock()
const toast = { error: mock(), info: mock() }

mock.module("server-only", () => ({}))
mock.module("sonner", () => ({ toast }))
mock.module("@/lib/auth-client", () => ({ signIn: { social } }))
mock.module("@/lib/data/users", () => ({ storeUser: mock() }))
mock.module("@farcaster/miniapp-sdk", () => ({ sdk: { actions: { openUrl }, isInMiniApp } }))

const { auth } = await import("@/lib/auth")
const { signInWithGithub } = await import("@/lib/github-sign-in")

const realWindow = Object.getOwnPropertyDescriptor(globalThis, "window")

/** A browser tab, or a frame in the page of another site. */
const visitIn = (place: "frame" | "tab") => {
  const page = { location: { origin: "https://w3gpt.ai" }, open: openTab, parent: {} }
  if (place === "tab") {
    page.parent = page
  }
  Object.defineProperty(globalThis, "window", { configurable: true, value: page })
}

beforeEach(() => mock.clearAllMocks())
afterAll(() => {
  if (realWindow) {
    Object.defineProperty(globalThis, "window", realWindow)
  } else {
    Reflect.deleteProperty(globalThis, "window")
  }
})

test("in a browser tab the sign-in goes to GitHub on the same page", async () => {
  visitIn("tab")
  expect(await signInWithGithub("/publish-agent")).toBe(true)
  expect(social).toHaveBeenCalledWith({ callbackURL: "/publish-agent", provider: "github" })
  expect(openUrl).not.toHaveBeenCalled()

  social.mockResolvedValueOnce({ error: { status: 429 } })
  expect(await signInWithGithub()).toBe(false)
  expect(toast.error).toHaveBeenCalledTimes(1)
})

// GitHub answers with "frame-ancestors 'none'", so a frame that goes there loses the app.
test("in a frame the sign-in goes on in a new tab, and the frame keeps the app", async () => {
  const url = "https://w3gpt.ai/sign-in?next=%2Fpublish-agent%3Fchain%3D1088"
  visitIn("frame")
  expect(await signInWithGithub("/publish-agent?chain=1088")).toBe(false)
  expect(openUrl).toHaveBeenCalledWith(url)
  expect(openTab).not.toHaveBeenCalled()

  isInMiniApp.mockResolvedValueOnce(false)
  expect(await signInWithGithub("/publish-agent?chain=1088")).toBe(false)
  expect(openTab).toHaveBeenCalledWith(url, "_blank", "noopener")
  expect(openUrl).toHaveBeenCalledTimes(1)
  expect(social).not.toHaveBeenCalled()
})

// /sign-in takes the target from its address, which anyone can write. Better Auth asks this before it starts a
// sign-in, but not while tests run.
test("a sign-in can't end on another site", async () => {
  const context = await auth.$context
  const isAllowed = (target: string) => context.isTrustedOrigin(target, { allowRelativePaths: true })
  expect(["/", "/publish-agent?chain=1088", "/connect?consent=abc-1_2"].filter((target) => !isAllowed(target))).toEqual(
    []
  )
  const foreign = [
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/\t/evil.example",
    "javascript:alert(1)",
  ]
  expect(foreign.filter(isAllowed)).toEqual([])
})
