import { workspaceInputPaths } from "../../scripts/testing/workspace-inputs.mjs"
import { readdirSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Smithers as S } from "@smthrs/targets"
import { Package as Packages } from "../../packages/PACKAGE.ts"
import { Package as Typescript } from "../PACKAGE.ts"

// One cached test per compiler case: `//typescript/vibelang:<case>` runs
// `harness.mjs <case>`, keyed on the compiler binary's target, the runtime's
// dist/, the Effect install, the harness, and the case directory's own files.
// A change to one case reruns that case; a compiler change reruns them all.
// The compiler and the runtime are declared inputs, so a target cannot run an
// earlier build; --allow-stale keeps the harness's modification-time check,
// which a checkout or a cache restore can trip, from refusing a current one.
// `smthrs test //typescript/vibelang/...` runs the suite.
const casesDir = join(dirname(fileURLToPath(import.meta.url)), "cases")
const cases = readdirSync(casesDir)
  .filter((name) => existsSync(join(casesDir, name, "tsconfig.json")))
  .sort()

// The native controls use the older Effect pin from the specification.
const referenceDir = "typescript/vibelang/.cache/stock-reference"
const referenceInstall = S.Shell.Build({
  summary: "Install the locked stock TypeScript and Effect case controls.",
  shell: `mkdir -p ${referenceDir} && cp typescript/vibelang/cases/reference-install/package*.json ${referenceDir}/ && ` +
    `cd ${referenceDir} && npm ci --ignore-scripts --no-audit --no-fund && ` +
    `node -e 'require("node:fs").writeFileSync("reference-ready.json", JSON.stringify(require("./package.json").dependencies))'`,
  data: [S.file("cases/reference-install/package.json"), S.file("cases/reference-install/package-lock.json")],
  tools: [S.Host.bin("npm"), S.Host.bin("node")],
  outDirs: [".cache/stock-reference"],
  sandbox: "none",
  timeout: "5m"
})
const referenceEnv = "VIP7_REFERENCE_CACHE=$PWD/vibelang/.cache/stock-reference " +
  "EFFECT_TWIN_NODE_MODULES=$PWD/vibelang/.cache/stock-reference/node_modules " +
  "VIBELANG_MATCH_REFERENCE_NODE_MODULES=$PWD/vibelang/.cache/stock-reference/node_modules "

// What every case reads besides its own directory. EFFECT_NODE_MODULES is
// experiments/node_modules, installed from experiments/bun.lock (the merge
// queue links it to a shared install of the same pinned Effect release).
const shared = [
  referenceInstall,
  Typescript.compiler,
  Packages["compiler-native"],
  Packages["runtime-dist"],
  Packages["runtime-published"],
  S.file("//packages/runtime/bun.lock"),
  S.file("//experiments/package.json"),
  S.file("//experiments/bun.lock"),
  S.glob("*.mjs"),
  S.glob("test/**"),
  S.glob("tests/**"),
  S.file("harness-command.mjs"),
  S.file("late-start-scheduler.mjs"),
  S.file("lsp-connection.mjs"),
  S.file("lsp-framing.mjs"),
  S.file("cases/package.json"),
  S.glob("cases/*.mjs"),
  S.file("//scripts/api-identity.mjs"),
  S.file("//scripts/api-identity-nominal.mjs"),
  S.file("//docs/tools/package.json"),
  S.file("//docs/tools/bun.lock"),
  S.file("//packages/compiler/bin/vibelang"),
  S.file("//packages/compiler/binary.mjs"),
  S.file("//packages/compiler/compiler-override.mjs"),
  S.file("//packages/compiler/format.mjs"),
  S.file("//packages/compiler/package.json"),
  S.file("//packages/compiler/bun.lock")
]

// A label names a target with letters, digits, `_` and `-`; a case name's
// dots become `_`.
const label = (name: string) => name.replaceAll(".", "_")

const workspaceFiles = (pattern: string) => workspaceInputPaths(pattern).map(path => S.file("//" + path))

const targets: Record<string, ReturnType<typeof S.Shell.Test>> = {}
for (const name of cases) {
  targets[label(name)] = S.Shell.Test({
    summary: `Compile and run the compiler case ${name}.`,
    shell: "cd typescript && " + referenceEnv + "EFFECT_NODE_MODULES=$PWD/../experiments/node_modules " +
      `VIBELANG_RUNTIME=$PWD/../packages/runtime node vibelang/harness.mjs --allow-stale --isolated --verbose ${name}`,
    data: [
      ...shared,
      ...(name === "tooling-format-tool-inputs" ? [Packages["tooling-adapter-srcs"]] : []),
      ...(name === "imported-diagnostic-reference" ? [
        S.file("//docs/design/src/007-tooling.md"),
        S.file("//docs/design/inventory/lint-codes.json"),
        ...workspaceFiles("typescript/tsc/internal/effecttsgo/internal/rules/*.go")
      ] : []),
      // The case compiles chapter 7's explicit-import example verbatim.
      ...(name === "tooling-config-prelude-off-imports" ? [S.file("//docs/design/src/007-tooling.md")] : []),
      ...(name === "error-nominal-literal-key-migration" || name === "error-nominal-fieldless-key-migration"
        ? [S.file("error-key-migration.mjs")] : []),
      ...(name.startsWith("member-readonly-migration-") ? [S.file("member-readonly-upgrade.mjs")] : []),
      S.glob(`cases/${name}/**`)
    ],
    tools: [S.Host.bin("node")],
    sandbox: "none",
    timeout: "5m"
  })
}

// Keep the startup regressions deterministic in the regular compiler suite.
// This aggregate overlaps per-case targets: keep its installs and emits private.
const startupCases = ["uninterruptible-using", "fork-named-region", "fork-arrow-body", "scopes-fork", "ch07-concurrency"]
targets["fork-late-start"] = S.Shell.Test({
  summary: "Fork lifetime checks wait for child readiness under delayed scheduling.",
  shell: "cd typescript && " + referenceEnv + "EFFECT_NODE_MODULES=$PWD/../experiments/node_modules " +
    "VIBELANG_RUNTIME=$PWD/../packages/runtime node vibelang/harness.mjs --allow-stale --isolated --late-start --verbose " + startupCases.join(" "),
  data: [...shared, ...startupCases.map((name) => S.glob(`cases/${name}/**`))],
  tools: [S.Host.bin("node")],
  sandbox: "none",
  timeout: "5m"
})

// Real cases execute against a chmod read-only checkout and compare every
// copied path before and after. Keep confinement independently reproducible.
targets["harness-readonly"] = S.Shell.Test({
  summary: "Compiler cases keep all generated files outside a read-only checkout.",
  shell: "EFFECT_NODE_MODULES=$PWD/experiments/node_modules " +
    "VIBELANG_RUNTIME=$PWD/packages/runtime node --test typescript/vibelang/harness-readonly.test.mjs",
  data: [
    ...shared, S.file("harness-readonly.test.mjs"), Packages["tooling-adapter-srcs"],
    ...["uninterruptible-using", "conditional-record-environment", "vibelang-config", "ambient-schema-data-owner.fail",
      "tooling-format-lsp-sidecar", "appendix-interim-ek4202-ek4406-unreached", "ek4401-fix.fail"]
      .map((name) => S.glob(`cases/${name}/**`)),
    S.file("//typescript/tsc/internal/vibelangfuzz/testdata/fuzz/FuzzCompile/appendix-ek4202-complete-project")
  ],
  tools: [S.Host.bin("node")],
  sandbox: "none",
  timeout: "5m"
})

// The editor smoke shares the graph's compiler and runtime outputs. Its shell
// only links the fixture: it must not rebuild or mutate dependencies another
// target is reading. The compiler key includes the Go language service.
// Editor formatting runs packages/compiler/format.mjs, which loads the dprint
// plugin compiler-native writes beside it.
targets["lsp-smoke"] = S.Shell.Test({
  summary: "Headless language-server checks: diagnostics, hovers, quick fixes, refactors and watching.",
  shell: "EFFECT_NODE_MODULES=$PWD/experiments/node_modules " +
    "VIBELANG_RUNTIME=$PWD/packages/runtime sh typescript/vibelang/lsp-smoke.sh --no-build",
  data: [
    Typescript.compiler,
    Packages["compiler-native"],
    Packages["runtime-dist"],
    Packages["runtime-published"],
    S.file("//packages/compiler/format.mjs"),
    S.file("//packages/compiler/cache.mjs"),
    S.file("//packages/compiler/temporary.mjs"),
    S.file("//packages/compiler/package.json"),
    S.file("//packages/compiler/bun.lock"),
    S.file("//packages/runtime/bun.lock"),
    S.file("//experiments/package.json"),
    S.file("//experiments/bun.lock"),
    S.file("lsp-smoke.sh"),
    S.file("lsp-smoke.mjs"),
    S.file("lsp-format-shape.mjs"),
    S.file("lsp-connection.mjs"),
    S.file("lsp-framing.mjs"),
    S.glob("lsp-fixture/**")
  ],
  tools: [S.Host.bin("node")],
  sandbox: "none",
  timeout: "10m"
})

// These controls exercise the parity oracle itself using real stock
// TypeScript declarations and Effect Exit values, without building VibeLang.
targets["coverage-twin-oracle"] = S.Shell.Test({
  summary: "Coverage parity rejects mismatched success, error, services and Exit values.",
  shell: "EFFECT_NODE_MODULES=$PWD/experiments/node_modules " +
    "node --test typescript/vibelang/coverage-twin.test.mjs",
  data: [
    S.file("coverage-twin.test.mjs"),
    S.file("test/coverage-twin.mjs"),
    S.file("//experiments/package.json"),
    S.file("//experiments/bun.lock"),
    S.file("//packages/runtime/package.json")
  ],
  tools: [S.Host.bin("node")],
  sandbox: "none",
  timeout: "5m"
})

// Expected replacement advice must match the compiler's replacement tables,
// read as files; the case suite that checks it needs a built compiler.
targets["case-advice-examples"] = S.Shell.Test({
  summary: "Every case quotes EK4402 replacement advice that the compiler's tables still hold.",
  shell: "node --test typescript/vibelang/case-advice-examples.test.mjs",
  data: [
    S.file("case-advice-examples.test.mjs"),
    S.glob("cases/*/expected/messages.txt"),
    ...workspaceFiles("typescript/tsc/internal/vibelang/*.go")
  ],
  tools: [S.Host.bin("node")],
  sandbox: "none",
  timeout: "2m"
})

// The VIP-43 prove cases name a file of their temporary project by its path
// in the project. vibelang prove prints it relative to the runner's directory,
// which differs between a checkout and --isolated scratch, so this runs the
// cases' helper under each layout with a stand-in command: no compiler.
targets["vip43-prove-paths"] = S.Shell.Test({
  summary: "VIP-43 prove cases name project files alike under every runner and temporary directory layout.",
  shell: "node --test typescript/vibelang/vip43-prove-paths.test.mjs",
  data: [
    S.file("vip43-prove-paths.test.mjs"),
    S.file("cases/_vip43-prove.mjs")
  ],
  tools: [S.Host.bin("node")],
  sandbox: "none",
  timeout: "2m"
})

// aot-parity/classify.mjs sorts every case into the class an ahead-of-time
// run would give it, following the branches of check() in harness.mjs. It
// reads case files only: no compiler and no AOT command. Its test reads the
// text of harness.mjs and fails when the harness reads a header or a case file
// the classifier does not account for, so the harness is an input.
const aotCaseClassInputs = S.Filegroup({ srcs: [...S.glob(["cases/*/*", "cases/*/expected/**", "cases/*/typescript/tsconfig.json"])] })
targets["aot-case-classes"] = S.Shell.Test({
  summary: "Every case has an AOT parity class, and the inventory prints whole and fails closed.",
  shell: "node --test typescript/vibelang/aot-parity/classify.test.mjs",
  data: [
    S.file("aot-parity/classify.mjs"),
    S.file("aot-parity/inventory.mjs"),
    S.file("aot-parity/classify.test.mjs"),
    S.file("harness.mjs"),
    aotCaseClassInputs
  ],
  tools: [S.Host.bin("node")],
  sandbox: "none",
  timeout: "5m"
})

/** Every file in typescript/vibelang, for the repository-wide checks. */
const tree = S.Filegroup({ srcs: [...S.glob(["**"])] })

export const Package = S.Package({ targets: { ...targets, tree, "stock-reference": referenceInstall } })
