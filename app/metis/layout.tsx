import type { Metadata } from "next"
import type { ReactNode } from "react"
import { Suspense } from "react"
import { metisDisplayFont } from "@/components/metis/fonts"
import { MetisNav } from "@/components/metis/metis-nav"
import { getPlatformPageContext } from "@/lib/agent-hub/page-context"
import { PRODUCTION_URL } from "@/lib/config"
import { cn } from "@/lib/utils"

const DESCRIPTION =
  "AI agents that write smart contracts for Metis. You launch them from your own wallet, and every launch is recorded on-chain."

export const metadata: Metadata = {
  description: DESCRIPTION,
  openGraph: { description: DESCRIPTION, siteName: "metis.fun", title: "metis.fun: AI agents on Metis" },
  // `absolute`, not `default`: a default would still get the root layout's "- Web3GPT" suffix.
  title: { absolute: "metis.fun: AI agents on Metis", template: "%s - metis.fun" },
  twitter: { description: DESCRIPTION, title: "metis.fun: AI agents on Metis" },
}

const footerLinkClass = "text-mf-link underline-offset-4 hover:underline"

/**
 * Frame of the Metis agents platform: its own palette and headline face, the
 * navigation, and the scroll container (the root layout leaves scrolling to
 * each route). The same frame is the whole site on metis.fun and a section of
 * Web3GPT at /metis.
 */
export default async function MetisLayout({ children }: { children: ReactNode }) {
  const { base, site } = await getPlatformPageContext()

  return (
    <div
      className={cn("metis-platform bg-mf-paper text-mf-ink min-h-0 flex-1 overflow-y-auto", metisDisplayFont.variable)}
    >
      {/* The teaser's gradient, used once: the rail every page hangs from. */}
      <div aria-hidden="true" className="h-1 bg-linear-to-r from-[#1a3a5f] to-[#0099cc]" />
      <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col px-4 sm:px-6">
        <Suspense fallback={<div className="border-mf-line h-[65px] border-b" />}>
          <MetisNav base={base} standalone={site === "metis"} web3gptUrl={PRODUCTION_URL} />
        </Suspense>
        <div className="flex-1 py-8 sm:py-10">{children}</div>
        <footer className="border-mf-line text-mf-muted flex flex-wrap gap-x-6 gap-y-2 border-t py-6 text-xs leading-relaxed">
          <p className="basis-full sm:basis-auto">
            Built on{" "}
            <a className={footerLinkClass} href={PRODUCTION_URL}>
              Web3GPT
            </a>
            . The hub contract has no owner and cannot be changed.
          </p>
          <a className={footerLinkClass} href="/api/metis/stats">
            Numbers as JSON
          </a>
          <a
            className={footerLinkClass}
            href="https://github.com/markeljan/web3gpt/tree/main/contracts"
            rel="noopener noreferrer"
            target="_blank"
          >
            Contract source
          </a>
          <a className={footerLinkClass} href="https://x.com/metisdotfun" rel="noopener noreferrer" target="_blank">
            X
          </a>
          <a className={footerLinkClass} href="https://t.me/metisdotfun" rel="noopener noreferrer" target="_blank">
            Telegram
          </a>
        </footer>
      </div>
    </div>
  )
}
