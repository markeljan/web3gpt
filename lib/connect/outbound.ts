import "server-only"
import { request } from "node:https"
import { ConnectError } from "@/lib/connect/storage"

// The RPC URL may contain a provider key. Explorer URLs contain an API key.
// Use bounded HTTPS outside Next's instrumented fetch. No redirects, retries,
// logging or forwarding of client headers. The caller controls the destination.
export function privateRequest(url: URL, type: "rpc" | "explorer", body?: string): Promise<string> {
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new ConnectError("UNAVAILABLE")
  }
  const rpc = type === "rpc"
  const maxBytes = rpc ? 2 * 1024 * 1024 : 512 * 1024
  const contentType = rpc ? "application/json" : "application/x-www-form-urlencoded"
  return new Promise((resolve, reject) => {
    const fail = () => reject(new ConnectError("UNAVAILABLE"))
    const req = request(
      url,
      {
        method: body === undefined ? "GET" : "POST",
        signal: AbortSignal.timeout(rpc ? 6000 : 10_000),
        headers:
          body === undefined ? {} : { "Content-Type": contentType, "Content-Length": String(Buffer.byteLength(body)) },
      },
      (response) => {
        response.on("error", fail)
        response.on("aborted", fail)
        if (response.statusCode !== 200 || Number(response.headers["content-length"]) > maxBytes) {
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
        response.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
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
