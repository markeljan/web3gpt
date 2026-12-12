import type { Address, Hex } from "viem"
import { encodeAbiParameters, getContractAddress, keccak256 } from "viem"

/**
 * The address `launch` on the W3GPT Agent Hub creates for `launcher` with this
 * salt and init code.
 *
 * The hub mixes the launcher into the CREATE2 salt, so nobody else can take the
 * address by sending the same salt and code first. The browser uses this to
 * know the contract address before the receipt arrives, and the server uses it
 * to check what the hub logged.
 */
export const predictLaunchAddress = ({
  hubAddress,
  initCode,
  launcher,
  salt,
}: {
  hubAddress: Address
  initCode: Hex
  launcher: Address
  salt: Hex
}): Address =>
  getContractAddress({
    bytecode: initCode,
    from: hubAddress,
    opcode: "CREATE2",
    salt: keccak256(encodeAbiParameters([{ type: "address" }, { type: "bytes32" }], [launcher, salt])),
  })
