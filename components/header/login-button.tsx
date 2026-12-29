"use client"

import { useEffect, useEffectEvent, useState } from "react"
import { IconGitHub, IconSpinner } from "@/components/icons"
import type { ButtonProps } from "@/components/ui/button"
import { Button } from "@/components/ui/button"
import { canShowGithub, signInWithGithub } from "@/lib/github-sign-in"
import { cn } from "@/lib/utils"

type LoginButtonProps = {
  /** Where to land after signing in. A path on this site. */
  callbackURL?: string
  showGithubIcon?: boolean
  /** Starts the sign-in without a click, for people who already asked for it. */
  startNow?: boolean
  text?: string
} & ButtonProps

export function LoginButton({
  callbackURL = "/",
  text = "Login with GitHub",
  showGithubIcon = true,
  startNow = false,
  className,
  ...props
}: LoginButtonProps) {
  const [isLoading, setIsLoading] = useState(false)

  const start = async () => {
    setIsLoading(true)
    setIsLoading(await signInWithGithub(callbackURL).catch(() => false))
  }

  const startOnArrival = useEffectEvent(start)
  useEffect(() => {
    // From a frame it needs a new tab, which a browser opens only after a click.
    if (startNow && canShowGithub()) {
      void startOnArrival()
    }
  }, [startNow])

  return (
    <Button className={cn(className)} disabled={isLoading} onClick={start} variant="outline" {...props}>
      {showGithubIcon && isLoading ? <IconSpinner className="mr-2 animate-spin" /> : null}
      {showGithubIcon && !isLoading ? <IconGitHub className="mr-2" /> : null}
      {/* eslint-disable-next-line react/jsx-no-leaked-render -- `text` is the button label, a string that is meant to render */}
      {!showGithubIcon && isLoading ? <IconSpinner className="mr-1 animate-spin" /> : text}
    </Button>
  )
}
