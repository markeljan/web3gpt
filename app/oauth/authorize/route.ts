import type { NextRequest } from "next/server"
import { safeError } from "@/lib/connect/http"
import { consentCookie } from "@/lib/connect/oauth"
import { consent, start } from "@/lib/connect/oauth-http"

export const GET = start
export function POST(request: NextRequest) {
  try {
    return consent(request, request.cookies.get(consentCookie())?.value)
  } catch (error) {
    return safeError(error)
  }
}
