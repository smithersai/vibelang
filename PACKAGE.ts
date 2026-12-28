import { Smithers as S } from "@smthrs/targets"
import { Package as Packages } from "./packages/PACKAGE.ts"

const docs = S.Filegroup({
  srcs: S.glob([
    "README.md",
    "LICENSE",
    "package.json",
    "docs/design/**",
    "docs/user/inventory.md",
    "docs/user/src/**",
    "docs/user/changes/**",
    "docs/tools/release-*.mjs",
    "docs/user/llms-essentials.md",
    "site/src/**",
    "site/scripts/**",
    "site/*.json",
    "site/*.ts",
    "site/patches/**",
    "site/public/**"
  ])
})
const node = S.Host.bin("node")
const workerTests = S.Shell.Test({
  summary: "Exercise booking delivery, private diagnostics, setup failures and domain redirects offline.",
  shell: "node --test docs/intake/*.test.mjs docs/redirect/*.test.mjs",
  data: [S.Filegroup({ srcs: S.glob(["docs/intake/*", "docs/redirect/*"]) })],
  tools: [node],
  sandbox: "none"
})
const docsCheck = S.Shell.Test({
  summary: "Build the documentation and check the rendered homepage, onboarding and plugin guide.",
  shell: "npm run build --prefix site",
  // The build type checks its views with this compiler and serves its skill.
  data: [docs, Packages["compiler-sources"]],
  tools: [node, S.Host.bin("npm")],
  sandbox: "none",
  timeout: "15m"
})
const packedInstall = S.Shell.Test({
  summary: "Create an app from the packed starter and execute it with the packed compiler.",
  shell: "sh scripts/e2e.sh",
  data: [S.file("scripts/e2e.sh"), Packages["compiler-sources"], Packages["starter-sources"]],
  tools: [node, S.Host.bin("npm")],
  sandbox: "none",
  timeout: "10m"
})
export const Package = S.Package({
  targets: {
    "docs-sources": docs,
    "wiki-notes": S.Filegroup({ srcs: [S.glob("docs/wiki/**/*.md")] }),
    "agent-eval-fixtures": S.Filegroup({ srcs: [S.glob("scripts/agent-evals/**")] }),
    "docs-check": docsCheck,
    "worker-tests": workerTests,
    "release-notes": S.Shell.Test({
      summary: "Validate unreleased change entries and the assembled notes before submission.",
      shell: "node --test docs/tools/release-changes.test.mjs",
      data: [
        S.file("docs/tools/release-changes.mjs"),
        S.file("docs/tools/release-changes.test.mjs"),
        S.file("docs/tools/release-publication-checks.mjs"),
        S.file("packages/compiler/package.json"),
        S.file("docs/user/src/setup/release-notes.md"),
        S.Filegroup({ srcs: [S.glob("docs/user/changes/**")] })
      ],
      tools: [node],
      sandbox: "none"
    }),
    "packed-install": packedInstall,
    "core-suite": S.Suite({
      summary: "Check language core, starter, and project documentation.",
      tests: [Packages["compiler-test"], Packages["starter-test"], docsCheck, workerTests]
    })
  }
})
