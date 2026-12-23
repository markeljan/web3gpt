import { guard, json, safeError } from "@/lib/connect/http"
import { runSample } from "@/lib/connect/sample"
import { ConnectError, limit, put, read } from "@/lib/connect/storage"
import { DEFAULT_COMPILER_VERSION } from "@/lib/constants"

export const runtime = "nodejs"
export const maxDuration = 40
export const dynamic = "force-dynamic"
const revision = `counter-v1:${DEFAULT_COMPILER_VERSION}:${process.env.VERCEL_GIT_COMMIT_SHA ?? "dev"}`
const cacheKey = `sample:${revision}`
type Sample = Awaited<ReturnType<typeof runSample>>
let running: Promise<Sample> | undefined

async function evaluate() {
  await limit("sample-workers", "shared", 12, 600)
  const result = await runSample()
  await put(cacheKey, result, 300)
  return result
}

// A fixed, public GET. No arbitrary contract or test data goes through here.
// Collapse simultaneous calls in a process and cache only successful samples.
export async function GET(request: Request) {
  try {
    if (request.body || new URL(request.url).search) {
      throw new ConnectError("INVALID_REQUEST")
    }
    await guard(request, "sample", 30)
    const prior = await read<Sample>(cacheKey)
    if (prior) {
      return json({ ...prior, cached: true })
    }
    running ??= evaluate().finally(() => {
      running = undefined
    })
    return json({ ...(await running), cached: false })
  } catch (error) {
    return safeError(error)
  }
}
