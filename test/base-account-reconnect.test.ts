import { beforeEach, expect, mock, test } from "bun:test"
import { base } from "viem/chains"
import { createConfig, http } from "wagmi"
import { connect, reconnect } from "wagmi/actions"
import { baseAccount } from "wagmi/connectors"

const ACCOUNT = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"

/** What Base's SDK answers for a connected visitor. It opens a window for `wallet_connect`. */
const ANSWERS: Record<string, unknown> = {
  eth_accounts: [ACCOUNT],
  eth_chainId: "0x2105",
  wallet_connect: { accounts: [{ address: ACCOUNT }], chainIds: ["0x2105"] },
}

const asked: string[] = []

mock.module("@base-org/account", () => ({
  createBaseAccountSDK: () => ({
    getProvider: () => ({
      on: () => undefined,
      request: ({ method }: { method: string }) => {
        asked.push(method)
        return Promise.resolve(ANSWERS[method])
      },
    }),
  }),
}))

const createBaseConfig = () =>
  createConfig({
    chains: [base],
    connectors: [baseAccount()],
    storage: null,
    transports: { [base.id]: http("http://127.0.0.1:1") },
  })

beforeEach(() => {
  asked.length = 0
})

// wagmi 2 does this only with our patch. If this fails after an update of wagmi 2, make the patch for the new version.
test("a visitor who connected Base before stays connected, without Base's window", async () => {
  const config = createBaseConfig()
  const [connection] = await reconnect(config)

  expect(connection?.accounts).toEqual([ACCOUNT])
  expect(connection?.chainId).toBe(base.id)
  expect(asked).not.toContain("wallet_connect")
})

test("connecting Base opens its window", async () => {
  const { accounts } = await connect(createBaseConfig(), { connector: baseAccount() })

  expect(accounts).toEqual([ACCOUNT])
  expect(asked).toContain("wallet_connect")
})
