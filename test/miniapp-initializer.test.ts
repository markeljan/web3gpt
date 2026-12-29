import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"

/** Mounts the initializer in its own process, in a window that `windowSource` describes. */
const mountIn = (windowSource: string, readySource: string) => {
  // Isolate the React effect stub and the window from the rest of the test suite.
  const result = spawnSync(
    process.execPath,
    [
      "--no-env-file",
      "-e",
      `
        import { mock } from "bun:test"

        const calls = []
        const ready = mock(() => { calls.push("ready"); return ${readySource} })
        mock.module("@farcaster/miniapp-sdk", () => ({ sdk: { actions: { ready } } }))
        mock.module("react", () => ({ useEffect: (callback) => callback() }))
        globalThis.window = ${windowSource}
        window.parent ??= window
        window.dispatchEvent = (event) => calls.push(event.type)
        console.warn = (...args) => calls.push(["warning", ...args])
        const { MiniAppInitializer } = await import("@/components/miniapp-initializer")
        const rendered = MiniAppInitializer()
        await new Promise((resolve) => setTimeout(resolve, 50))
        console.log(JSON.stringify({ calls, rendered }))
      `,
    ],
    { encoding: "utf8", timeout: 5000 }
  )
  expect(result.status, result.stderr).toBe(0)
  return JSON.parse(result.stdout) as { calls: unknown[]; rendered: unknown }
}

test("a normal visit does nothing with the Farcaster SDK", () => {
  expect(mountIn("{}", "Promise.resolve()")).toEqual({ calls: [], rendered: null })
})

test.each([
  ["a frame", "{ parent: {} }"],
  ["a web view", "{ ReactNativeWebView: {} }"],
])("in %s, wallets are asked again once the SDK is there, then the client is told the app is ready", (_, source) => {
  expect(mountIn(source, "Promise.resolve()")).toEqual({
    calls: ["eip6963:requestProvider", "ready"],
    rendered: null,
  })
})

test("a rejected host call is reported without an unhandled rejection or the host's details", () => {
  expect(mountIn("{ parent: {} }", `Promise.reject(new Error("private host details"))`)).toEqual({
    calls: ["eip6963:requestProvider", "ready", ["warning", "Farcaster host readiness could not be confirmed"]],
    rendered: null,
  })
})
