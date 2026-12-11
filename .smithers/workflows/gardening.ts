import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const promptCheck = CiJob.make("gardening-prompt", {
  steps: [{ name: "prompt", run: "test -s .smithers/prompts/gardening.md" }]
})

const factoryAndWiki = CiJob.make("factory-and-wiki", {
  steps: [
    { name: "install", run: "(cd .smithers && bun install --frozen-lockfile)" },
    { name: "factory", run: "bun .smithers/scripts/project-factory.ts --check" },
    { name: "wiki", run: "bun .smithers/scripts/wiki.ts --check" }
  ]
})

const inventoryAndFreshness = CiJob.make("packages-and-documentation", {
  steps: [
    {
      name: "install",
      run: "(cd .smithers && bun install --frozen-lockfile) && npm ci --prefix packages/compiler && npm ci --prefix packages/create-vibelang"
    },
    { name: "starter", run: "npm test --prefix packages/create-vibelang" },
    { name: "docs", run: "cd .smithers && bun run docs:check" }
  ]
})

const uphillAudit = CiJob.make("uphill-audit", {
  steps: [
    { name: "install", run: "(cd .smithers && bun install --frozen-lockfile)" },
    { name: "audit", run: "bun scripts/audit/run-audit.ts --ci" }
  ]
})

export default Flow.make("gardening", {
  description:
    "Daily VibeLang gardening: verify prompt, factory projection, wiki links, package tests, docs freshness, and Uphill backpressure.",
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
