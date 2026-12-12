import type { Address } from "viem"
import { shortAddress } from "@/lib/agent-hub/format"
import type { ChainWithIcon } from "@/lib/types"
import { cn, getExplorerUrl } from "@/lib/utils"

/** A shortened address that opens on the chain's explorer. Monospace, because it is data to compare and copy. */
export function AddressLink({
  address,
  chain,
  className,
}: {
  address: Address
  chain: ChainWithIcon
  className?: string
}) {
  return (
    <a
      className={cn("text-mf-link font-mono text-[0.92em] underline-offset-4 hover:underline", className)}
      href={getExplorerUrl({ hash: address, type: "address", viemChain: chain })}
      rel="noopener noreferrer"
      target="_blank"
      title={address}
    >
      {shortAddress(address)}
    </a>
  )
}
