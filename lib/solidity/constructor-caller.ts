// Decides whether a contract can be created by a factory without changing what
// its constructor does.
//
// When the W3GPT Agent Hub creates a contract, `msg.sender` inside the
// constructor is the hub, not the user. A constructor that makes its caller the
// owner (`Ownable(msg.sender)`) or mints to it would hand ownership or the
// supply to the hub, which can never use them. Such a contract must be deployed
// directly from the user's wallet and recorded in the hub afterwards.
//
// The check reads the compiled creation bytecode rather than the source, so it
// also sees callers reached through inherited constructors, internal functions
// and libraries. Creation bytecode is the constructor code followed by the
// runtime code it returns. The constructor part is scanned for the two opcodes
// that reveal the caller: CALLER (`msg.sender`) and ORIGIN (`tx.origin`).
//
// The answer errs toward "reads the caller": any doubt (the runtime code cannot
// be located, link placeholders, data that looks like the opcode) selects the
// direct deployment, which is always correct. The other direction is exact for
// compiler output: the constructor's instructions are one contiguous run from
// the first byte, so a linear walk that skips PUSH data stays in step with them.

const CALLER = 0x33
const ORIGIN = 0x32
const PUSH1 = 0x60
const PUSH32 = 0x7f
const HEX_REGEX = /^(?:[0-9a-f]{2})*$/u
const HEX_PREFIX_REGEX = /^0x/u

const normalize = (hex: string) => hex.replace(HEX_PREFIX_REGEX, "").toLowerCase()

/**
 * The constructor part of `creationBytecode`: everything before the embedded
 * runtime code. Null when the runtime code is not found in it.
 */
export const getConstructorCode = (creationBytecode: string, runtimeBytecode: string | undefined): string | null => {
  const creation = normalize(creationBytecode)
  const runtime = normalize(runtimeBytecode ?? "")
  if (!(creation && runtime)) {
    return null
  }
  const start = creation.indexOf(runtime)
  // An odd offset is a match that straddles two bytes, not the embedded code.
  if (start <= 0 || start % 2 !== 0) {
    return null
  }
  return creation.slice(0, start)
}

/** True if `code` (hex, no prefix) contains CALLER or ORIGIN as an instruction, or cannot be read. */
export const readsCaller = (code: string): boolean => {
  if (!HEX_REGEX.test(code)) {
    return true
  }
  let offset = 0
  while (offset < code.length) {
    const opcode = Number.parseInt(code.slice(offset, offset + 2), 16)
    if (opcode === CALLER || opcode === ORIGIN) {
      return true
    }
    // PUSH1..PUSH32 are followed by 1..32 bytes of data, which are not instructions.
    offset += opcode >= PUSH1 && opcode <= PUSH32 ? 2 * (opcode - PUSH1 + 2) : 2
  }
  return false
}

/**
 * Whether the constructor may behave differently when someone other than the
 * user creates the contract. False only when it provably never looks at its
 * caller.
 */
export const constructorReadsCaller = (creationBytecode: string, runtimeBytecode: string | undefined): boolean => {
  const constructorCode = getConstructorCode(creationBytecode, runtimeBytecode)
  return constructorCode === null || readsCaller(constructorCode)
}
