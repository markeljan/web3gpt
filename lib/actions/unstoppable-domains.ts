import "server-only"
import { Resolution } from "@unstoppabledomains/resolution"
import { withTimeout } from "@/lib/with-timeout"

// The resolution library takes no timeout and queries several RPC endpoints.
export const RESOLUTION_TIMEOUT_MS = 15_000

// Server-only: prefer the unprefixed name so the key is never inlined into client bundles.
// NEXT_PUBLIC_INFURA_API_KEY is kept as a fallback for existing deployments.
const INFURA_API_KEY = process.env.INFURA_API_KEY || process.env.NEXT_PUBLIC_INFURA_API_KEY

const resolution = new Resolution({
  sourceConfig: {
    ens: {
      network: "mainnet",
      url: `https://mainnet.infura.io/v3/${INFURA_API_KEY}`,
    },
    uns: {
      locations: {
        Layer1: {
          network: "mainnet",
          url: `https://mainnet.infura.io/v3/${INFURA_API_KEY}`,
        },
        Layer2: {
          network: "polygon-mainnet",
          url: `https://polygon-mainnet.infura.io/v3/${INFURA_API_KEY}`,
        },
      },
    },
    zns: {
      network: "mainnet",
      url: "https://api.zilliqa.com",
    },
  },
})

export const resolveDomain = async (domain: string, ticker = "ETH") => {
  const address = await withTimeout(
    resolution.addr(domain, ticker),
    RESOLUTION_TIMEOUT_MS,
    `Resolving ${domain} timed out. Try again later.`
  )
  return address
}

export const resolveAddress = async (address: string) => {
  const domain = await withTimeout(
    resolution.reverse(address),
    RESOLUTION_TIMEOUT_MS,
    `Resolving ${address} timed out. Try again later.`
  )
  return domain
}
