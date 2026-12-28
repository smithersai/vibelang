import { Smithers as S } from "@smthrs/targets"

const node = S.Host.bin("node")
const compiler = S.Filegroup({
  srcs: [
    ...S.glob([
      "compiler/core/**",
      "compiler/bin/vibelang",
      "compiler/skills/**",
      "compiler/test/core/**",
      "compiler/package*.json",
      "compiler/README.md",
      "compiler/LICENSE"
    ]),
    S.file("//scripts/release/npm-pack.mjs")
  ]
})
const starter = S.Filegroup({
  srcs: [
    ...S.glob([
      "create-vibelang/bin/**",
      "create-vibelang/template/**",
      "create-vibelang/test/**",
      "create-vibelang/package*.json",
      "create-vibelang/README.md",
      "create-vibelang/LICENSE"
    ]),
    S.file("//scripts/testing/property.mjs"),
    S.file("//scripts/testing/property-slice.mjs")
  ]
})

export const Package = S.Package({
  targets: {
    "compiler-sources": compiler,
    "starter-sources": starter,
    "compiler-test": S.Shell.Test({
      summary: "Check the upstream TypeScript frontend, runtime, editor and project-configured plugins.",
      shell: "node --test packages/compiler/test/core/*.test.mjs",
      data: [
        compiler,
        S.file("create-vibelang/package.json"),
        S.file("//scripts/release/npm-pack.mjs"),
        S.file("//.github/workflows/core.yml"),
        S.file("//docs/user/src/setup/language-plugins.md"),
        S.file("//site/src/components/play/dialect.mjs"),
        S.file("//scripts/legacy-forms.mjs"),
        S.file("//PACKAGE.ts"),
        S.file("PACKAGE.ts")
      ],
      tools: [node],
      sandbox: "none",
      timeout: "10m"
    }),
    "starter-test": S.Shell.Test({
      summary: "Verify the plain TypeScript starter.",
      shell: "node --test packages/create-vibelang/test/*.test.mjs",
      data: [starter, compiler],
      tools: [node],
      sandbox: "none",
      timeout: "5m"
    })
  }
})
