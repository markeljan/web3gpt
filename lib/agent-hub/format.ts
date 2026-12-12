import { formatEther } from "viem"

// Display helpers for the platform pages. No server or browser dependencies.

const ADDRESS_HEAD = 6
const ADDRESS_TAIL = 4
const MAX_DECIMALS = 4
const TRAILING_ZEROS_REGEX = /\.?0+$/u

/** `0x1234…abcd`. */
export const shortAddress = (address: string): string =>
  address.length > ADDRESS_HEAD + ADDRESS_TAIL
    ? `${address.slice(0, ADDRESS_HEAD)}…${address.slice(-ADDRESS_TAIL)}`
    : address

/** Wei as a short decimal amount, e.g. "0.05" or "1,204.5". Dust shows as "<0.0001". */
export const formatAmount = (wei: string | bigint): string => {
  const value = BigInt(wei)
  if (value === 0n) {
    return "0"
  }
  const [whole, fraction = ""] = formatEther(value).split(".")
  const shown = `${whole}.${fraction.slice(0, MAX_DECIMALS)}`.replace(TRAILING_ZEROS_REGEX, "")
  if (shown === "0" || shown === "") {
    return `<0.${"0".repeat(MAX_DECIMALS - 1)}1`
  }
  const [shownWhole, shownFraction] = shown.split(".")
  const grouped = BigInt(shownWhole).toLocaleString("en-US")
  return shownFraction ? `${grouped}.${shownFraction}` : grouped
}

type Unit = [limit: number, seconds: number, name: string]
const YEARS: Unit = [Number.POSITIVE_INFINITY, 31_536_000, "year"]
const UNITS: Unit[] = [
  [60, 1, "second"],
  [3600, 60, "minute"],
  [86_400, 3600, "hour"],
  [2_592_000, 86_400, "day"],
  [31_536_000, 2_592_000, "month"],
  YEARS,
]

/** "3 hours ago" for a timestamp in seconds. */
export const timeAgo = (timestampSeconds: number, nowMs = Date.now()): string => {
  const elapsed = Math.max(0, Math.floor(nowMs / 1000) - timestampSeconds)
  if (elapsed < 10) {
    return "just now"
  }
  const [, seconds, name] = UNITS.find(([limit]) => elapsed < limit) ?? YEARS
  const count = Math.floor(elapsed / seconds)
  return `${count} ${name}${count === 1 ? "" : "s"} ago`
}

/** Platform link for a chain: the default chain needs no query, any other is named in it. */
export const platformHref = (base: string, path: string, chainId: number, defaultChainId: number): string => {
  const href = `${base}${path}` || "/"
  return chainId === defaultChainId ? href : `${href}?chain=${chainId}`
}
