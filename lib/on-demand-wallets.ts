import type { CreateConnectorFn } from "wagmi"

// Wallets such as WalletConnect, MetaMask and Base bring an SDK of more than 130 KB each. On every
// page load wagmi asks every wallet whether it is still connected, which would download them all
// for visitors who never connect one. So a wallet is asked only if it was connected in this
// browser before. The others load when the connect dialog opens.

/** Wallets that answer without a download: browser extensions, and Safe, which loads something only in a frame. */
const ALWAYS_READY = new Set(["injected", "safe"])

/** Where RainbowKit keeps the ids of the wallets that were connected in this browser. */
const CONNECTED_WALLETS = "rk-recent"

/** The wallet that was picked last. On a phone, the page can be gone before the wallet's app has answered. */
const PICKED_WALLET = "picked-wallet"

const wasConnected = (ids: unknown[]) => {
  if (typeof window === "undefined") {
    return false
  }
  try {
    const connected: unknown[] = JSON.parse(localStorage.getItem(CONNECTED_WALLETS) ?? "[]")
    return ids.some((id) => connected.includes(id)) || ids.includes(localStorage.getItem(PICKED_WALLET))
  } catch {
    return false
  }
}

const rememberPicked = (id: string) => {
  try {
    localStorage.setItem(PICKED_WALLET, id)
  } catch {
    // The wallet connects all the same
  }
}

const loaders: (() => Promise<void>)[] = []

/** Gets every wallet ready. The connect dialog needs them from the moment it opens. */
export const loadWallets = async () => {
  await Promise.all(loaders.map((load) => load()))
}

/** Keeps a wallet from downloading its SDK before somebody wants it. */
export const onDemand =
  (createConnector: CreateConnectorFn): CreateConnectorFn =>
  (config) => {
    const connector = createConnector(config)
    if (ALWAYS_READY.has(connector.type)) {
      return connector
    }

    // RainbowKit gives each wallet its own id, because several of them are the same WalletConnect
    // connector. An extension that announces itself goes by its `rdns` instead, and wagmi leaves it
    // out where a connector has the same `rdns`.
    const { id } = { ...connector, ...(connector.rkDetails as { id: string } | undefined) }
    const isExpected = wasConnected([id, connector.rdns].flat())

    let loading: Promise<void> | undefined
    const start = async () => {
      try {
        await connector.setup?.()
        await connector.getProvider()
      } catch {
        // connect() tries again and reports what is wrong
      }
    }
    const load = () => {
      loading ??= start()
      return loading
    }
    loaders.push(load)

    return {
      ...connector,
      async connect(parameters) {
        await load()
        rememberPicked(id)
        return connector.connect(parameters)
      },
      async getProvider(parameters) {
        if (loading || isExpected) {
          await load()
          return connector.getProvider(parameters)
        }
      },
      async setup() {
        if (isExpected) {
          await load()
        }
      },
    }
  }
