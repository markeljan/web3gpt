import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { LoginButton } from "@/components/header/login-button"
import { InfoPage } from "@/components/info-page"
import { getSession } from "@/lib/auth"

export const metadata: Metadata = { robots: { follow: false, index: false }, title: "Sign in" }

type Props = { searchParams: Promise<{ next?: string | string[] }> }

/** Where a sign-in goes on that somebody started inside another app's frame (`signInWithGithub`). */
export default async function SignInPage({ searchParams }: Props) {
  const [{ next }, session] = await Promise.all([searchParams, getSession()])
  if (session) {
    redirect("/")
  }
  return (
    <InfoPage title="Sign in">
      <p>GitHub opens in a moment. If it doesn’t, use the button.</p>
      <div>
        {/* Better Auth refuses a `callbackURL` that leads to another site. */}
        <LoginButton callbackURL={typeof next === "string" ? next : "/"} startNow text="Continue with GitHub" />
      </div>
    </InfoPage>
  )
}
