import type { CompilationError } from "solc"
import type { Diagnostic } from "@/lib/connect/schema"

const errorCode = /^\d{1,6}$/u
const safeKind = /^[A-Za-z]{1,40}$/u
const hints: Record<string, string> = {
  "1878": "Add an SPDX license identifier if you have chosen a license.",
  "2314": "Check punctuation, parentheses and statement endings near the location.",
  "2333": "Check for two declarations using the same identifier.",
  "5333": "Use a pragma compatible with the pinned compiler.",
  "6275": "Include the imported .sol file under its exact source-unit path.",
  "7576": "Check the declared name, imports and visibility in this scope.",
}

const constructorHints = {
  CONSTRUCTOR_CODE_TOO_LARGE: "The constructor returns more code than the network accepts for one contract.",
  CONSTRUCTOR_HALTED: "The constructor stops at an invalid instruction.",
  CONSTRUCTOR_OTHER_CODE:
    "The installed code differs from the compiled code, or there is none. In a contract, remove inline assembly that returns from the constructor. A library always differs, so test it through a contract that uses it.",
  CONSTRUCTOR_OUT_OF_GAS: "The constructor needs more than 10,000,000 gas. Look for an endless or very long loop.",
  CONSTRUCTOR_REVERTED:
    "The constructor reverts with these arguments. The local EVM has no other contracts, and its block number and timestamp are 0.",
}
export type ConstructorProblem = keyof typeof constructorHints

// Compiling succeeds with a constructor that can never finish. Say so at once,
// because tests and a deployment refuse such a build.
export function constructorDiagnostic(code: ConstructorProblem, severity: Diagnostic["severity"]): Diagnostic {
  return { code, kind: "Constructor", severity, hint: constructorHints[code] }
}

// Never forward a solc message, import target or source excerpt. A filename
// must have been supplied as an allowed source unit. Offsets remain byte-based.
export function diagnostics(errors: CompilationError[], sources: Record<string, { content: string }>): Diagnostic[] {
  return [...errors]
    .sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error"))
    .slice(0, 12)
    .map((error): Diagnostic => {
      const code = errorCode.test(error.errorCode) ? error.errorCode : "unknown"
      const result: Diagnostic = {
        code,
        kind: safeKind.test(error.type) ? error.type : "SolidityError",
        severity: error.severity === "error" ? "error" : "warning",
        ...(hints[code] ? { hint: hints[code] } : {}),
      }
      const location = error.sourceLocation
      if (!(location && Object.hasOwn(sources, location.file)) || location.start < 0) {
        return result
      }
      const before = Buffer.from(sources[location.file].content).subarray(0, location.start).toString("utf8")
      const lines = before.split("\n")
      return {
        ...result,
        file: location.file,
        start: location.start,
        end: location.end,
        line: lines.length,
        column: Array.from(lines.at(-1) ?? "").length + 1,
      }
    })
}
