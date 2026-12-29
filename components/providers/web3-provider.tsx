"use client"

import type { Theme } from "@rainbow-me/rainbowkit"
import { darkTheme, lightTheme, RainbowKitProvider, useConnectModal } from "@rainbow-me/rainbowkit"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@rainbow-me/rainbowkit/styles.css"
import { useTheme } from "next-themes"
import { usePathname } from "next/navigation"
import { useEffect, useMemo, useState } from "react"
import { cookieToInitialState, WagmiProvider } from "wagmi"
import { loadWallets } from "@/lib/on-demand-wallets"
import { wagmiConfig } from "@/lib/wagmi-config"

/** Gets the wallets ready while the visitor chooses one. */
function LoadWalletsWithDialog() {
  const { connectModalOpen } = useConnectModal()

  useEffect(() => {
    if (connectModalOpen) {
      loadWallets()
    }
  }, [connectModalOpen])

  return null
}

export function Web3Provider({
  children,
  cookiesValue,
}: {
  children: React.ReactNode
  cookiesValue?: string | undefined
}) {
  const pathname = usePathname()
  const [queryClient] = useState(() => new QueryClient())
  const [rainbowKitTheme, setRainbowKitTheme] = useState<Theme | undefined>(undefined)
  const { theme } = useTheme()
  const initialState = useMemo(() => cookieToInitialState(wagmiConfig, cookiesValue), [cookiesValue])

  useEffect(() => {
    const getRainbowKitTheme = () => {
      switch (theme) {
        case "system":
          return {
            darkMode: darkTheme({
              accentColor: "#21C55E",
              accentColorForeground: "black",
            }),
            lightMode: lightTheme({
              accentColor: "#21C55E",
              accentColorForeground: "white",
            }),
          }
        case "dark":
          return darkTheme({
            accentColor: "#21C55E",
            accentColorForeground: "black",
          })
        default:
          return lightTheme({
            accentColor: "#21C55E",
            accentColorForeground: "white",
          })
      }
    }
    setRainbowKitTheme(getRainbowKitTheme())
  }, [theme])

  return (
    <WagmiProvider config={wagmiConfig} initialState={initialState} reconnectOnMount={pathname !== "/connect"}>
      <QueryClientProvider client={queryClient}>
        <RainbowKitProvider
          appInfo={{
            appName: "Web3GPT",
            disclaimer: ({ Text, Link }) => (
              <Text>
                Web3GPT is an experimental AI tool. Beware of the{" "}
                <Link href="https://docs.soliditylang.org/en/latest/security-considerations.html">risks</Link>{" "}
                associated with deploying smart contracts.
              </Text>
            ),
            learnMoreUrl: "https://x.com/w3gptai",
          }}
          theme={rainbowKitTheme}
        >
          <LoadWalletsWithDialog />
          {children}
        </RainbowKitProvider>
      </QueryClientProvider>
    </WagmiProvider>
  )
}
