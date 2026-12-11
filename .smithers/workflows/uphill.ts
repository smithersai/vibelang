import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const auditJob = CiJob.make("lighthouse-audit", {
  steps: [
    { name: "install", run: "(cd .smithers && bun install --frozen-lockfile)" },
    { name: "audit-report", run: "bun scripts/audit/run-audit.ts --ci" }
  ]
})

export default Flow.make("uphill", {
  description: "Run VibeLang Uphill metrics and render the Lighthouse-style backpressure audit report.",
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    audit: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      audit: auditJob.call(run)
    })
})
