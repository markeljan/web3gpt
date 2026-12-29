import { oauthPost } from "@/lib/connect/oauth-http"

export const POST = (request: Request) => oauthPost(request, "register")
