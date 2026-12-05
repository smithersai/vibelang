import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

// Daily Smithers Cloud gardening workflow for smithersai/vibelang.
// Planned inside the QuickJS realm using only the four sandboxed SDK modules
// (@smthrs/flow, @smthrs/plan, @smthrs/sandbox, effect).

const prepare = [
  "jj git init --colocate || true",
  "(cd packages/runtime && bun install --frozen-lockfile && bun run build)",
  "(cd docs/tools && bun install --frozen-lockfile)",
  "(cd .smithers && bun install --frozen-lockfile)",
  "ln -sfn ../../../packages/runtime/dist .smithers/node_modules/vibelang-runtime/dist"
].join(" && ")

const promptCheck = CiJob.make("gardening-prompt", {
  steps: [
    {
      name: "verify-prompt",
      run: "test -s .smithers/prompts/gardening.md && head -n 5 .smithers/prompts/gardening.md"
    }
  ]
})

const factoryAndWiki = CiJob.make("factory-and-wiki", {
  steps: [
    { name: "prepare", run: prepare, timeoutSeconds: 300 },
    { name: "project-factory-check", run: "bun .smithers/scripts/project-factory.ts --check" },
    { name: "factory-tests", run: "bun test scripts/factory/project-factory.test.mjs" },
    { name: "wiki-check", run: "bun .smithers/scripts/wiki.ts --check" },
    { name: "wiki-tests", run: "bun test scripts/wiki/wiki.test.mjs" }
  ]
})

const inventoryAndFreshness = CiJob.make("inventory-and-freshness", {
  steps: [
    { name: "install-docs-tools", run: "(cd docs/tools && bun install --frozen-lockfile)" },
    {
      name: "inventory-and-declarations",
      run: "node --test scripts/package-test-inventory.test.mjs scripts/test-runners.test.mjs scripts/package-declaration.test.mjs"
    },
    { name: "docs-freshness", run: "node docs/tools/docs-freshness.mjs --check" },
    {
      name: "gofmt-check",
      run: "if command -v gofmt >/dev/null 2>&1; then out=$(gofmt -l typescript/tsc/internal/vibelang typescript/tsc/internal/vibelangfuzz); test -z \"$out\" || { echo \"Unformatted Go files:\"; echo \"$out\"; exit 1; }; else echo 'gofmt not installed on runner; skipping'; fi"
    }
  ]
})

const uphillAudit = CiJob.make("uphill-audit", {
  needs: ["factory-and-wiki"],
  steps: [
    { name: "prepare", run: prepare, timeoutSeconds: 300 },
    { name: "uphill-and-lighthouse", run: "bun scripts/audit/run-audit.ts --ci", timeoutSeconds: 600 }
  ]
})

export default Flow.make("gardening", {
  description: "Daily VibeLang gardening: verify prompt, factory projection, wiki links, test inventory, docs freshness, gofmt, and Uphill backpressure.",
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
    promptCheck: CiJob.Result,
    factoryAndWiki: CiJob.Result,
    inventoryAndFreshness: CiJob.Result,
    uphillAudit: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      promptCheck: promptCheck.call(run),
      factoryAndWiki: factoryAndWiki.call(run),
      inventoryAndFreshness: inventoryAndFreshness.call(run),
      uphillAudit: uphillAudit.call(run)
    })
})
