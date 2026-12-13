import { Smithers as S } from "@smthrs/targets"
import { Package as Packages } from "./packages/PACKAGE.ts"

const docs = S.Filegroup({
  srcs: S.glob([
    "README.md",
    "docs/user/src/**",
    "docs/user/llms-essentials.md",
    "site/src/**",
    "site/scripts/**",
    "site/package*.json",
    "site/*.ts",
    "site/patches/**",
    "site/public/**"
  ])
})
const node = S.Host.bin("node")
const docsCheck = S.Shell.Test({
  summary: "Build the documentation and check the rendered homepage, onboarding and plugin guide.",
  shell: "npm run build --prefix site",
  data: [docs],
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
    "docs-check": docsCheck,
    "packed-install": packedInstall,
    "core-suite": S.Suite({
      summary: "Check language core, starter, and project documentation.",
      tests: [Packages["compiler-test"], Packages["starter-test"], docsCheck]
    })
  }
})
