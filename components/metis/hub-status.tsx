import type { ReactNode } from "react"
import { AddressLink } from "@/components/metis/address-link"
import type { Platform } from "@/lib/agent-hub/platform"

/**
 * Says what state the hub is in when it is not simply live. Before the hub is
 * deployed its address is already known, so the page can show where it will be
 * instead of a row of zeros.
 */
export function HubStatus({ platform }: { platform: Platform }) {
  const { chain, hub, status } = platform
  if (status === "live") {
    return null
  }

  const message: ReactNode =
    status === "not-deployed" ? (
      <>
        The hub contract is not on {chain.name} yet. It will live at <AddressLink address={hub.address} chain={chain} />
        , an address fixed in advance. Until it is deployed, launches are ordinary deployments and nothing is recorded
        here.
      </>
    ) : (
      <>{chain.name} could not be reached just now, so the numbers on this page are missing. Reload in a moment.</>
    )

  return (
    <p
      className="border-mf-line bg-mf-surface text-mf-ink max-w-prose rounded-md border-l-4 border-l-(--mf-signal-fill) px-4 py-3 text-sm leading-relaxed"
      role="status"
    >
      {message}
    </p>
  )
}
