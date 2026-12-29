import "server-only"
import { privateRequest } from "@/lib/connect/outbound"
import { ConnectError } from "@/lib/connect/storage"
import { ETHERSCAN_V2_URLS } from "@/lib/etherscan"

export async function explorerRequest(chainId: number, params: URLSearchParams, submit = false): Promise<unknown> {
  const key = process.env.ETHERSCAN_API_KEY
  const url = new URL(ETHERSCAN_V2_URLS[chainId].apiUrl)
  if (!key || url.origin !== "https://api.etherscan.io" || url.searchParams.get("chainid") !== String(chainId)) {
    throw new ConnectError("VERIFY_DISABLED")
  }
  url.searchParams.set("apikey", key)
  if (!submit) {
    for (const [name, value] of params) {
      url.searchParams.set(name, value)
    }
  }
  const body = submit ? params.toString() : undefined
  const raw = await privateRequest(url, "explorer", body)
  try {
    return JSON.parse(raw)
  } catch {
    // eslint-disable-next-line preserve-caught-error -- The explorer response may include the entire source file.
    throw new ConnectError("UNAVAILABLE")
  }
}
