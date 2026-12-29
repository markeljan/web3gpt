import { toast } from "sonner"
import { signIn } from "@/lib/auth-client"

/** GitHub refuses to be shown in a frame. */
export const canShowGithub = () => window === window.parent

/**
 * Starts the sign-in, and says whether this page is about to be left for GitHub.
 *
 * In a frame of another site, such as Farcaster on the web, it goes on in a new browser tab. The person is
 * signed in there and not in the frame, because browsers don't send the session cookie from such a frame.
 */
export const signInWithGithub = async (callbackURL = "/"): Promise<boolean> => {
  if (canShowGithub()) {
    const { error } = await signIn.social({ callbackURL, provider: "github" })
    if (error) {
      toast.error("GitHub sign-in didn’t start. Try again in a moment.")
    }
    return !error
  }

  const url = `${window.location.origin}/sign-in?${new URLSearchParams({ next: callbackURL })}`
  const { sdk } = await import("@farcaster/miniapp-sdk")
  if (await sdk.isInMiniApp()) {
    await sdk.actions.openUrl(url)
  } else {
    window.open(url, "_blank", "noopener")
  }
  toast.info("Sign in on the new tab", {
    description: "GitHub doesn’t open inside another app. Use Web3GPT on that tab to stay signed in.",
    duration: 8000,
  })
  return false
}
