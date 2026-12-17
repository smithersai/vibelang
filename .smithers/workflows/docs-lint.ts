import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const docsChecks = CiJob.make("docs-and-starter", {
  steps: [
    { name: "prepare", run: "(cd .smithers && bun install --frozen-lockfile)" },
    { name: "docs", run: "cd .smithers && bun run docs:check" }
  ]
})

const inventory = CiJob.make("published-packages", {
  steps: [
    { name: "core", run: "npm ci --prefix packages/compiler && npm ci --prefix packages/create-vibelang" },
    { name: "test-starter", run: "npm test --prefix packages/create-vibelang" }
  ]
})

const wikiAndUphill = CiJob.make("wiki-and-uphill", {
  steps: [
    { name: "prepare", run: "(cd .smithers && bun install --frozen-lockfile)" },
    { name: "wiki", run: "bun .smithers/scripts/wiki.ts --check" },
    { name: "uphill", run: "bun scripts/audit/run-audit.ts --ci" }
  ]
})

export default Flow.make("docs-lint", {
  description: "Check repository documentation, starter, factory and audit.",
  capabilities: ["sandbox:job"],
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({ packages: CiJob.Result, docs: CiJob.Result, wiki: CiJob.Result }),
  body: (run) =>
    Node.all({ packages: inventory.call(run), docs: docsChecks.call(run), wiki: wikiAndUphill.call(run) })
})
