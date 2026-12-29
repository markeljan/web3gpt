import { defineConfig } from "ultracite/bun"
import core from "ultracite/oxlint/core"
import next from "ultracite/oxlint/next"
import react from "ultracite/oxlint/react"

// Rules of the presets that this code has never followed. To adopt one, delete its line and
// fix what it reports.
const NOT_FOLLOWED = [
  "func-style",
  "no-inline-comments",
  "no-promise-executor-return",
  "nextjs/no-html-link-for-pages",
  "promise/always-return",
  "promise/avoid-new",
  "promise/catch-or-return",
  "promise/param-names",
  "promise/prefer-await-to-callbacks",
  "react/display-name",
  "react/error-boundaries",
  "react/hook-use-state",
  "react/invariant",
  "react/no-object-type-as-default-prop",
  "react/no-unescaped-entities",
  "react/no-unstable-nested-components",
  "react/purity",
  "react/set-state-in-effect",
  "react/todo",
  "typescript/consistent-indexed-object-style",
  "typescript/no-dynamic-delete",
  "unicorn/consistent-function-scoping",
  "unicorn/custom-error-definition",
  "unicorn/import-style",
  "unicorn/no-array-fill-with-reference-type",
  "unicorn/no-array-reduce",
  "unicorn/no-array-reverse",
  "unicorn/no-array-sort",
  "unicorn/no-await-expression-member",
  "unicorn/no-new-array",
  "unicorn/no-object-as-default-parameter",
  "unicorn/prefer-dom-node-remove",
  "unicorn/prefer-export-from",
  "unicorn/prefer-number-coercion",
  "unicorn/prefer-single-call",
  "unicorn/prefer-spread",
  "unicorn/prefer-structured-clone",
  "unicorn/prefer-ternary",
  "unicorn/switch-case-braces",
  "unicorn/text-encoding-identifier-case",
]

export default defineConfig({
  env: core.env,
  extends: [core, react, next],
  ignorePatterns: [...core.ignorePatterns, "components/ui", "next-env.d.ts"],
  overrides: [
    { files: ["test/**", "**/*.test.ts"], rules: { "no-script-url": "off" } },
    { files: ["postcss.config.js"], rules: { "unicorn/prefer-module": "off" } },
    // Next.js asks for async functions here, whether or not they wait for anything.
    { files: ["next.config.ts"], rules: { "require-await": "off" } },
    // Pictures made with next/og are styled with `tw` attributes.
    { files: ["app/api/og/route.tsx"], rules: { "react/no-unknown-property": "off" } },
    // Tables of chain ids, which people search for as plain numbers.
    { files: ["lib/blockscout.ts", "lib/etherscan.ts"], rules: { "unicorn/numeric-separators-style": "off" } },
  ],
  rules: {
    ...Object.fromEntries(NOT_FOLLOWED.map((rule) => [rule, "off"])),
    complexity: ["error", { max: 30 }],
    "jsx-a11y/label-has-associated-control": "error",
    "jsx-a11y/prefer-tag-over-role": "off",
    "no-cond-assign": ["error", "always"],
    "no-plusplus": "error",
    "no-use-before-define": ["error", { classes: false, functions: false, variables: false }],
    "react/jsx-no-leaked-render": "error",
    "react/jsx-no-target-blank": ["error", { allowReferrer: true }],
    "react/no-array-index-key": "error",
    "react/no-unknown-property": "error",
    "react/rule-suppression": "off",
    "typescript/consistent-type-definitions": ["error", "type"],
    "typescript/no-invalid-void-type": "off",
    "unicorn/no-useless-undefined": ["error", { checkArguments: false, checkArrowFunctionBody: false }],
    "unicorn/prefer-optional-catch-binding": "error",
  },
})
