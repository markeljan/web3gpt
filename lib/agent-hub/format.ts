// Small display helpers. No server or browser dependencies.

const ADDRESS_HEAD = 6
const ADDRESS_TAIL = 4

/** `0x1234…abcd`. */
export const shortAddress = (address: string): string =>
  address.length > ADDRESS_HEAD + ADDRESS_TAIL
    ? `${address.slice(0, ADDRESS_HEAD)}…${address.slice(-ADDRESS_TAIL)}`
    : address

/** Platform link for a chain: the default chain needs no query, any other is named in it. */
export const platformHref = (base: string, path: string, chainId: number, defaultChainId: number): string => {
  const href = `${base}${path}` || "/"
  return chainId === defaultChainId ? href : `${href}?chain=${chainId}`
}
