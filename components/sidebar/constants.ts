import { BookText, Code, MessagesSquare, Plug, Rocket } from "lucide-react"
import { PLATFORM_URL } from "@/lib/agent-hub/platform-site"

export type NavigationItem = {
  name: string
  href: string
  icon: React.ComponentType<{ className?: string }>
  external?: boolean
  badge?: string
}

export const NAVIGATION_ITEMS: NavigationItem[] = [
  {
    href: "/",
    icon: MessagesSquare,
    name: "Chat",
  },
  {
    href: "/contracts",
    icon: Code,
    name: "Contracts",
  },
  {
    href: "/connect",
    icon: Plug,
    name: "Connect AI",
  },
  {
    // The agents platform is its own site (lib/agent-hub/platform-site.ts).
    external: true,
    href: PLATFORM_URL,
    icon: Rocket,
    name: "Metis agents",
  },
  {
    external: true,
    href: "https://docs.w3gpt.ai",
    icon: BookText,
    name: "Docs",
  },
]

/**
 * Whether `item` is the page being shown. A section stays marked on the pages
 * under it; Chat is only the home page, and an external link is never marked.
 */
export const isNavigationItemActive = (item: NavigationItem, pathname: string): boolean =>
  !item.external && (pathname === item.href || (item.href !== "/" && pathname.startsWith(`${item.href}/`)))
