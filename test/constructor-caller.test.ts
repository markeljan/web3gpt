import { describe, expect, test } from "bun:test"
import { compileSolidity } from "@/contracts/build"
import { constructorReadsCaller, getConstructorCode, readsCaller } from "@/lib/solidity/constructor-caller"

// The analysis decides whether the W3GPT Agent Hub may create a contract for the
// user. A wrong "does not read the caller" would hand a contract's ownership or
// supply to the hub for good, so it is checked against real compiler output.

const SOURCE = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

contract NoConstructor {
    address public last;
    function poke() external { last = msg.sender; }
}

contract ValueOnly {
    uint256 public x;
    constructor(uint256 x_) { x = x_; }
}

contract OwnerArgument {
    address public immutable owner;
    string public name;
    constructor(address owner_, string memory name_) { owner = owner_; name = name_; }
}

contract PayableOwnerArgument {
    address public owner;
    constructor(address owner_) payable { owner = owner_; }
}

contract SenderOwner {
    address public owner;
    constructor() { owner = msg.sender; }
}

contract ImmutableSender {
    address public immutable owner;
    constructor() { owner = msg.sender; }
}

contract OriginOwner {
    address public owner;
    constructor() { owner = tx.origin; }
}

abstract contract Base {
    address public owner;
    constructor() { owner = _who(); }
    function _who() internal view virtual returns (address) { return msg.sender; }
}

contract Inherits is Base {}

library Who {
    function sender() internal view returns (address) { return msg.sender; }
}

contract ThroughLibrary {
    address public owner;
    constructor() { owner = Who.sender(); }
}

contract MintsToSender {
    mapping(address => uint256) public balanceOf;
    constructor(uint256 supply) { balanceOf[msg.sender] = supply; }
}

contract SenderOnlyAtRuntime {
    mapping(address => uint256) public balanceOf;
    constructor(address to, uint256 supply) { balanceOf[to] = supply; }
    function transfer(address to, uint256 amount) external {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
    }
}
`

const contracts = compileSolidity({ "Samples.sol": SOURCE })["Samples.sol"]
const analyse = (name: string) => constructorReadsCaller(contracts[name].bytecode, contracts[name].deployedBytecode)

describe("constructorReadsCaller on compiled contracts", () => {
  test.each(["NoConstructor", "ValueOnly", "OwnerArgument", "PayableOwnerArgument", "SenderOnlyAtRuntime"])(
    "%s never reads its caller while constructing",
    (name) => {
      expect(analyse(name)).toBeFalse()
    }
  )

  test.each(["SenderOwner", "ImmutableSender", "OriginOwner", "Inherits", "ThroughLibrary", "MintsToSender"])(
    "%s reads its caller while constructing",
    (name) => {
      expect(analyse(name)).toBeTrue()
    }
  )

  test("the constructor part ends where the runtime code begins", () => {
    const { bytecode, deployedBytecode } = contracts.ValueOnly
    const constructorCode = getConstructorCode(bytecode, deployedBytecode)
    expect(constructorCode).not.toBeNull()
    expect(bytecode.slice(2)).toBe(`${constructorCode}${bytecode.slice(2 + (constructorCode?.length ?? 0))}`)
    expect(bytecode.slice(2 + (constructorCode?.length ?? 0)).startsWith(deployedBytecode.slice(2))).toBeTrue()
  })
})

describe("when the answer is not certain", () => {
  const { bytecode } = contracts.ValueOnly

  test("missing or unrelated runtime code counts as reading the caller", () => {
    expect(constructorReadsCaller(bytecode, undefined)).toBeTrue()
    expect(constructorReadsCaller(bytecode, "0x")).toBeTrue()
    expect(constructorReadsCaller(bytecode, "0xdeadbeefdeadbeefdeadbeef")).toBeTrue()
  })

  test("a contract that is all runtime code has no constructor part to trust", () => {
    expect(getConstructorCode("0x6001", "0x6001")).toBeNull()
  })

  test("a match that straddles two bytes is not the runtime code", () => {
    // "0a b0" contains the characters "ab" at an odd offset only.
    expect(getConstructorCode("0x0ab0", "0xab")).toBeNull()
  })

  test("unlinked library placeholders are not hex, so they count as reading the caller", () => {
    expect(readsCaller("6001__$abc$__00")).toBeTrue()
  })
})

describe("readsCaller", () => {
  test("finds CALLER and ORIGIN as instructions", () => {
    expect(readsCaller("33")).toBeTrue()
    expect(readsCaller("32")).toBeTrue()
    expect(readsCaller("600154335b")).toBeTrue()
  })

  test("ignores the same bytes inside PUSH data", () => {
    expect(readsCaller("6033")).toBeFalse()
    expect(readsCaller("613233")).toBeFalse()
    expect(readsCaller(`7f${"33".repeat(32)}00`)).toBeFalse()
  })

  test("reads the instruction right after PUSH data", () => {
    expect(readsCaller("603333")).toBeTrue()
    expect(readsCaller(`7f${"00".repeat(32)}32`)).toBeTrue()
  })

  test("handles empty and truncated code", () => {
    expect(readsCaller("")).toBeFalse()
    expect(readsCaller("7f33")).toBeFalse()
  })
})
