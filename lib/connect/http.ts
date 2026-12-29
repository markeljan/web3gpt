import "server-only"
import { ConnectError, failure, limit, origin } from "@/lib/connect/storage"
import { getClientIp } from "@/lib/rate-limit"

export const privateHeaders = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
}
export function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { ...privateHeaders, ...headers } })
}

export function safeError(error: unknown) {
  const result = failure(error)
  const statuses: Partial<Record<typeof result.code, number>> = {
    NOT_CONFIGURED: 503,
    UNAVAILABLE: 503,
    AMBIGUOUS: 503,
    FORBIDDEN: 403,
    UNAUTHORIZED: 401,
    TOO_LARGE: 413,
    RATE_LIMITED: 429,
    NOT_FOUND: 404,
    REQUEST_CONFLICT: 409,
    ALREADY_USED: 409,
  }
  return json(result, statuses[result.code] ?? 400, result.code === "RATE_LIMITED" ? { "Retry-After": "600" } : {})
}

export async function guard(request: Request, bucket: string, max: number, browser = false) {
  const expected = origin()
  const from = request.headers.get("origin")
  if ((browser || from !== null) && from !== expected) {
    throw new ConnectError("FORBIDDEN")
  }
  await limit(bucket, getClientIp(request.headers), max)
}

export async function readText(source: Request | Response, maximum: number) {
  if (Number(source.headers.get("content-length")) > maximum) {
    throw new ConnectError("TOO_LARGE")
  }
  const reader = source.body?.getReader()
  if (!reader) {
    return invalid()
  }
  const chunks: Uint8Array[] = []
  let size = 0
  /* eslint-disable no-await-in-loop -- enforce the byte limit before accepting the next chunk. */
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) {
      break
    }
    size += chunk.value.length
    if (size > maximum) {
      await reader.cancel()
      throw new ConnectError("TOO_LARGE")
    }
    chunks.push(chunk.value)
  }
  /* eslint-enable no-await-in-loop */
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))
  } catch {
    return invalid()
  }
}

export async function readJson(request: Request, max = 8192): Promise<unknown> {
  if (request.headers.get("content-type")?.split(";")[0].trim() !== "application/json") {
    return invalid()
  }
  const raw = await readText(request, max)
  try {
    return JSON.parse(raw)
  } catch {
    return invalid()
  }
}

export function invalid(): never {
  throw new ConnectError("INVALID_REQUEST")
}
