import { z } from "zod"
import { broadcastWallet } from "@/lib/connect/deployments"
import { guard, invalid, json, readJson, safeError } from "@/lib/connect/http"
import { sessionOwner } from "@/lib/connect/oauth-http"

const signed = z.strictObject({
  deploymentId: z.uuid(),
  challenge: z.string().length(43),
  digest: z.string().length(66),
  signedTransaction: z
    .string()
    .min(136)
    .max(99_500)
    .regex(/^0x02[0-9a-fA-F]+$/u),
})

export const maxDuration = 90
export async function POST(request: Request) {
  try {
    await guard(request, "wallet-send", 12, true)
    if (request.headers.has("authorization")) {
      return invalid()
    }
    const owner = await sessionOwner()
    const body = signed.safeParse(await readJson(request, 100_000))
    if (!body.success) {
      return invalid()
    }
    return json(await broadcastWallet(owner, body.data))
  } catch (error) {
    return safeError(error)
  }
}
