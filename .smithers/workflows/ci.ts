import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const docsAndFactory = CiJob.make("docs-and-factory", {
  steps: [
    { name: "prepare", run: "(cd .smithers && bun install --frozen-lockfile)" },
    {
      name: "docs-and-factory",
      run: "bun .smithers/scripts/project-factory.ts --check && bun .smithers/scripts/wiki.ts --check"
    }
  ]
})

const backpressureAudit = CiJob.make("backpressure-audit", {
  steps: [
    { name: "prepare", run: "(cd .smithers && bun install --frozen-lockfile)" },
    { name: "uphill-and-lighthouse", run: "bun scripts/audit/run-audit.ts --ci" }
  ]
})

const e2eAndCases = CiJob.make("core-and-starter", {
  steps: [
    { name: "prepare", run: "npm ci --prefix packages/compiler && npm ci --prefix packages/create-vibelang" },
    {
      name: "compiler-and-starter",
      run: "npm test --prefix packages/compiler && npm test --prefix packages/create-vibelang"
    },
    { name: "packed-consumer", run: "sh scripts/e2e.sh" }
  ]
})

export default Flow.make("ci", {
  description:
    "Run VibeLang docs, factory drift, Lighthouse backpressure audit, packaged consumer, and compiler tests on Smithers Cloud.",
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    docsAndFactory: CiJob.Result,
    backpressureAudit: CiJob.Result,
    e2eAndCases: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      docsAndFactory: docsAndFactory.call(run),
      backpressureAudit: backpressureAudit.call(run),
      e2eAndCases: e2eAndCases.call(run)
    })
})
