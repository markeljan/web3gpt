"use client"

import { useState } from "react"
import { IconGitHub, IconSpinner } from "@/components/icons"
import type { ButtonProps } from "@/components/ui/button"
import { Button } from "@/components/ui/button"
import { signIn } from "@/lib/auth-client"
import { cn } from "@/lib/utils"

type LoginButtonProps = {
  /** Where to land after signing in. A path on this site. */
  callbackURL?: string
  showGithubIcon?: boolean
  text?: string
} & ButtonProps

export function LoginButton({
  callbackURL = "/",
  text = "Login with GitHub",
  showGithubIcon = true,
  className,
  ...props
}: LoginButtonProps) {
  const [isLoading, setIsLoading] = useState(false)
  return (
    <Button
      className={cn(className)}
      disabled={isLoading}
      onClick={() => {
        setIsLoading(true)
        signIn.social({ callbackURL, provider: "github" })
      }}
      variant="outline"
      {...props}
    >
      {showGithubIcon && isLoading ? <IconSpinner className="mr-2 animate-spin" /> : null}
      {showGithubIcon && !isLoading ? <IconGitHub className="mr-2" /> : null}
      {/* eslint-disable-next-line react/jsx-no-leaked-render -- `text` is the button label, a string that is meant to render */}
      {!showGithubIcon && isLoading ? <IconSpinner className="mr-1 animate-spin" /> : text}
    </Button>
  )
}
