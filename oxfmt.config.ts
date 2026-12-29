import { defineConfig } from "ultracite/bun"

export default defineConfig({
  arrowParens: "always",
  // Only the languages that were always formatted here: JavaScript and TypeScript.
  ignorePatterns: [
    "components/ui",
    "next-env.d.ts",
    "**/*.css",
    "**/*.html",
    "**/*.json",
    "**/*.md",
    "**/*.svg",
    "**/*.toml",
    "**/*.yaml",
    "**/*.yml",
  ],
  printWidth: 120,
  quoteProps: "as-needed",
  semi: false,
  sortImports: { newlinesBetween: false },
  tabWidth: 2,
  trailingComma: "es5",
})
