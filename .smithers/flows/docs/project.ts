/**
 * The source of CONTRIBUTING.md, MAINTAINERS.md, AGENTS.md and packages/create-vibelang/template/AGENTS.md.
 * Edit this file, then run `bun run docs:generate` in .smithers/. `{{name}}` inserts a fact below.
 */
export interface Section { readonly heading: string; readonly body: string }
export interface Document { readonly title: string; readonly intro: string; readonly sections: readonly Section[] }

const repo = "https://github.com/smithersai/vibelang";

export const facts = {
  name: "VibeLang",
  issues: `${repo}/issues`,
  newIssue: `${repo}/issues/new/choose`,
  newBug: `${repo}/issues/new?template=bug.yml`,
  newIdea: `${repo}/issues/new?template=idea.yml`,
  // Language proposals go to the factory, a new implementation with no compiler yet.
  factory: "https://lang.smithers.sh",
  newQuestion: `${repo}/issues/new?template=question.yml`,
  // The starter's docs index complements the packaged skill.
  languageRules: "https://vibelang.sh/llms.txt",
  skill: "packages/compiler/skills/vibelang/SKILL.md",
  setup: "npm run setup",
  e2e: "sh scripts/e2e.sh",
  merge: "Maintainers land their own work on `vibe`. `main` advances only to a commit on `vibe` whose post-merge checks passed, with no failing commit below it. Outside contributions arrive as pull requests. Independent AI review by Fable or another reviewer is sufficient. Authorized agents may land changes after checks pass.",
  generated: "CONTRIBUTING.md, MAINTAINERS.md and both AGENTS.md files come from `.smithers/flows/docs/project.ts`, except the starter's Essentials, which come from `docs/user/llms-essentials.md`. Edit the source, then run `bun run docs:generate` in `.smithers/`",
  style: "Follow the surrounding code and each package's configuration. Format Go with gofmt. Keep TypeScript and VibeLang examples consistent with nearby files, and don't reformat unrelated code.",
  noOwnFixes: "VibeLang ships no quick fixes or codemods of its own before its first release. TypeScript's built-in code fixes remain available.",
  secrets: "Never put credentials or private user content in fixtures, logs or issues."
} as const;

export const layout: readonly (readonly [path: string, responsibility: string])[] = [
  ["`packages/compiler/core/`", "TypeScript host, plugin API, editor and runtime"],
  ["`packages/compiler/test/core/`", "Compiler, editor and runtime regressions"],
  ["`packages/create-vibelang/`", "Plain TypeScript scaffold and its source template"],
  ["`editors/`", "Editor integrations"],
  ["`docs/user/`, `site/`", "Documentation sources and website"],
  ["`scripts/`", "Setup, consumer tests and cross-repository composition checks"]
];

export const tests: readonly (readonly [change: string, command: string])[] = [
  ["Compiler and language service", "`npm test`"],
  ["Packed consumer installation", "`sh scripts/e2e.sh`"],
  ["Starter", "`npm ci --prefix packages/create-vibelang && npm test --prefix packages/create-vibelang`"],
  ["Website", "`npm ci --prefix site && npm run docs:build`"],
  ["Plugin composition", "See [the cross-repository test command](docs/maintainers/modular-compiler.md)"]
];

export const labels: readonly (readonly [label: string, meaning: string])[] = [
  ["`bug`", "A bug report, from the bug form"],
  ["`enhancement`", "An idea, from the idea form"],
  ["`question`", "A question, from the question form"],
  ["`documentation`", "Guide, reference or example work"],
  ["`needs-repro`", "The report has no reproduction that shows the bug on the latest version"],
  ["`accepted`", "Accepted for discussion; a maintainer links its proof of concept"],
  ["`timeline: weeks`", "A maintainer expects it to land within weeks"],
  ["`timeline: months`", "A maintainer expects it to land within months"],
  ["`timeline: unscheduled`", "No estimate yet"],
  ["`commitment: committed`", "Maintainers plan to build it"],
  ["`commitment: open`", "Maintainers would merge a good implementation but don't plan to build it"],
  ["`commitment: undecided`", "Under discussion; it may be declined"],
  ["`good first issue`", "A bounded task with a clear result and test"],
  ["`in-progress`", "Someone is working on it"],
  ["`duplicate`, `invalid`, `wontfix`", "Closing reasons; say why and link what replaces it"]
];

export const releaseSteps: readonly string[] = [
  "Keep the development packages private until a maintainer authorizes a release.",
  "Check the packed consumer installation, plugin repositories and composition matrix on the release candidate.",
  "Document the supported upstream compiler, plugin versions and migration limits."
];

export const contributing: Document = {
  title: "Contributing to {{name}}",
  intro: "Bug reports with a minimal reproduction, docs fixes and focused pull requests are welcome here. Propose a change to the language at the [{{name}} factory]({{factory}}): its repository is a new implementation of {{name}} with no compiler yet, so an accepted proposal there does not change the compiler published from this repository. {{name}} is v0, so the language still changes in breaking ways.\n\n{{noOwnFixes}}",
  sections: [
    {
      heading: "How work moves",
      body: `1. **Open an issue.** A [bug report]({{newBug}}) needs a minimal reproduction: the smallest program and command that show the bug on the latest version. A change to the language starts as a proposal at the [factory]({{factory}}), not as an issue here.
2. **A maintainer accepts it for discussion.** The \`accepted\` label opens the design discussion. A \`timeline:\` label gives the maintainer's estimate of when it could land, and a \`commitment:\` label says whether maintainers plan to build it. See [the labels](MAINTAINERS.md#labels).
3. **Accepted issues get a proof of concept.** When a maintainer accepts an issue, they link a proof of concept as a draft pull request titled \`poc: #<n>\` that you can check out and run. Everyone can try it before the design is settled. It is a starting point, not a merge candidate.
4. **Open a pull request** that links the accepted issue. A typo fix needs no issue.`
    },
    {
      heading: "Set up",
      body: `Install a supported Node version and npm. Run {{setup}} from the repository root. The development compiler uses the unmodified TypeScript 6.0.3 package. See [the modular compiler notes](docs/maintainers/modular-compiler.md).`
    },
    { heading: "Find your way around", body: "{{layout}}" },
    {
      heading: "Test your change",
      body: `{{tests}}

Report the commands and versions you used. When changing syntax, test in its owning plugin repository and with other enabled plugins.`
    },
    {
      heading: "Pull requests",
      body: `1. Link the accepted issue: \`Closes #123\`.
2. Change one thing. Add a test that fails without the change, and update the examples and diagnostics it affects. Every fix commit must add a change entry file in \`docs/user/changes/\` (one kebab-case \`.md\` file per fix, or \`<topic>.upgrade.md\` for upgrade rows; see [docs/user/changes/README.md](docs/user/changes/README.md)) instead of editing \`release-notes.md\` directly, and update every doc page its change affects, in the same commit. If the bug is listed under \`Known bugs\`, remove that line and add its change entry in the same commit.
3. Describe the behavior before and after, any syntax or API break, and the commands you ran with their results.
4. Open a draft for early feedback. {{merge}}

Before submitting, fetch and rebase onto current \`vibe\`, then run \`smthrs ci //:release-notes\` from the repository root. Describe each user-facing symptom and its corrected behavior in plain words, once. This checks duplicate fixes and internal-only wording even while the candidate is unreleased. It uses the recorded publication data; no registry query is needed for this per-change check.

After publishing, fold any remaining change entries with \`node docs/tools/release-changes.mjs --fold\`, finalize that release's heading and record npm's actual version with \`node docs/tools/release-history.mjs --record\`, then start a \`## <next version> (unreleased)\` section in [the release notes](docs/user/src/setup/release-notes.md), with a \`### Bugs fixed since <last published version>\` heading. Repository release pins follow the compiler manifest. Website builds use npm latest, its published platforms and its runtime's Effect pin; an explicit release-version override supports rehearsals.`
    },
    {
      heading: "Style",
      body: `{{style}} Tests assert behavior, including rejected programs and their diagnostics. {{secrets}}

{{generated}}.`
    },
    {
      heading: "First contributions",
      body: `Start with [good first issues]({{issues}}?q=is%3Aopen+label%3A%22good+first+issue%22) or [documentation]({{issues}}?q=is%3Aopen+label%3Adocumentation). A reduced reproduction of a reported bug or a correction to a guide is a full contribution. Ask on the issue before you start a large change.`
    },
    {
      heading: "Questions and security",
      body: `Ask with the [question form]({{newQuestion}}). Report a vulnerability privately, never in an issue: see [SECURITY.md](.github/SECURITY.md).`
    }
  ]
};

export const maintainers: Document = {
  title: "Maintaining {{name}}",
  intro: "Maintainers triage issues, accept work for discussion, review pull requests and ship releases.",
  sections: [
    {
      heading: "Maintainers",
      body: `| Maintainer | Areas |
| --- | --- |
| Will Cory, [@roninjin10](https://github.com/roninjin10) | Everything: language, compiler, runtime, editors, docs, releases and security reports |

Add a maintainer here, with their areas and a backup, when they agree to review those areas. Commit history doesn't make someone an owner.`
    },
    {
      heading: "Triage",
      body: `Give every new issue one outcome:

- **Needs a reproduction.** If a bug report's reproduction is missing or doesn't show the bug on the latest version, add \`needs-repro\` and say what is missing.
- **Accepted.** Add \`accepted\`, one \`timeline:\` label and one \`commitment:\` label. Then open a proof of concept as a draft pull request titled \`poc: #<n>\`, where \`<n>\` is the issue number, and link it on the issue. It shows one way the change could work and stays a draft; the real change comes in its own pull request.
- **Closed.** Use \`duplicate\`, \`invalid\` or \`wontfix\`, with a reason and a link.

Classify a reproduced bug as a compiler crash, a wrong emitted program, a wrong diagnostic or a docs error. An install failure or a wrong emitted program blocks the next release until a maintainer assesses it.

Timeline and commitment labels state a maintainer's current belief, not a promise. When the belief changes, change the label and say why on the issue.`
    },
    { heading: "Labels", body: "{{labels}}" },
    {
      heading: "Review and merge",
      body: `Keep each change focused on one accepted issue, with a test that fails without the change, the checks it affects, and updated docs. Syntax, emitted declarations, runtime semantics and diagnostics need a compatibility review. {{generated}}.

{{merge}} Never rewrite \`main\`'s history or republish a package version.`
    },
    {
      heading: "Release process",
      body: `{{releaseSteps}}`
    },
    {
      heading: "Security reports",
      body: "Reports arrive through GitHub's private vulnerability reporting; see [SECURITY.md](.github/SECURITY.md). If exploit details appear in a public issue, hide them and continue in a private advisory. A maintainer coordinates the fix, the advisory and the release."
    },
    {
      heading: "Benchmark claims",
      body: "Publish a performance or token claim only with a public, reproducible method: pinned versions, inputs, units, results and limits. The README's [token comparison](.smithers/token-compare/README.md) is the model. Keep held-out tasks, hidden tests and transcripts private; a private benchmark is not public evidence."
    }
  ]
};

/** The root AGENTS.md, for agents working on this repository. Every line costs tokens on every turn. */
export const agents: Document = {
  title: "{{name}} repository",
  intro: `Before writing or reviewing a \`.vibe\` file, read {{skill}} ({{skillTokens}} tokens): the TypeScript defaults and the project-selected plugin model. The full docs are https://vibelang.sh/llms.txt.

Compiler model: \`docs/maintainers/modular-compiler.md\`. Process: CONTRIBUTING.md.

- Work on one accepted issue. Add a test that fails without your change; host behavior gets a regression in \`packages/compiler/test/core/\` and plugin syntax gets a regression in its owning repository.
- Run \`{{e2e}}\` for install, compiler, runtime or starter changes. Report exact results, including failures and checks you couldn't run.
- {{noOwnFixes}}
- A file that says it is generated changes only through its source.
- Match nearby code, format Go with gofmt, and don't reformat unrelated code.
- {{secrets}}
- Follow the [Uphill rules](.agents/uphill/rules.md), which \`uphill rules --write\` rewrites from each metric's description: @.agents/uphill/rules.md
- Independent AI review by Fable or another reviewer is sufficient. Authorized agents may land changes after checks pass.`,
  sections: [
    // Will, 2026-11-02 23:55Z: "vibe is where work happens main is where productionized version of it lands ... It's like
    // a never ending stacked pr. Write this in agent Md".
    {
      heading: "vibe and main",
      body: `Work happens on \`vibe\`, and \`main\` is the productionized version. Treat \`vibe\` as one never-ending stacked PR:

1. Land work on \`vibe\` right away. A red \`vibe\` is normal and blocks nobody.
2. Take the first commit on \`vibe\`, or rebase so the commit you want is first, and make it green by amending it in place.
3. Rebase the rest of \`vibe\` onto it, and meanwhile land the green commit on \`main\`.
4. Repeat for the next commit on \`vibe\`.

\`main\` only moves forward, to green commits, and is never rewritten. Base new work on \`vibe\`. Build toolchains from \`main\` unless you need a commit that's only on \`vibe\`, and say so when you do.`
    },
    {
      heading: "Coding factory, MCP, wiki, and backpressure",
      body: `- Follow \`.smithers/instructions/mcp-agent.md\` for authenticated MCP access (issues, PRs, TODOs, docs, flows) and one-time-use sandbox credentials via \`bun .smithers/scripts/mint-sandbox-auth.ts\` (mode-600 files only, never on argv).
- Project \`.smithers/FACTORY.ts\` via \`bun .smithers/scripts/project-factory.ts --write\` and verify the \`//.smithers:factory-suite\` targets.
- Read and maintain the Obsidian-compatible repository wiki and Mythical History in \`docs/wiki/\` (\`bun .smithers/scripts/wiki.ts --check\`).
- Run \`bun scripts/audit/run-audit.ts\` to generate the Lighthouse-style backpressure audit report. Untrusted runs use read-only remote cache hits and never publish trunk cache entries or skip gates.`
    }
  ]
};

/** packages/create-vibelang/template/AGENTS.md, copied into every new app. It carries docs/user/llms-essentials.md verbatim and stays under 2 KB. */
export const starterAgents = {
  title: "{{name}} project",
  intro: "Run the project check and build scripts. {{languageRules}}\n\nRead `node_modules/vibelang/skills/vibelang/SKILL.md` before .vibe edits."
} as const;
