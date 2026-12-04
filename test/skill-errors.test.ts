import { beforeEach, describe, expect, mock, test } from "bun:test"

// Bad input to /api/skill must get a JSON error, never a 200 that quietly creates
// a chat. Agents read the status and `code` to decide what to fix.

const saved: unknown[] = []
const increment = mock(() => Promise.resolve(1))
const getSkillChat = mock(() => Promise.resolve(null))
const storeSkillChat = mock((chat: unknown) => {
  saved.push(chat)
  return Promise.resolve()
})
const generateAgentReply = mock(() =>
  Promise.resolve({
    result: { finalStep: { toolResults: [] }, responseMessages: [{ content: "Fixture answer", role: "assistant" }] },
  })
)

mock.module("server-only", () => ({}))
mock.module("@/lib/agent-chat", () => ({
  generateAgentReply,
  // Same check as the real module; test/turn-timeout.test.ts ties it to the SDK's error.
  isTurnTimeoutError: (error: unknown) => error instanceof Error && error.name === "TimeoutError",
}))
mock.module("@/lib/redis", () => ({ redis: { expire: () => Promise.resolve(1), incr: increment } }))
mock.module("@/lib/data/agents", () => ({
  // Mirrors the real lookup: unknown ids fall back to the default agent.
  getAgentById: (id: string) =>
    Promise.resolve({ id: id === "agent_custom" ? id : "agent_web3gpt", instructions: "test", name: "Agent" }),
}))
mock.module("@/lib/data/kv", () => ({
  getSkillChat,
  storeAgentDirect: () => Promise.resolve(),
  storeSkillChat,
}))
mock.module("@/lib/deploy-limits", () => ({
  checkDeployAllowance: () => Promise.resolve({ ok: true }),
  getCallerId: () => "ip:127.0.0.1",
}))
mock.module("@/lib/solidity/deploy", () => ({ deployContract: () => Promise.reject(new Error("not called")) }))

const { GET, POST } = await import("@/app/api/skill/route")
const { GET: notFound } = await import("@/app/api/[...path]/route")

const post = (body: string, query = "") => {
  const request = new Request(`http://localhost/api/skill${query}`, {
    body,
    headers: { "content-type": "application/json" },
    method: "POST",
  })
  Object.assign(request, { nextUrl: new URL(request.url) })
  return POST(request as never)
}

beforeEach(() => {
  saved.length = 0
  increment.mockClear()
  getSkillChat.mockClear()
  storeSkillChat.mockClear()
  generateAgentReply.mockClear()
})

describe("/api/skill errors", () => {
  async function expectSessionError(response: Response, chatId: string) {
    expect(response.status).toBe(500)
    expect(response.headers.get("Content-Type")).toContain("application/json")
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*")
    expect(Number(response.headers.get("RateLimit-Limit"))).toBeGreaterThan(0)
    expect(response.headers.has("RateLimit-Remaining")).toBe(true)
    expect(await response.json()).toEqual({
      chatId,
      code: "internal_error",
      error: "Failed to complete skill request",
    })
    expect(generateAgentReply).not.toHaveBeenCalled()
    expect(saved).toHaveLength(0)
  }

  test.each([new Error("private datastore detail"), new DOMException("private transport abort detail", "AbortError")])(
    "GET returns a sanitized JSON error when reading the session fails",
    async (error) => {
      getSkillChat.mockRejectedValueOnce(error)
      const request = new Request("http://localhost/api/skill?chatId=fixture-read")
      Object.assign(request, { nextUrl: new URL(request.url) })
      await expectSessionError(await GET(request as never), "fixture-read")
      expect(storeSkillChat).not.toHaveBeenCalled()
    }
  )

  test("empty POST returns a sanitized JSON error when creating the chat fails", async () => {
    storeSkillChat.mockRejectedValueOnce(new Error("private datastore detail"))
    await expectSessionError(await post("", "?chatId=fixture-write"), "fixture-write")
    expect(getSkillChat).toHaveBeenCalledTimes(1)
    expect(storeSkillChat).toHaveBeenCalledTimes(1)
  })

  test("malformed JSON is a 400 and creates no chat", async () => {
    const response = await post("{bad")
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: "invalid_body" })
    expect(saved).toHaveLength(0)
  })

  test("a non-object JSON body is a 400", async () => {
    const response = await post("[1, 2]")
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: "invalid_body" })
  })

  test.each([
    ["message", 42],
    ["prompt", { text: "not a string" }],
    ["agentId", ["agent_custom"]],
    ["chatId", 123],
    ["chatId", ["valid-id"]],
    ["history", 1],
    ["full", {}],
  ] as const)("rejects a wrong JSON type for %s before using app services", async (field, value) => {
    const response = await post(JSON.stringify({ [field]: value }))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: "invalid_body" })
    expect(increment).not.toHaveBeenCalled()
    expect(getSkillChat).not.toHaveBeenCalled()
    expect(generateAgentReply).not.toHaveBeenCalled()
    expect(saved).toHaveLength(0)
  })

  test("keeps nullable fields, query fallbacks, prompt, and string flags working", async () => {
    const response = await post(
      JSON.stringify({ agentId: null, chatId: "body-chat", full: "1", message: null, prompt: "Body prompt" }),
      "?agentId=agent_custom&chatId=query-chat&message=Query+message"
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      agentId: "agent_custom",
      chatId: "body-chat",
      history: [
        { role: "user", text: "Body prompt" },
        { role: "assistant", text: "Fixture answer" },
      ],
      response: "Fixture answer",
    })
    expect(generateAgentReply).toHaveBeenCalledTimes(1)
  })

  test("an empty body still starts a chat", async () => {
    const response = await post("")
    expect(response.status).toBe(200)
    expect(saved).toHaveLength(1)
  })

  test("an unknown agentId is a 404 and creates no chat", async () => {
    const response = await post(JSON.stringify({ agentId: "agent_missing" }))
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code: "agent_not_found" })
    expect(saved).toHaveLength(0)
  })

  test("a known custom agentId starts a chat", async () => {
    const response = await post(JSON.stringify({ agentId: "agent_custom" }))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ agentId: "agent_custom" })
  })
})

describe("unknown /api routes", () => {
  test("answer with a JSON 404", async () => {
    const response = notFound(new Request("http://localhost/api/nope"))
    expect(response.status).toBe(404)
    expect(response.headers.get("content-type")).toContain("application/json")
    expect(await response.json()).toMatchObject({ code: "not_found" })
  })
})

describe("turn timeouts", () => {
  test("a turn that hits its time limit is a 504 with a stable code", async () => {
    generateAgentReply.mockRejectedValueOnce(new DOMException("The operation timed out.", "TimeoutError"))
    const response = await post(JSON.stringify({ message: "Deploy a token" }), "?chatId=fixture-timeout")
    expect(response.status).toBe(504)
    expect(await response.json()).toMatchObject({ chatId: "fixture-timeout", code: "reply_timeout" })
    expect(saved).toHaveLength(0)
  })
})
