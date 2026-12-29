import { discovery } from "@/lib/connect/oauth-http"

export const GET = (request: Request) => discovery(request, "resource")
