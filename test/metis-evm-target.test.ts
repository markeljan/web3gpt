import { describe, expect, mock, test } from "bun:test"
import type { Abi, Hex } from "viem"
import { getAddress } from "viem"
import { metis, metisSepolia, polygon, polygonAmoy } from "viem/chains"
import type { SolcRelease } from "@/lib/solidity/compiler-version"
import {
  explainEvmTargetError,
  getChainEvmTarget,
  getEvmVersion,
  getPackagePins,
  PRE_CANCUN_PACKAGE_PINS,
} from "@/lib/solidity/compiler-version"
import { applyPackagePins } from "@/lib/solidity/utils"
import { contractAt, MetisEvm } from "@/test/helpers/metis-evm"

mock.module("server-only", () => ({}))

const { compileContractSource } = await import("@/lib/solidity/compile")

// Metis runs a pre-Cancun EVM. Contracts compiled for cancun deploy there but
// break at the first MCOPY, which is how string getters failed on Metis Sepolia.

const release = (version: string): SolcRelease => ({ longVersion: `v${version}+commit.00000000`, version })
const DEPLOYER = getAddress(`0x${"d0".padStart(40, "0")}`)
const MCOPY = "5e"

// Returning a `bytes memory` copy makes a cancun build use MCOPY.
const SOURCE = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

contract Notes {
    bytes private note;

    constructor(bytes memory first) {
        note = first;
    }

    function read() external view returns (bytes memory copy) {
        bytes memory stored = note;
        copy = new bytes(stored.length);
        for (uint256 i = 0; i < stored.length; ++i) {
            copy[i] = stored[i];
        }
        copy = bytes.concat(copy, stored);
    }
}
`

/** True if `code` (hex) contains `opcode` as an instruction, skipping PUSH data. */
const usesOpcode = (code: Hex, opcode: string): boolean => {
  const hex = code.slice(2)
  let offset = 0
  while (offset < hex.length) {
    const byte = hex.slice(offset, offset + 2)
    if (byte === opcode) {
      return true
    }
    const value = Number.parseInt(byte, 16)
    offset += value >= 0x60 && value <= 0x7f ? 2 * (value - 0x60 + 2) : 2
  }
  return false
}

describe("EVM target per chain", () => {
  test("Metis chains get shanghai, everything else cancun", () => {
    expect(getChainEvmTarget(metis.id)).toBe("shanghai")
    expect(getChainEvmTarget(metisSepolia.id)).toBe("shanghai")
    expect(getChainEvmTarget(polygon.id)).toBe("cancun")
    expect(getChainEvmTarget(polygonAmoy.id)).toBe("cancun")
    expect(getChainEvmTarget(undefined)).toBe("cancun")
  })

  test("a compiler is only told about a target it knows", () => {
    expect(getEvmVersion(release("0.8.39"), "shanghai")).toBe("shanghai")
    expect(getEvmVersion(release("0.8.20"), "shanghai")).toBe("shanghai")
    // Older compilers default to paris or earlier, which Metis also runs.
    expect(getEvmVersion(release("0.8.19"), "shanghai")).toBeUndefined()
    expect(getEvmVersion(release("0.8.39"), "cancun")).toBe("cancun")
    expect(getEvmVersion(release("0.8.23"), "cancun")).toBeUndefined()
  })

  test("a compiler error that asks for Cancun explains what to change on Metis", () => {
    const error = 'The "mcopy" instruction is only available for Cancun-compatible VMs'
    expect(explainEvmTargetError(error, "shanghai")).toContain("pre-Cancun EVM")
    expect(explainEvmTargetError(error, "shanghai")).toContain(PRE_CANCUN_PACKAGE_PINS["@openzeppelin/contracts"])
    expect(explainEvmTargetError(error, "cancun")).toBe(error)
    expect(explainEvmTargetError("ParserError: Expected ';'", "shanghai")).toBe("ParserError: Expected ';'")
  })
})

describe("OpenZeppelin pin for pre-Cancun chains", () => {
  const pins = getPackagePins("shanghai")

  test("only pre-Cancun targets pin packages", () => {
    expect(pins).toEqual({ "@openzeppelin/contracts": "5.4.0", "@openzeppelin/contracts-upgradeable": "5.4.0" })
    expect(getPackagePins("cancun")).toBeUndefined()
  })

  test("an import without a version gets the pinned one", () => {
    expect(applyPackagePins("@openzeppelin/contracts/token/ERC20/ERC20.sol", pins)).toBe(
      "@openzeppelin/contracts@5.4.0/token/ERC20/ERC20.sol"
    )
    expect(applyPackagePins("@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol", pins)).toBe(
      "@openzeppelin/contracts-upgradeable@5.4.0/proxy/utils/Initializable.sol"
    )
  })

  test("a version the author chose is left alone", () => {
    const versioned = "@openzeppelin/contracts@5.0.2/token/ERC20/ERC20.sol"
    expect(applyPackagePins(versioned, pins)).toBe(versioned)
  })

  test("other packages, URLs and relative paths are left alone", () => {
    for (const path of [
      "solmate/tokens/ERC20.sol",
      "@uniswap/v3-core/contracts/interfaces/IUniswapV3Pool.sol",
      "https://unpkg.com/@openzeppelin/contracts/token/ERC20/ERC20.sol",
      "./Local.sol",
      "@openzeppelin/contracts-extra/Thing.sol",
    ]) {
      expect(applyPackagePins(path, pins)).toBe(path)
    }
    expect(applyPackagePins("@openzeppelin/contracts/token/ERC20/ERC20.sol", undefined)).toBe(
      "@openzeppelin/contracts/token/ERC20/ERC20.sol"
    )
  })
})

describe("compiling for a chain", () => {
  const compileFor = (chainId?: number) => compileContractSource({ chainId, contractName: "Notes", sourceCode: SOURCE })

  test("records the EVM version in the artifact and the verification input", async () => {
    const [forMetis, forSepolia, forPolygon, unspecified] = await Promise.all([
      compileFor(metis.id),
      compileFor(metisSepolia.id),
      compileFor(polygon.id),
      compileFor(),
    ])
    expect(forMetis.evmVersion).toBe("shanghai")
    expect(forSepolia.evmVersion).toBe("shanghai")
    expect(forPolygon.evmVersion).toBe("cancun")
    expect(unspecified.evmVersion).toBe("cancun")
    expect(JSON.parse(forMetis.standardJsonInput).settings.evmVersion).toBe("shanghai")
    expect(JSON.parse(forPolygon.standardJsonInput).settings.evmVersion).toBe("cancun")
    expect(forMetis.bytecode).toBe(forSepolia.bytecode)
    expect(forMetis.bytecode).not.toBe(forPolygon.bytecode)
    expect(forMetis.constructorReadsCaller).toBeFalse()
  })

  test("the Metis build runs on a Metis-like EVM; the cancun build breaks at MCOPY", async () => {
    const [forMetis, forPolygon] = await Promise.all([compileFor(metis.id), compileFor(polygon.id)])
    expect(usesOpcode(forPolygon.bytecode, MCOPY)).toBeTrue()
    expect(usesOpcode(forMetis.bytecode, MCOPY)).toBeFalse()

    const evm = await MetisEvm.create()
    await evm.fund(DEPLOYER, 10n ** 20n)
    const deployAndRead = async (compiled: { abi: Abi; bytecode: Hex }) => {
      const address = await evm.deploy(DEPLOYER, compiled, ["0x676d"])
      return contractAt(evm, address, compiled.abi).read("read")
    }

    expect(await deployAndRead(forMetis)).toBe("0x676d676d")
    await expect(deployAndRead(forPolygon)).rejects.toThrow()
  })
})
