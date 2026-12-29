import { Smithers as S } from "@smthrs/targets"
import { Package as Root } from "../PACKAGE.ts"

// Factory projection, Obsidian Wiki, Lighthouse Backpressure Audit, and
// one-time-use Cloud MCP auth targets for smithersai/vibelang.
// Edit .smithers/FACTORY.ts, run `smthrs run //.smithers:factory-write`, and
// keep `//.smithers:factory-check` green in CI so factory.json and home.json
// never drift from their declaration.

const bun = S.Host.bin("bun")
const node = S.Host.bin("node")

const factorySources = S.Filegroup({
  srcs: [
    S.file("FACTORY.ts"),
    S.file("WORKSPACE.ts"),
    S.file("factory.json"),
    S.file("home.json"),
    S.file("merge.json"),
    S.file("scripts/project-factory.ts"),
    S.file("//scripts/factory/project-factory.test.mjs"),
    S.file("//.github/workflows/cache-publish.yml"),
    S.file("package.json"),
    S.file("bun.lock"),
    S.glob("flows/**", { exclude: ["**/node_modules/**", "**/fixture*/**"] }),
    S.glob("workflows/**"),
    S.glob("prompts/**"),
    S.glob("instructions/**")
  ]
})

const wikiSources = S.Filegroup({
  srcs: [
    S.file("scripts/wiki.ts"),
    S.file("//scripts/wiki/wiki.test.mjs"),
    Root["wiki-notes"]
  ]
})

const auditSources = S.Filegroup({
  srcs: [
    S.file("//scripts/audit/render-lighthouse-report.ts"),
    S.file("//scripts/audit/run-audit.ts"),
    S.file("//scripts/audit/render-lighthouse-report.test.mjs")
  ]
})

const authSources = S.Filegroup({
  srcs: [
    S.file("scripts/mint-sandbox-auth.ts"),
    S.file("//scripts/auth/mint-sandbox-auth.test.mjs")
  ]
})

const factoryCheck = S.Shell.Test({
  summary: "Verify .smithers/factory.json and .smithers/home.json match .smithers/FACTORY.ts without drift.",
  shell: "bun .smithers/scripts/project-factory.ts --check",
  data: [factorySources],
  tools: [bun],
  sandbox: "none",
  timeout: "1m"
})

const wikiCheck = S.Shell.Test({
  summary: "Validate Obsidian Wiki and Mythical History frontmatter and zero broken wikilinks.",
  shell: "bun .smithers/scripts/wiki.ts --check",
  data: [wikiSources],
  tools: [bun],
  timeout: "1m"
})

const wikiTest = S.Shell.Test({
  summary: "Run unit tests for the Obsidian Wiki builder and Smithers Cloud feed publisher.",
  shell: "bun test scripts/wiki/wiki.test.mjs",
  data: [wikiSources],
  tools: [bun],
  timeout: "1m"
})

const auditTest = S.Shell.Test({
  summary: "Run unit tests for the Lighthouse-style backpressure audit report renderer and trust classifier.",
  shell: "bun test scripts/audit/render-lighthouse-report.test.mjs",
  data: [auditSources],
  tools: [bun],
  timeout: "1m"
})

const authTest = S.Shell.Test({
  summary: "Run unit tests for one-time-use PKCE S256 and sandbox MCP authentication.",
  shell: "bun test scripts/auth/mint-sandbox-auth.test.mjs",
  data: [authSources],
  tools: [bun],
  timeout: "1m"
})

const factoryTest = S.Shell.Test({
  summary: "Verify QuickJS cloud workflow import boundaries, flow descriptions, and personalized home audiences.",
  shell: "bun test scripts/factory/project-factory.test.mjs",
  data: [factorySources],
  tools: [bun],
  timeout: "1m"
})

const evalSources = S.Filegroup({
  srcs: [
    S.file("package.json"),
    S.file("bun.lock"),
    S.glob("evals/*.ts"),
    S.file("evals/agent-evals.baseline.json"),
    S.glob("evals/agent-evals/**"),
    Root["agent-eval-fixtures"]
  ]
})

const agentEvals = S.Shell.Test({
  summary: "Run the agent-evals references and untouched bases against their committed baseline.",
  shell: "node --test .smithers/flows/test/agent-evals.test.mjs",
  data: [evalSources, S.file("flows/test/agent-evals.test.mjs")],
  tools: [node],
  sandbox: "none",
  timeout: "10m"
})

const flowHostTest = S.Shell.Test({
  summary: "Start the repository's flows on the durable Smithers host and read their runs back.",
  shell: "node --test .smithers/flows/test/durable-host.test.mjs",
  data: [factorySources, S.glob("flows/ci-health/fixture/**")],
  tools: [node],
  sandbox: "none",
  timeout: "10m"
})

export const Package = S.Package({
  targets: {
    "factory-sources": factorySources,
    "wiki-sources": wikiSources,
    "audit-sources": auditSources,
    "auth-sources": authSources,
    "factory-write": S.Shell.Run({
      summary: "Project .smithers/FACTORY.ts into .smithers/factory.json and .smithers/home.json.",
      shell: "bun .smithers/scripts/project-factory.ts --write",
      data: [factorySources],
      tools: [bun],
      sandbox: "none"
    }),
    "factory-check": factoryCheck,
    "factory-test": factoryTest,
    "wiki-check": wikiCheck,
    "wiki-test": wikiTest,
    "audit-test": auditTest,
    "auth-test": authTest,
    "eval-sources": evalSources,
    "agent-evals": agentEvals,
    "flow-host-test": flowHostTest,
    "factory-suite": S.Suite({
      summary: "Verify Smithers Cloud factory projection, QuickJS workflows, Obsidian Wiki, Lighthouse audit, one-time-use auth, durable flows, and agent evals.",
      tests: [factoryCheck, factoryTest, wikiCheck, wikiTest, auditTest, authTest, flowHostTest, agentEvals]
    })
  }
})
