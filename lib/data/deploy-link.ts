import "server-only"
import { z } from "zod"
import { readText } from "@/lib/connect/http"
import { ConnectError } from "@/lib/connect/storage"
import { getIpfsUrl } from "@/lib/utils"

// A contract that somebody wants to deploy from their own wallet. W3GPT Connect
// publishes it on IPFS and the page at /deploy/<cid> reads it back. The gateway only
// serves what W3GPT pinned, but the content is still whatever its author wrote. The
// page shows it as text, and the server compiles the contract again from the source.

export const DEPLOYMENT_FILE = "deployment.json"
const MAX_BYTES = 256 * 1024
const TIMEOUT_MS = 10_000
/** CIDv1 of a folder, in the form Pinata returns. Nothing else becomes part of a URL. */
const folderCid = /^bafybei[a-z2-7]{52}$/u
const scalar = /^(?:address|bool|string|bytes(?:\d{1,2})?|u?int\d{1,3})$/u

const deployment = z.strictObject({
  version: z.literal(1),
  contractName: z
    .string()
    .max(64)
    .regex(/^[a-zA-Z_]\w*$/u),
  chainId: z.number().int().positive(),
  compilerVersion: z.string().max(64),
  parameters: z
    .array(z.strictObject({ name: z.string().max(256), type: z.string().regex(scalar), value: z.string().max(1024) }))
    .max(16),
  sources: z.record(z.string().max(256), z.string()).refine((sources) => Object.keys(sources).length <= 9),
})
export type DeployLink = z.infer<typeof deployment>

export type LoadedDeployLink = { state: "found"; link: DeployLink } | { state: "missing" | "unavailable" }

const parse = (text: string): LoadedDeployLink => {
  try {
    const { success, data } = deployment.safeParse(JSON.parse(text))
    return success && Object.hasOwn(data.sources, `${data.contractName}.sol`)
      ? { link: data, state: "found" }
      : { state: "missing" }
  } catch {
    return { state: "missing" }
  }
}

export async function loadDeployLink(cid: string): Promise<LoadedDeployLink> {
  if (!folderCid.test(cid)) {
    return { state: "missing" }
  }
  try {
    const response = await fetch(`${getIpfsUrl(cid)}/${DEPLOYMENT_FILE}`, {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.ok) {
      return parse(await readText(response, MAX_BYTES))
    }
    // The gateway answers 400 for a CID that can't exist, 403 for content W3GPT never
    // pinned and 404 for a folder without this file. All of them mean that the link is
    // wrong. The rest can be temporary.
    return { state: [400, 403, 404].includes(response.status) ? "missing" : "unavailable" }
  } catch (error) {
    // readText refuses what is too large or not text. Everything else is the network.
    return { state: error instanceof ConnectError ? "missing" : "unavailable" }
  }
}
