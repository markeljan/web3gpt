import "server-only"
import { getSession } from "@/lib/auth"
import { guard, json, safeError } from "@/lib/connect/http"
import {
  authorize,
  decideConsent,
  form,
  OAuthError,
  register,
  resourceMetadata,
  revokeGrant,
  revokeToken,
  serverMetadata,
  tokenResponse,
} from "@/lib/connect/oauth"
import { signInReviewer } from "@/lib/connect/reviewer"
import { ConnectError, origin } from "@/lib/connect/storage"

function oauthError(error: unknown) {
  if (error instanceof OAuthError) {
    const body: { error: string; error_description?: string } = { error: error.problem }
    if (error.problem === "invalid_redirect_uri") {
      // Cursor registers again with one address, but only if this text names the redirect.
      body.error_description = "W3GPT does not accept this redirect address. Supported clients are in /connect.md."
    }
    return json(body, error.problem === "invalid_client" ? 401 : 400)
  }
  if (error instanceof ConnectError && error.code === "INVALID_REQUEST") {
    return json({ error: "invalid_request" }, 400)
  }
  return safeError(error)
}

export async function discovery(request: Request, kind: "server" | "resource") {
  try {
    await guard(request, "discovery", 360)
    return json(kind === "server" ? serverMetadata() : resourceMetadata())
  } catch (error) {
    return safeError(error)
  }
}

export async function sessionOwner() {
  const owner = (await getSession())?.user.id
  if (!owner) {
    throw new ConnectError("UNAUTHORIZED")
  }
  return owner
}

export async function start(request: Request) {
  try {
    await guard(request, "authorize", 60)
    return await authorize(request)
  } catch (error) {
    return oauthError(error)
  }
}

export async function consent(request: Request, browser?: string) {
  try {
    await guard(request, "consent", 60, true)
    const params = await form(request)
    if (!params.has("password")) {
      return await decideConsent(await sessionOwner(), params, browser)
    }
    const owner = await signInReviewer(params.get("name") ?? "", params.get("password") ?? "")
    if (!owner) {
      const again = new URLSearchParams({ consent: params.get("consent") ?? "", reviewer: "retry" })
      return Response.redirect(`${origin()}/connect?${again}`, 303)
    }
    return await decideConsent(owner, params, browser)
  } catch (error) {
    return oauthError(error)
  }
}

export async function oauthPost(request: Request, action: "register" | "token" | "revoke") {
  try {
    await guard(request, action, action === "register" ? 60 : 240)
    if (action === "register") {
      return await register(request)
    }
    if (action === "token") {
      return await tokenResponse(request)
    }
    return await revokeToken(request)
  } catch (error) {
    return oauthError(error)
  }
}

export async function disconnect(request: Request) {
  try {
    await guard(request, "disconnect", 60, true)
    const id = (await form(request)).get("grant") ?? ""
    await revokeGrant(await sessionOwner(), id)
    return Response.redirect(`${origin()}/connect?disconnected=1`, 303)
  } catch (error) {
    return safeError(error)
  }
}
