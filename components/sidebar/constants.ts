import { BookText, Code, MessagesSquare, Rocket } from "lucide-react"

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
    href: "/metis",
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
 * Whether `item` is the page being shown. A section with pages under it
 * (Metis agents) stays marked on all of them; Chat is only the home page.
 */
export const isNavigationItemActive = (item: NavigationItem, pathname: string): boolean =>
  !item.external && (pathname === item.href || (item.href !== "/" && pathname.startsWith(`${item.href}/`)))
