/**
 * The coding factory that develops smithersai/vibelang
 * (https://smithers.sh/smithersai/vibelang): featured flows, Dispatcher rules,
 * GitHub mirror and trust policy, issue views and transitions, and the
 * personalized repository home for maintainers, contributors, and viewers.
 *
 * Projected into .smithers/factory.json and .smithers/home.json by
 * //.smithers:factory-write and drift-checked by //.smithers:factory-check.
 * Edit this file, never the projected JSON files directly.
 */
import { Smithers as S } from "@smthrs/targets"

export const ci = S.Flow({
  flow: "ci",
  featured: true,
  summary: "Run VibeLang docs, factory drift, Lighthouse audit, E2E, and compiler cases on Smithers Cloud."
})

export const uphill = S.Flow({
  flow: "uphill",
  featured: true,
  summary: "Run Uphill continuous metrics and render the Lighthouse-style backpressure audit report."
})

export const review = S.Flow({
  flow: "checks/review",
  featured: true,
  summary: "Six-lens review covering compiler semantics, tests, Uphill rules, runtime, trust, and docs."
})

export const issueRepro = S.Flow({
  flow: "issue/repro",
  featured: true,
  summary: "Reproduce a bug report as a minimal failing .vibe case or package test."
})

export const issuePoc = S.Flow({
  flow: "issue/poc",
  featured: true,
  summary: "Build a failing-first local proof of concept for a maintainer-accepted issue."
})

export const prTriage = S.Flow({
  flow: "pr-triage",
  featured: true,
  summary: "Triage a pull request from its diff and audit evidence without running untrusted PR code."
})

export const ciHealth = S.Flow({
  flow: "ci-health",
  featured: true,
  summary: "Find slow, regressed, and flaky checks in build results."
})

export const firstBad = S.Flow({
  flow: "first-bad",
  featured: true,
  summary: "Find the first revision that reproduces a failing check."
})

export const wiki = S.Flow({
  flow: "wiki",
  featured: true,
  summary: "Validate and publish the Obsidian-compatible VibeLang Wiki and Mythical History."
})

export const sandboxAuth = S.Flow({
  flow: "sandbox-auth",
  featured: false,
  summary: "Verify the Cloud MCP server and one-time-use sandbox authentication tooling."
})

export const specReview = S.Flow({
  flow: "spec-review",
  featured: false,
  summary: "Run the four-reviewer specification acceptance gate on one revision."
})

export const docs = S.Flow({
  flow: "docs",
  featured: false,
  summary: "Generate CONTRIBUTING, MAINTAINERS, and AGENTS files from project.ts."
})

export const gardening = S.Flow({
  flow: "gardening",
  featured: true,
  summary: "Daily repository gardening: prompt, factory projection, wiki, starter, docs freshness, and Uphill."
})

export const docsLint = S.Flow({
  flow: "docs-lint",
  featured: false,
  summary: "Daily docs, compiler and starter, Obsidian wiki, and Uphill lint."
})

export const cloudTriggers = [
  {
    on: "github.push",
    flow: "ci",
    branches: ["main"],
    title: "Run CI on main"
  },
  {
    on: "github.pull_request",
    flow: "ci",
    title: "Run CI on pull request"
  },
  {
    on: "cron",
    flow: "gardening",
    cron: "5 8 * * *",
    timezone: "America/Los_Angeles",
    overlap: "skip",
    catchUp: "none",
    title: "Daily repository gardening"
  },
  {
    on: "manual",
    flow: "gardening",
    title: "Run daily repository gardening"
  },
  {
    on: "cron",
    flow: "docs-lint",
    cron: "50 5 * * *",
    timezone: "America/Los_Angeles",
    overlap: "skip",
    catchUp: "none",
    title: "Daily docs, compiler, wiki, and Uphill lint"
  },
  {
    on: "manual",
    flow: "docs-lint",
    title: "Run daily docs, compiler, wiki, and Uphill lint"
  },
  {
    on: "cron",
    flow: "uphill",
    cron: "0 6 * * *",
    timezone: "America/Los_Angeles",
    overlap: "skip",
    catchUp: "none",
    title: "Daily Lighthouse Uphill audit"
  },
  {
    on: "manual",
    flow: "uphill",
    title: "Run Lighthouse Uphill audit"
  },
  {
    on: "manual",
    flow: "wiki",
    title: "Run Obsidian wiki check"
  },
  {
    on: "manual",
    flow: "sandbox-auth",
    title: "Run sandbox auth check"
  }
] as const

export const factory = S.Factory({
  summary: "VibeLang public coding factory: incremental build graph, Lighthouse backpressure audit, Obsidian wiki, and Cloud MCP.",
  flows: [
    ci,
    uphill,
    gardening,
    docsLint,
    review,
    issueRepro,
    issuePoc,
    prTriage,
    ciHealth,
    firstBad,
    wiki,
    sandboxAuth,
    specReview,
    docs,
  ],
  on: {
    "issue.opened": {
      flow: "issue/repro",
      description: "Reproduce new bug reports with a minimal .vibe test case"
    },
    "issue.labeled:todo": {
      flow: "issue/poc",
      description: "Build a failing-first PoC for every maintainer-accepted TODO"
    },
    "change.opened": {
      flow: ["checks/review", "uphill"],
      description: "Review every Change across VibeLang lenses and run Lighthouse backpressure audit"
    },
    "change.updated": {
      flow: ["checks/review", "uphill"],
      description: "Re-review every updated Change and refresh Lighthouse backpressure scores"
    },
    "github.push:main": {
      flow: ["uphill", "wiki"],
      description: "Refresh Lighthouse audit scores and synchronize the repository wiki when main advances"
    },
    "schedule:17 9 * * 1": {
      flow: "ci-health",
      description: "Weekly Monday CI health, flakiness, and target timing audit"
    },
    "schedule:0 6 * * *": {
      flow: "uphill",
      description: "Daily Lighthouse backpressure score check across compiler, starter, and docs"
    }
  },
  github: S.Github.Policy({
    mirror: "push",
    issues: "two-way",
    changes: "land",
    maintainers: ["roninjin10"],
    protectedPaths: [
      ".smithers",
      ".github",
      ".agents/uphill",
      "PACKAGE.ts",
      "packages/PACKAGE.ts",
      "scripts/release",
      "packages/compiler/package.json",
      "scripts/ci.sh",
      "docs/design/src",
      "AGENTS.md",
      "MAINTAINERS.md",
      "CONTRIBUTING.md"
    ]
  }),
  machine: {
    vcpus: 4,
    memoryMiB: 8192,
    tools: ["node", "bun", "jj", "npm"]
  },
  issueViews: [
    { id: "accepted", title: "Accepted", state: "open", labels: ["accepted"] },
    { id: "needs-repro", title: "Needs repro", state: "open", labels: ["needs-repro"] },
    { id: "good-first-issue", title: "Good first issues", state: "open", labels: ["good first issue"] },
    { id: "bugs", title: "Bugs", state: "open", labels: ["bug"] },
    { id: "in-progress", title: "In progress", state: "open", labels: ["in-progress"] },
    { id: "docs", title: "Documentation", state: "open", labels: ["documentation"] }
  ],
  issueTransitions: [
    { id: "accept", title: "Accept for discussion", to: "accepted", actor: "person" },
    { id: "needs-repro", title: "Request reproduction", to: "needs-repro", actor: "anyone" },
    { id: "start-work", title: "Mark in progress", from: "accepted", to: "in-progress", actor: "anyone" },
    { id: "commit-planned", title: "Commit maintainer plan", to: "commitment: committed", actor: "person" },
    { id: "commit-open", title: "Open for community PR", to: "commitment: open", actor: "person" }
  ]
})

export const homeDefinition = {
  docs: "https://vibelang.sh/llms.txt",
  contributors: "role" as const,
  sections: [
    {
      title: "Today",
      audience: "maintainer",
      blocks: [
        {
          type: "action",
          flow: "branch.new",
          title: "New branch",
          key: "b"
        },
        {
          type: "action",
          flow: "uphill",
          title: "Run Lighthouse audit",
          key: "u"
        },
        {
          type: "action",
          flow: "wiki",
          title: "Refresh Obsidian wiki",
          key: "w"
        },
        {
          type: "issues"
        },
        {
          type: "stack",
          title: "Mythical stack"
        },
        {
          type: "runs",
          title: "Recent runs"
        },
        {
          type: "flows",
          title: "Factory flows"
        },
        {
          type: "links",
          title: "Maintainer controls",
          links: [
            {
              label: "Live Factory",
              url: "https://smithers.sh/smithersai/vibelang/-/factory"
            },
            {
              label: "Wiki and Mythical History",
              url: "https://smithers.sh/smithersai/vibelang/-/wiki"
            },
            {
              label: "Cloud MCP Endpoint",
              url: "https://smithers.sh/smithersai/vibelang/mcp"
            },
            {
              label: "GitHub Mirror and Releases",
              url: "https://github.com/smithersai/vibelang/actions"
            }
          ]
        }
      ]
    },
    {
      title: "Contribute",
      audience: "contributor",
      blocks: [
        {
          type: "code",
          title: "Set up",
          language: "sh",
          code: "sh scripts/setup.sh"
        },
        {
          type: "cards",
          title: "How a change lands",
          cards: [
            {
              title: "Report a reproducible bug",
              text: "Include a minimal reproduction to avoid the needs-repro label."
            },
            {
              title: "Wait for accepted",
              text: "A maintainer opens discussion. Check timeline (weeks/months/unscheduled) and commitment (committed/open/undecided)."
            },
            {
              title: "Try the proof of concept",
              text: "Check out and run the maintainer's linked draft PR: poc: #123 for issue 123."
            },
            {
              title: "Open one focused PR per accepted issue",
              text: "A person merges. Agents never approve or merge."
            }
          ]
        },
        {
          type: "text",
          title: "Untrusted runs and shared cache trust",
          text: "Contributors are encouraged to run local checks, Uphill Lighthouse audits, and untrusted sandbox builds freely with read-only hits from the shared Smithers Cloud object store. Only trusted maintainer runs and controlled sandboxes can publish trunk cache entries or satisfy merge gates."
        },
        {
          type: "code",
          title: "Run Lighthouse backpressure audit locally",
          language: "sh",
          code: "bun scripts/audit/run-audit.ts"
        },
        {
          type: "links",
          title: "Where to ask",
          links: [
            {
              label: "Issues",
              url: "https://github.com/smithersai/vibelang/issues"
            },
            {
              label: "Smithers Factory",
              url: "https://smithers.sh/smithersai/vibelang/-/factory"
            },
            {
              label: "Wiki and Mythical History",
              url: "https://smithers.sh/smithersai/vibelang/-/wiki"
            },
            {
              label: "Docs",
              url: "https://vibelang.sh"
            },
            {
              label: "Connect Agent via MCP",
              url: "https://smithers.sh/smithersai/vibelang/mcp"
            }
          ]
        },
        {
          type: "prompt",
          title: "Ask about the code",
          placeholder: "Ask about VibeLang's compiler…"
        }
      ]
    },
    {
      audience: "everyone",
      blocks: [
        {
          type: "hero",
          title: "VibeLang",
          tagline: "TypeScript with project-selected language plugins.",
          text: "VibeLang starts with ordinary TypeScript. Projects can add language plugins through a configuration file.",
          actions: [
            { label: "Read the guide", url: "https://vibelang.sh" },
            { label: "0.0.x source", url: "https://github.com/smithersai/vibelang/tree/maintenance/0.0.x" }
          ]
        },
        {
          type: "cards",
          title: "Public Smithers Cloud Factory",
          cards: [
            {
              label: "Factory",
              title: "Live Coding Factory",
              text: "Inspect public TODOs, compiler reviews, merge queue, and live flows built on Smithers Cloud.",
              url: "https://smithers.sh/smithersai/vibelang/-/factory"
            },
            {
              label: "Wiki",
              title: "Obsidian Wiki and Mythical History",
              text: "Browse backlinked architecture notes, VIP decisions, and the full mythical history of VibeLang.",
              url: "https://smithers.sh/smithersai/vibelang/-/wiki"
            },
            {
              label: "MCP",
              title: "Bring Your Own Agent",
              text: "Attach Claude Code, Codex, Antigravity, or Cursor over OAuth 2.1 Streamable HTTP MCP.",
              url: "https://smithers.sh/smithersai/vibelang/mcp"
            },
            {
              label: "Backpressure",
              title: "Lighthouse Quality Audit",
              text: "Continuous checks on the core package, starter, documentation and repository trust policy.",
              url: "https://github.com/smithersai/vibelang/actions/workflows/uphill.yml"
            }
          ]
        },
        {
          type: "releases",
          title: "Releases",
          releases: [
            {
              name: "vibelang@0.0.16",
              url: "https://www.npmjs.com/package/vibelang/v/0.0.16",
              date: "2026-12-05",
              summary: "Repositioned around vibing your own language, VIP-83 brand declarations, VIP-84 project file types proposal, VIP-76..82, and vibelang-runtime/total."
            },
            {
              name: "vibelang@0.0.15",
              url: "https://www.npmjs.com/package/vibelang/v/0.0.15",
              date: "2026-11-29",
              summary: "Semver effect@^4.1.0 support, Effect UI starter and showcase apps, browser Playground, schema data (VIP-74), and tagged catch (VIP-75)."
            },
            {
              name: "vibelang@0.0.14",
              url: "https://www.npmjs.com/package/vibelang/v/0.0.14",
              date: "2026-11-26",
              summary: "120+ compiler and runtime fixes, SVG user guides, and Smithers Cloud public factory switchover."
            },
            {
              name: "vibelang@0.0.13",
              url: "https://www.npmjs.com/package/vibelang/v/0.0.13",
              date: "2026-11-13",
              summary: "The first alpha release."
            },
            {
              name: "vibelang@0.0.1",
              url: "https://www.npmjs.com/package/vibelang/v/0.0.1",
              date: "2026-10-18",
              summary: "The first release on npm."
            }
          ],
          more: {
            label: "All versions",
            url: "https://www.npmjs.com/package/vibelang?activeTab=versions"
          }
        },
        {
          type: "prompt" as const,
          title: "Questions about VibeLang?",
          placeholder: "Ask about this repository…"
        }
      ]
    }
  ]
} as const
