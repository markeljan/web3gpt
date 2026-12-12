"use client"

import Link from "next/link"
import { usePathname, useSearchParams } from "next/navigation"
import { metis, metisSepolia } from "viem/chains"
import { ConnectButton } from "@/components/connect-button"
import { AGENT_PLATFORM_CHAIN_ID } from "@/lib/agent-hub/config"
import { platformHref } from "@/lib/agent-hub/format"
import { cn } from "@/lib/utils"

const SECTIONS = [
  { name: "Overview", path: "" },
  { name: "Agents", path: "/agents" },
  { name: "Launches", path: "/launches" },
  { name: "Publish an agent", path: "/create" },
]

const CHAINS = [
  { id: metis.id, name: "Andromeda" },
  { id: metisSepolia.id, name: "Sepolia testnet" },
]

/**
 * The platform's navigation. `base` is "" on metis.fun and "/metis" on Web3GPT;
 * `standalone` is metis.fun, where there is no Web3GPT header, so this bar also
 * carries the wallet button. The chain picked in the address bar is kept on
 * every link.
 */
export function MetisNav({ base, standalone, web3gptUrl }: { base: string; standalone: boolean; web3gptUrl: string }) {
  const pathname = usePathname()
  const requested = Number(useSearchParams().get("chain"))
  const chainId = CHAINS.some((chain) => chain.id === requested) ? requested : AGENT_PLATFORM_CHAIN_ID
  const href = (path: string, chain = chainId) => platformHref(base, path, chain, AGENT_PLATFORM_CHAIN_ID)
  const current = pathname === "/" ? "" : pathname.slice(base.length)
  const isActive = (path: string) => (path === "" ? current === "" : current === path || current.startsWith(`${path}/`))

  return (
    <header className="border-mf-line flex flex-wrap items-center gap-x-6 gap-y-3 border-b py-4">
      <Link className="font-display text-mf-ink text-xl font-bold tracking-tight" href={href("")}>
        metis.fun
      </Link>
      <nav aria-label="Metis agents platform" className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        {SECTIONS.map((section) => (
          <Link
            aria-current={isActive(section.path) ? "page" : undefined}
            className={cn(
              "text-mf-muted hover:text-mf-ink border-b-2 border-transparent pb-0.5 transition-colors",
              isActive(section.path) && "border-mf-blue text-mf-ink font-medium"
            )}
            href={href(section.path)}
            key={section.name}
          >
            {section.name}
          </Link>
        ))}
      </nav>
      <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <nav aria-label="Network" className="border-mf-line flex overflow-hidden rounded-md border">
          {CHAINS.map((chain) => (
            <Link
              aria-current={chain.id === chainId ? "true" : undefined}
              className={cn(
                "px-2.5 py-1 text-xs transition-colors",
                chain.id === chainId ? "bg-mf-deep text-mf-on-deep" : "text-mf-muted hover:text-mf-ink"
              )}
              href={href(current, chain.id)}
              key={chain.id}
            >
              {chain.name}
            </Link>
          ))}
        </nav>
        {standalone ? (
          <>
            <a className="text-mf-muted hover:text-mf-ink underline-offset-4 hover:underline" href={web3gptUrl}>
              Web3GPT
            </a>
            <ConnectButton />
          </>
        ) : null}
      </div>
    </header>
  )
}
