import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

// Daily docs, inventory, gofmt, wiki, and Uphill lint workflow for smithersai/vibelang.
// Guards against test-inventory drift, unregistered test runners, stale docs/wiki,
// unformatted Go files, and Uphill backpressure regressions.

const prepare = [
  "jj git init --colocate || true",
  "(cd packages/runtime && bun install --frozen-lockfile && bun run build)",
  "(cd docs/tools && bun install --frozen-lockfile)",
  "(cd .smithers && bun install --frozen-lockfile)",
  "ln -sfn ../../../packages/runtime/dist .smithers/node_modules/vibelang-runtime/dist"
].join(" && ")

const inventoryAndRunners = CiJob.make("inventory-and-runners", {
  steps: [
    { name: "install-docs-tools", run: "(cd docs/tools && bun install --frozen-lockfile)" },
    { name: "package-test-inventory", run: "node --test scripts/package-test-inventory.test.mjs" },
    { name: "test-runners", run: "node --test scripts/test-runners.test.mjs" },
    { name: "package-declaration", run: "node --test scripts/package-declaration.test.mjs" }
  ]
})

const docsAndGofmt = CiJob.make("docs-and-gofmt", {
  steps: [
    { name: "docs-freshness", run: "node docs/tools/docs-freshness.mjs --check" },
    { name: "docs-freshness-tests", run: "node --test docs/tools/docs-freshness.test.mjs docs/tools/repo-content.test.mjs" },
    {
      name: "gofmt",
      run: "if command -v gofmt >/dev/null 2>&1; then out=$(gofmt -l typescript/tsc/internal/vibelang typescript/tsc/internal/vibelangfuzz); test -z \"$out\" || { echo \"Unformatted Go files:\"; echo \"$out\"; exit 1; }; else echo 'gofmt not installed on runner; skipping'; fi"
    }
  ]
})

const wikiAndUphill = CiJob.make("wiki-and-uphill", {
  steps: [
    { name: "prepare", run: prepare, timeoutSeconds: 300 },
    { name: "wiki-check", run: "bun .smithers/scripts/wiki.ts --check" },
    { name: "factory-check", run: "bun .smithers/scripts/project-factory.ts --check" },
    { name: "uphill", run: "bun scripts/audit/run-audit.ts --ci", timeoutSeconds: 600 }
  ]
})

export default Flow.make("docs-lint", {
  description: "Verify VibeLang test inventory, test runners, docs freshness, gofmt, Obsidian wiki, factory projection, and Uphill metrics.",
  capabilities: ["sandbox:job"],
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    inventoryAndRunners: CiJob.Result,
    docsAndGofmt: CiJob.Result,
    wikiAndUphill: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      inventoryAndRunners: inventoryAndRunners.call(run),
      docsAndGofmt: docsAndGofmt.call(run),
      wikiAndUphill: wikiAndUphill.call(run)
    })
})
