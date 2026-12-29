import { afterAll, beforeEach, expect, test } from "bun:test"
import { mainnet } from "viem/chains"
import type { CreateConnectorFn } from "wagmi"
import { createConfig, http } from "wagmi"
import { connect, reconnect } from "wagmi/actions"
import { loadWallets, onDemand } from "@/lib/on-demand-wallets"

const CONNECTION = { accounts: ["0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"], chainId: mainnet.id }

/** A connected wallet, as RainbowKit sets them up. It writes down what it is asked. */
const createWallet = (id: string, details: Record<string, unknown> = {}) => {
  const asked: string[] = []
  const answer = (question: string, value?: unknown) => () => {
    asked.push(question)
    return Promise.resolve(value)
  }
  const connector = {
    connect: answer("connect", CONNECTION),
    getProvider: answer("getProvider", {}),
    id: "walletConnect",
    isAuthorized: answer("isAuthorized", true),
    name: id,
    rkDetails: { id },
    setup: answer("setup"),
    type: "walletConnect",
    ...details,
  }
  return { asked, create: (() => connector) as unknown as CreateConnectorFn }
}

/** Opens the page: sets the wallets up, and lets wagmi look for the one that is still connected. */
const visit = async (...wallets: ReturnType<typeof createWallet>[]) => {
  const config = createConfig({
    chains: [mainnet],
    connectors: wallets.map(({ create }) => onDemand(create)),
    storage: null,
    transports: { [mainnet.id]: http("http://127.0.0.1:1") },
  })
  await reconnect(config)
  return config
}

const pick = (config: Awaited<ReturnType<typeof visit>>) => {
  const [connector] = config.connectors
  if (!connector) {
    throw new Error("No wallet to pick")
  }
  return connect(config, { connector })
}

const offline = () => Promise.reject(new Error("offline"))

const blocked = () => {
  throw new Error("blocked")
}

const stored = new Map<string, string>()
const before = ["localStorage", "window"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)

const setGlobals = (values: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, value, writable: true })
  }
}

beforeEach(() => {
  stored.clear()
  setGlobals({
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      removeItem: (key: string) => stored.delete(key),
      setItem: (key: string, value: string) => stored.set(key, value),
    },
    window: globalThis,
  })
})

afterAll(() => {
  for (const [key, descriptor] of before) {
    Reflect.deleteProperty(globalThis, key)
    if (descriptor) {
      Object.defineProperty(globalThis, key, descriptor)
    }
  }
})

test("a visitor who never connected a wallet downloads none", async () => {
  const [rainbow, base] = [createWallet("rainbow"), createWallet("base", { id: "baseAccount", type: "baseAccount" })]
  const { state } = await visit(rainbow, base)

  expect(state.status).toBe("disconnected")
  expect([rainbow.asked, base.asked]).toEqual([[], []])
})

test("a wallet that was connected in this browser stays connected, and only that one is downloaded", async () => {
  stored.set("rk-recent", '["rainbow"]')
  const [metaMask, rainbow] = [createWallet("metaMask"), createWallet("rainbow")]
  const { state } = await visit(metaMask, rainbow)

  expect(state.status).toBe("connected")
  expect([...state.connections.values()].map(({ connector }) => connector.name)).toEqual(["rainbow"])
  expect(metaMask.asked).toEqual([])
})

test("an extension that was connected by its own name is found behind the wallet that took its place", async () => {
  stored.set("rk-recent", '["io.metamask"]')
  const { state } = await visit(createWallet("metaMask", { rdns: ["io.metamask", "io.metamask.mobile"] }))

  expect(state.status).toBe("connected")
})

test("the connect dialog gets every wallet ready, once", async () => {
  const wallet = createWallet("rainbow")
  await visit(wallet)
  await Promise.all([loadWallets(), loadWallets()])

  expect(wallet.asked).toEqual(["setup", "getProvider"])
})

test("a wallet that is picked without the dialog gets ready first", async () => {
  const wallet = createWallet("rainbow")
  await pick(await visit(wallet))

  expect(wallet.asked).toEqual(["setup", "getProvider", "connect"])
})

// On a phone, the browser may drop the page while the visitor is in the wallet's app.
test("a wallet is remembered as soon as it is picked", async () => {
  const answer = Promise.withResolvers<typeof CONNECTION>()
  const connecting = pick(await visit(createWallet("rainbow", { connect: () => answer.promise })))
  await Bun.sleep(1)

  expect((await visit(createWallet("rainbow"))).state.status).toBe("connected")
  answer.resolve(CONNECTION)
  await connecting
})

test.each(["injected", "safe"])("a wallet of the type %s is asked on every visit", async (type) => {
  const { state } = await visit(createWallet("extension", { type }))

  expect(state.status).toBe("connected")
})

test("a wallet that can't be downloaded says so when it is picked", async () => {
  const config = await visit(createWallet("rainbow", { connect: offline, getProvider: offline, setup: offline }))

  await loadWallets()
  await expect(pick(config)).rejects.toThrow("offline")
})

test("a browser that blocks its storage can connect", async () => {
  setGlobals({ localStorage: { getItem: blocked, setItem: blocked } })
  const config = await visit(createWallet("rainbow"))

  await pick(config)
  expect(config.state.status).toBe("connected")
})

test("the server downloads nothing", async () => {
  stored.set("rk-recent", '["rainbow"]')
  setGlobals({ window: undefined })
  const wallet = createWallet("rainbow")
  await visit(wallet)

  expect(wallet.asked).toEqual([])
})

// If this fails after an update, visitors with a connected wallet would find themselves disconnected.
test("RainbowKit still keeps the list of connected wallets where we look for it", async () => {
  const rainbowKit = await Bun.file(Bun.resolveSync("@rainbow-me/rainbowkit", import.meta.dir)).text()

  expect(rainbowKit).toContain('"rk-recent"')
})
