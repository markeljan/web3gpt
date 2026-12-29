"use client"

import { useEffect } from "react"

/**
 * The first check the Farcaster SDK makes itself: a Mini App runs in a frame or
 * in a web view. Anywhere else no Farcaster client can be listening.
 */
const canBeMiniApp = () => window !== window.parent || "ReactNativeWebView" in window

/** Tells the Farcaster client that the app is ready, so it takes its splash screen away. */
const announceReady = async () => {
  const { sdk } = await import("@farcaster/miniapp-sdk")
  // wagmi asks wallets to announce themselves once, when the page starts. The SDK
  // passes that question on to the Farcaster wallet, but was not loaded yet, so ask again.
  window.dispatchEvent(new CustomEvent("eip6963:requestProvider"))
  await sdk.actions.ready()
}

/** Loads the Farcaster SDK where it can do something, so other visitors don't download it. */
export const MiniAppInitializer = (): React.ReactNode => {
  useEffect(() => {
    if (!canBeMiniApp()) {
      return
    }
    announceReady().catch(() => {
      console.warn("Farcaster host readiness could not be confirmed")
    })
  }, [])

  return null
}
