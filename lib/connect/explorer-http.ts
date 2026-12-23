import "server-only"
import { request } from "node:https"
import { ConnectError } from "@/lib/connect/storage"
import { ETHERSCAN_V2_URLS } from "@/lib/etherscan"

// The verification API requires a credential on the query string. Avoid Next's
// instrumented fetch and never include the URL, body or raw error in a result.
// Only the two configured Etherscan V2 hosts, no redirects or retries.
export function explorerRequest(chainId: number, params: URLSearchParams, submit = false): Promise<unknown> {
  const key = process.env.ETHERSCAN_API_KEY
  if (!key) {
    throw new ConnectError("VERIFY_DISABLED")
  }
  const url = new URL(ETHERSCAN_V2_URLS[chainId].apiUrl)
  if (url.origin !== "https://api.etherscan.io") {
    throw new ConnectError("VERIFY_DISABLED")
  }
  url.searchParams.set("apikey", key)
  if (!submit) {
    params.forEach((value, name) => {
      url.searchParams.set(name, value)
    })
  }
  const body = submit ? params.toString() : undefined
  return new Promise((resolve, reject) => {
    const fail = () => reject(new ConnectError("UNAVAILABLE"))
    const req = request(
      url,
      {
        method: submit ? "POST" : "GET",
        signal: AbortSignal.timeout(10_000),
        headers: body
          ? { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": String(Buffer.byteLength(body)) }
          : {},
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy()
          fail()
          return
        }
        const chunks: Buffer[] = []
        let size = 0
        response.on("error", fail)
        response.on("data", (chunk: Buffer) => {
          size += chunk.length
          if (size > 512 * 1024) {
            response.destroy()
            fail()
            return
          }
          chunks.push(chunk)
        })
        response.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")))
          } catch {
            fail()
          }
        })
      }
    )
    req.on("error", fail)
    req.end(body)
  })
}
