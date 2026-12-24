import { z } from "zod"
import { decide } from "@/lib/connect/deployments"
import { guard, invalid, json, readJson, safeError } from "@/lib/connect/http"
import { sessionOwner } from "@/lib/connect/oauth-http"

const decision = z.strictObject({
  deploymentId: z.uuid(),
  challenge: z.string().length(43),
  digest: z.string().length(66),
  action: z.enum(["deploy", "verify"]),
  decision: z.enum(["approve", "decline"]),
  sourceSha256: z.string().length(66).optional(),
  dependencyHashes: z.array(z.string().length(66)).max(8).optional(),
  constructorArgsSha256: z.string().length(66).optional(),
})
export const maxDuration = 90
export async function POST(request: Request) {
  try {
    await guard(request, "decision", 30, true)
    if (request.headers.has("authorization")) {
      return invalid()
    }
    const owner = await sessionOwner()
    const input = decision.safeParse(await readJson(request, 2048))
    if (!input.success) {
      return invalid()
    }
    const result = await decide(owner, input.data)
    if ("expiryReason" in result) {
      // Preserve the browser error code while returning the durable status.
      return json({ ...result, code: "STALE_PLAN" }, 400)
    }
    return json(result)
  } catch (error) {
    return safeError(error)
  }
}
