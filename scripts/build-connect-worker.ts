import { join } from "node:path"
import { runInNewContext } from "node:vm"

// Bundles scripts/connect-worker.ts, which compiles and tests contracts for W3GPT Connect, into
//
//   .connect/worker.cjs   the program
//   .connect/solc.wasm    the Solidity compiler that it loads
//
// The solc package holds the compiler as compressed text in its JavaScript. Every job is a new
// process, and each one would spend about a third of a second on unpacking that text again.

const OUT = join(import.meta.dir, "..", ".connect")

await Bun.build({
  entrypoints: [join(import.meta.dir, "connect-worker.ts")],
  format: "cjs",
  naming: "worker.cjs",
  outdir: OUT,
  plugins: [
    {
      name: "unpacked-solc",
      setup(build) {
        build.onLoad({ filter: /[/\\]solc[/\\]soljson\.js$/u }, async ({ path }) => {
          const code = await Bun.file(path).text()
          // Module["wasmBinary"] = (function (source, uncompressedSize) { … })("the text", 24667049);
          const start = code.indexOf('Module["wasmBinary"] = (function')
          const end = code.indexOf(");\n", code.indexOf('})("', start)) + 2
          const binary = runInNewContext(`const Module = {}; ${code.slice(start, end)} Module.wasmBinary`)
          if (start === -1 || !WebAssembly.validate(binary)) {
            throw new Error(
              "solc packs its compiler in another way now, so scripts/build-connect-worker.ts must change"
            )
          }
          await Bun.write(join(OUT, "solc.wasm"), binary)
          const load = 'Module["wasmBinary"] = require("node:fs").readFileSync(process.argv[2]);'
          return { contents: code.slice(0, start) + load + code.slice(end), loader: "js" }
        })
      },
    },
  ],
  target: "node",
})
