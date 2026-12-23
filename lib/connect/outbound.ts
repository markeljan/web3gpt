import "server-only"
import { request } from "node:https"
import { ConnectError } from "@/lib/connect/storage"

// The RPC URL may contain a provider key. Explorer URLs contain an API key.
// Use bounded HTTPS outside Next's instrumented fetch. No redirects, retries,
// logging or forwarding of client headers. The caller controls the destination.
export function privateRequest(url: URL, type: "rpc" | "explorer", body?: string): Promise<string> {
  return boundedRequest(url, type, body).then((reply) => reply.text)
}

type Reply = { status: number; text: string; retryAfter?: string }
export function boundedRequest(url: URL, type: "rpc" | "explorer" | "sourcify", body?: string): Promise<Reply> {
  const sourcify = type === "sourcify"
  if (sourcify && (url.origin !== "https://sourcify.dev" || !url.pathname.startsWith("/server/v2/"))) {
    throw new ConnectError("UNAVAILABLE")
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new ConnectError("UNAVAILABLE")
  }
  const rpc = type === "rpc"
  const maxBytes = rpc ? 2 * 1024 * 1024 : 512 * 1024
  const contentType = rpc || sourcify ? "application/json" : "application/x-www-form-urlencoded"
  return new Promise((resolve, reject) => {
    const fail = () => reject(new ConnectError("UNAVAILABLE"))
    const req = request(
      url,
      {
        method: body === undefined ? "GET" : "POST",
        signal: AbortSignal.timeout(rpc ? 6000 : 10_000),
        headers: {
          ...(sourcify
            ? { "User-Agent": "W3GPT-Connect/1.4 (+https://w3gpt.ai/connect)", Accept: "application/json" }
            : {}),
          ...(body === undefined
            ? {}
            : { "Content-Type": contentType, "Content-Length": String(Buffer.byteLength(body)) }),
        },
      },
      (response) => {
        response.on("error", fail)
        response.on("aborted", fail)
        const status = response.statusCode ?? 0
        const allowed = sourcify ? status === 200 || status === 202 || (status >= 400 && status < 600) : status === 200
        if (!allowed || Number(response.headers["content-length"]) > maxBytes) {
          response.destroy()
          fail()
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        response.on("data", (chunk: Buffer) => {
          size += chunk.length
          if (size > maxBytes) {
            response.destroy()
            fail()
            return
          }
          chunks.push(chunk)
        })
        response.on("end", () =>
          resolve({ status, text: Buffer.concat(chunks).toString("utf8"), retryAfter: response.headers["retry-after"] })
        )
      }
    )
    req.on("error", fail)
    req.end(body)
  })
}

export async function rpcFetch(input: string | URL | Request, init?: RequestInit) {
  if (init?.method !== "POST" || typeof init.body !== "string") {
    throw new ConnectError("UNAVAILABLE")
  }
  const url = new URL(input instanceof Request ? input.url : input)
  const text = await privateRequest(url, "rpc", init.body)
  return new Response(text, { headers: { "content-type": "application/json" } })
}
