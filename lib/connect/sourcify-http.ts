import "server-only"
import { boundedRequest } from "@/lib/connect/outbound"
import { ConnectError, DAY, put, read } from "@/lib/connect/storage"

const pauseKey = "sourcify:pause"
const seconds = /^\d+$/u

// No automatic retries, redirect handling, user URLs or provider error bodies.
// A rate limit is shared across workers. Honor Retry-After before the next read.
export async function sourcifyRequest(path: string, body?: string) {
  if (await read(pauseKey)) {
    throw new ConnectError("UNAVAILABLE")
  }
  const url = new URL(`https://sourcify.dev/server/v2/${path}`)
  const response = await boundedRequest(url, "sourcify", body)
  if (response.status === 429 || response.status >= 500) {
    const raw = response.retryAfter ?? ""
    const delay = seconds.test(raw) ? Number(raw) : (Date.parse(raw) - Date.now()) / 1000
    const ttl = Number.isFinite(delay) ? Math.ceil(Math.max(60, delay)) : 60
    await put(pauseKey, true, Math.min(ttl, DAY))
    throw new ConnectError("UNAVAILABLE")
  }
  if (response.status >= 400) {
    return { status: response.status, value: null }
  }
  return { status: response.status, value: JSON.parse(response.text) as unknown }
}
