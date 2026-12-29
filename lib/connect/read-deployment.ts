import "server-only"
import type { AbiFunction, AbiParameter, Address, Hash, Hex } from "viem"
import { concatHex, decodeAbiParameters, toFunctionSelector, toFunctionSignature, zeroAddress } from "viem"
import { encodeArguments } from "@/lib/connect/assertions"
import { onNetwork } from "@/lib/connect/chain"
import { matchesRuntime } from "@/lib/connect/runtime"
import type { Build, ReadDeploymentInput } from "@/lib/connect/schema"
import { ConnectError } from "@/lib/connect/storage"

type Receipt = { address: Address; blockNumber: string; blockHash: Hash }
const hashPattern = /^0x[0-9a-f]{64}$/iu
const staticType = /^(?:address|bool|u?int\d+)$/u
const bytes = /^0x[0-9a-f]+$/iu

function readable(entry: AbiFunction) {
  return (
    (entry.stateMutability === "view" || entry.stateMutability === "pure") &&
    entry.inputs.length <= 8 &&
    entry.inputs.every(({ type }) => type === "bytes32" || staticType.test(type)) &&
    entry.outputs.length > 0 &&
    entry.outputs.length <= 8 &&
    entry.outputs.every(({ type }) => staticType.test(type))
  )
}

function resolveCall(input: ReadDeploymentInput, build: Build) {
  if (!build.abi) {
    throw new ConnectError("RECOMPILE_REQUIRED")
  }
  const entry = build.abi.find(
    (item): item is AbiFunction =>
      item.type === "function" && readable(item) && toFunctionSignature(item) === input.call
  )
  if (!entry) {
    throw new ConnectError("INVALID_READ")
  }
  const args = input.args ?? []
  try {
    const selector = toFunctionSelector(input.call)
    if (selector !== `0x${build.methods[input.call]}`) {
      throw new ConnectError("INVALID_READ")
    }
    const data = concatHex([selector, encodeArguments(entry.inputs, args)])
    return { data, outputs: entry.outputs }
  } catch {
    // eslint-disable-next-line preserve-caught-error -- The encoder error may contain caller-supplied arguments.
    throw new ConnectError("INVALID_READ")
  }
}

function decodeValues(outputs: readonly AbiParameter[], result: Hex) {
  if (typeof result !== "string" || result.length !== 2 + outputs.length * 64 || !bytes.test(result)) {
    throw new ConnectError("READ_FAILED")
  }
  const values = decodeAbiParameters(outputs, result).map(String)
  // Reject malformed padding, truncated words and noncanonical integer encodings.
  if (encodeArguments(outputs, values).toLowerCase() !== result.toLowerCase()) {
    throw new ConnectError("READ_FAILED")
  }
  return values
}

// Resolve the ABI before any RPC. The address always comes from a fresh
// confirmed receipt for this account, OAuth client, build and testnet.
export function prepareRead(input: ReadDeploymentInput, build: Build) {
  const { data, outputs } = resolveCall(input, build)
  const { artifactId, deploymentId, chainId, call, at = "deployment" } = input
  // UNAVAILABLE passes the question on to the next endpoint, which can know more.
  return (receipt: Receipt, transactionHash: Hash, runtimeHash: Hash) =>
    onNetwork(chainId, async (client) => {
      const { number: blockNumber, hash: blockHash } =
        at === "latest"
          ? await client.getBlock({ blockTag: "latest" })
          : { number: BigInt(receipt.blockNumber), hash: receipt.blockHash }
      if (
        typeof blockHash !== "string" ||
        !hashPattern.test(blockHash) ||
        typeof blockNumber !== "bigint" ||
        blockNumber < BigInt(receipt.blockNumber) ||
        (blockNumber === BigInt(receipt.blockNumber) && blockHash !== receipt.blockHash)
      ) {
        throw new ConnectError("UNAVAILABLE")
      }
      // Require EIP-1898 for both reads. Never fall back to an unpinned
      // "latest", follow an offchain lookup or accept a state override.
      const block = { blockHash, requireCanonical: true }
      const { address } = receipt
      const code = await client.request({ method: "eth_getCode", params: [address, block] })
      if (
        typeof code !== "string" ||
        code.length !== build.runtime.length ||
        !bytes.test(code) ||
        !matchesRuntime(code, runtimeHash, build.immutableReferences)
      ) {
        throw new ConnectError("UNAVAILABLE")
      }
      const result = await client.request({
        method: "eth_call",
        params: [{ to: address, from: zeroAddress, gas: "0x493e0", data }, block],
      })
      if (at === "latest") {
        // A reorg could have replaced the original creation between the
        // receipt check and a call against a newer canonical block.
        const anchor = await client.getBlock({ blockNumber: BigInt(receipt.blockNumber) })
        if (anchor.hash !== receipt.blockHash || String(anchor.number) !== receipt.blockNumber) {
          throw new ConnectError("UNAVAILABLE")
        }
      }
      return {
        status: "read",
        deploymentId,
        artifactId,
        chainId,
        transactionHash,
        address,
        call,
        at,
        blockNumber: String(blockNumber),
        blockHash,
        simulatedFrom: zeroAddress,
        returnTypes: outputs.map(({ type }) => type),
        returns: decodeValues(outputs, result),
      }
    }).catch(() => {
      // Do not expose RPC details, arguments, revert data or returned bytes.
      throw new ConnectError("READ_FAILED")
    })
}
