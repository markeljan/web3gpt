"use client"

import { ShieldCheck } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import type { ReactNode } from "react"
import { ConnectButton } from "@/components/connect-button"
import { W3GPTLogo } from "@/components/header/logo"
import { MetisTeaser } from "@/components/metis-teaser"

export function HeaderContent({ children }: { children: ReactNode }) {
  // A W3GPT account authorizes the connector, and W3GPT's wallet deploys. A wallet
  // button here would suggest that people need one of their own.
  if (usePathname() === "/connect") {
    return (
      <div className="flex flex-1 items-center justify-between gap-3">
        <W3GPTLogo className="lg:hidden" />
        <Link className="hidden text-sm font-medium lg:block" href="/connect">
          AI connections
        </Link>
        <Link
          className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 text-sm"
          href="/connect#permissions"
        >
          <ShieldCheck aria-hidden className="size-4" /> Permissions
        </Link>
      </div>
    )
  }
  return (
    <>
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {children}
        <a
          className="text-muted-foreground hover:text-foreground truncate text-[11px] underline-offset-4 transition-colors hover:underline sm:text-xs"
          href="/skill.md"
          rel="noreferrer"
          target="_blank"
        >
          Agents: install our skill.md
        </a>
      </div>
      <div className="flex items-center justify-end space-x-2">
        <MetisTeaser />
        <ConnectButton />
      </div>
    </>
  )
}
