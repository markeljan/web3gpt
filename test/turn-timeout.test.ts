import { describe, expect, mock, test } from "bun:test"
import { setTimeout as sleep } from "node:timers/promises"
import type { UIMessage } from "ai"
import { convertToModelMessages, generateText } from "ai"
import { MockLanguageModelV4 } from "ai/test"

// /api/chat hit Vercel's 300s limit (issue #124): a tool ran with no deadline,
// the function was killed, nothing was stored, and the client kept a tool call
// without a result, which then failed every later turn of that chat.

mock.module("server-only", () => ({}))
mock.module("@/lib/redis", () => ({ redis: {} }))

const { DEPLOY_SEND_BY_MS, isTurnTimeoutError, TURN_TIMEOUT_MS, toModelMessages } = await import("@/lib/agent-chat")
const { assertTimeToSend, DeployDeadlineError, POST_SEND_BUDGET_MS, signalUntil } =
  await import("@/lib/solidity/deploy-deadline")
const { withTimeout } = await import("@/lib/with-timeout")

const usage = {
  inputTokens: { cacheRead: 0, cacheWrite: 0, noCache: 1, total: 1 },
  outputTokens: { reasoning: 0, text: 1, total: 1 },
}

const textModel = () =>
  new MockLanguageModelV4({
    doGenerate: () =>
      Promise.resolve({
        content: [{ text: "ok", type: "text" as const }],
        finishReason: { raw: "stop", unified: "stop" as const },
        usage,
        warnings: [],
      }),
  })

// What the client sends after a turn was cut off mid-deployment.
const interruptedChat: UIMessage[] = [
  { id: "u1", parts: [{ text: "Deploy a token", type: "text" }], role: "user" },
  {
    id: "a1",
    parts: [
      {
        input: { chainId: 80_002, contractName: "Token", sourceCode: "contract Token {}" },
        state: "input-available",
        toolCallId: "call_interrupted",
        type: "tool-deployContract",
      },
    ],
    role: "assistant",
  },
  { id: "u2", parts: [{ text: "Did it work?", type: "text" }], role: "user" },
]

describe("interrupted turns", () => {
  test("a tool call without a result fails the next turn when passed through as is", async () => {
    await expect(
      generateText({ messages: await convertToModelMessages(interruptedChat), model: textModel() })
    ).rejects.toThrow("Tool result is missing")
  })

  test("toModelMessages drops the incomplete call so the chat keeps working", async () => {
    const messages = await toModelMessages(interruptedChat)
    expect(JSON.stringify(messages)).not.toContain("call_interrupted")
    const result = await generateText({ messages, model: textModel() })
    expect(result.text).toBe("ok")
  })
})

describe("turn time limit", () => {
  test("leaves the route time to store the chat, and a deploy time to finish after sending", () => {
    expect(TURN_TIMEOUT_MS).toBeLessThan(300_000)
    expect(DEPLOY_SEND_BY_MS + POST_SEND_BUDGET_MS).toBeLessThanOrEqual(TURN_TIMEOUT_MS)
  })

  test("isTurnTimeoutError recognises the SDK's total-timeout error, and nothing else", async () => {
    const hangingModel = new MockLanguageModelV4({
      doGenerate: ({ abortSignal }) =>
        new Promise((_, reject) => abortSignal?.addEventListener("abort", () => reject(abortSignal.reason))),
    })
    const timedOut = await generateText({ model: hangingModel, prompt: "hi", timeout: { totalMs: 20 } }).catch(
      (error: unknown) => error
    )
    expect(isTurnTimeoutError(timedOut)).toBe(true)
    expect(isTurnTimeoutError(new Error("boom"))).toBe(false)
  })
})

describe("deployment send-by deadline", () => {
  test("allows sending until the deadline, and refuses after it", () => {
    expect(() => assertTimeToSend(undefined)).not.toThrow()
    expect(() => assertTimeToSend(1000, 1000)).not.toThrow()
    expect(() => assertTimeToSend(1000, 1001)).toThrow(DeployDeadlineError)
    expect(() => assertTimeToSend(1000, 1001)).toThrow("nothing was deployed")
  })

  test("signalUntil aborts at the deadline", async () => {
    expect(signalUntil(undefined)).toBeUndefined()
    expect(signalUntil(2000, 1000)?.aborted).toBe(false)
    const signal = signalUntil(Date.now() + 20)
    await sleep(40)
    expect(signal?.aborted).toBe(true)
  })
})

describe("withTimeout", () => {
  test("passes a prompt result through", async () => {
    expect(await withTimeout(Promise.resolve(7), 50, "late")).toBe(7)
  })

  test("rejects when the work never finishes", async () => {
    await expect(withTimeout(new Promise(() => undefined), 20, "Pinata upload timed out")).rejects.toThrow(
      "Pinata upload timed out"
    )
  })
})
