import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { prefersMarkdown } from "@/lib/accept"
import { isUnknownPage } from "@/lib/not-found-markdown"
import { getSite, toPlatformRoute } from "@/lib/site"

// Two jobs, both decided from the request alone.
//
// 1. Which site: on metis.fun every page is a page of the Metis agents
//    platform, so `/agents` is served by `/metis/agents`. The API, Next
//    internals and public files are shared and never rewritten (see `config`).
//
// 2. Content negotiation for agents, only when they send `Accept: text/markdown`:
//    - the Web3GPT homepage returns the markdown guide instead of the HTML app;
//    - GET and HEAD for a path with no page use the markdown 404 handler.
//    Both carry `Vary: Accept` so a cache never serves them to a browser. The HTML
//    variant needs nothing: it is `no-store` (the layout is dynamic), and Next
//    overwrites Vary on app pages anyway.
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  const site = getSite(request.headers.get("host"))
  const route = site === "metis" ? toPlatformRoute(pathname) : pathname

  if (prefersMarkdown(request.headers.get("accept"))) {
    if (site === "w3gpt" && pathname === "/") {
      const response = NextResponse.rewrite(new URL("/skill.md", request.url))
      response.headers.set("Vary", "Accept")
      return response
    }
    if ((request.method === "GET" || request.method === "HEAD") && isUnknownPage(route)) {
      const target = new URL("/api/not-found", request.url)
      const response = NextResponse.rewrite(target)
      response.headers.set("Vary", "Accept")
      return response
    }
  }

  if (route !== pathname) {
    const target = request.nextUrl.clone()
    target.pathname = route
    return NextResponse.rewrite(target)
  }
  return NextResponse.next()
}

// Skip the API, Next internals and anything with a file extension (public files).
export const config = {
  matcher: ["/", "/((?!api/|_next/|.*\\..*).+)"],
}
