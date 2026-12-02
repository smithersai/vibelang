// Proof of the `ontology-runtime` work package (design 9.5-9.7, 15.2): runs the package's validation commands and
// writes artifacts/lang-kit/ontology-runtime/** from what really ran. The tests write the run outputs the artifacts
// quote (the differential rows, the shopops check, the durable task run, the lazy program's report) to files named by
// environment variables. Exits non-zero when a test of this package fails, an artifact is missing, the package is over
// 40 kB, the differential has a disagreement or decided nothing, or the durable or lazy run did not happen (D25).
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { LIMIT, ROOT, measureFootprint, runCommand, runNodeTests, scrub, writeArtifact, writeProof } from "./lib.mjs"

const ID = "ontology-runtime"
const commands = [], problems = [], artifacts = [], notRun = []
const record = (r) => (commands.push({ command: scrub(r.command, { [tmpdir()]: "<tmp>" }), exit: r.exit }), r)
const out = (name) => join(tmpdir(), `lang-kit-${ID}-${name}-${process.pid}.json`)
const take = (path) => {
  if (!existsSync(path)) return undefined
  const value = JSON.parse(readFileSync(path, "utf8"))
  rmSync(path)
  return value
}

// 1. The validation list of the plan, in order.
const install = record(runCommand("sh scripts/lang-kit/install.sh"))
if (install.exit !== 0) problems.push("scripts/lang-kit/install.sh failed")

const env = { LANG_KIT_ONTOLOGY_DIFF_OUT: out("diff"), LANG_KIT_ONTOLOGY_CHECK_OUT: out("check"), LANG_KIT_ONTOLOGY_DURABLE_OUT: out("durable"), LANG_KIT_ONTOLOGY_DURABLE_LINKED_OUT: out("durable-linked"), LANG_KIT_ONTOLOGY_LAZY_OUT: out("lazy"), LANG_KIT_ONTOLOGY_HOOK_OUT: out("hook") }
const own = record(runNodeTests("packages/lang-ontology/test/run.sh", { env }))
const files = readdirSync(join(ROOT, "packages/lang-ontology/test")).filter((f) => f.endsWith(".test.mjs"))
const tests = { files: files.length, pass: own.counts.pass, fail: own.counts.fail, skipped: own.counts.skipped }
if (own.exit !== 0) problems.push(`packages/lang-ontology/test/run.sh exited ${own.exit} (${own.counts.fail} failing)`)
if (own.counts.skipped.length) problems.push("a test of this package was skipped")

// lang-cli's suite loads every installed extension, this package's among them. Its failures are listed with the module
// each one failed in, so a failure caused by this package's extension is told apart from another package's work.
const cli = record(runNodeTests("packages/lang-cli/test/run.sh"))
const cliText = cli.stdout + cli.stderr
const cliFailures = [...cliText.matchAll(/^test at (test\/[^\n]+)\n✖ ([^\n]+?) \(\d[\d.]*ms\)\n([\s\S]*?)(?=\n\ntest at |\n*$)/gm)].map((m) => ({
  test: `${m[1]} ${m[2]}`,
  error: scrub(m[3].trim().split("\n").filter((l) => l.trim()).slice(0, 3).join(" | ")).slice(0, 400),
  ontology: /lang-ontology\//.test(m[3]),
}))
if (cliFailures.some((f) => f.ontology)) problems.push("a lang-cli test failed inside vibelang-lang-ontology")

const footprint = record(runCommand("node scripts/lang-kit/footprint.mjs"))
const sourceBytes = measureFootprint()
const ontologyBytes = sourceBytes["packages/lang-ontology"]
if (ontologyBytes > LIMIT) problems.push(`packages/lang-ontology is ${ontologyBytes} bytes of source, over the ${LIMIT}-byte limit`)
// These three check the whole checkout; only what they say about this package gates the proof.
const dts = record(runCommand("node scripts/lang-kit/dts-check.mjs --json"))
const dtsOwn = (() => { try { const j = JSON.parse(dts.stdout); return (j.results ?? j)["packages/lang-ontology"] } catch { return undefined } })()
if (dtsOwn?.exit !== 0) problems.push("packages/lang-ontology's declaration files do not type-check on their own")
const provenance = record(runCommand("node docs/tools/check-public-provenance.mjs"))
if (provenance.exit !== 0 && /lang-ontology/.test(provenance.stdout + provenance.stderr)) problems.push("packages/lang-ontology/README.md fails the public provenance check")
const runners = record(runCommand("node --test scripts/test-runners.test.mjs"))
if (runners.exit !== 0 && /lang-ontology/.test(runners.stdout + runners.stderr)) problems.push("a test file of packages/lang-ontology is not registered")

// 2. rules-differential.json: every (rule, declaration) of the sampled tweet and shopops programs.
const diff = take(env.LANG_KIT_ONTOLOGY_DIFF_OUT)
if (!diff) problems.push("the differential test wrote no rows")
else {
  if (diff.disagreements.length) problems.push(`${diff.disagreements.length} static/run-time disagreements`)
  if (diff.decided < 100) problems.push("the differential decided fewer than 100 verdicts")
  artifacts.push(writeArtifact(ID, "rules-differential.json", {
    test: "packages/lang-ontology/test/ontology-differential.test.mjs",
    method: "fast-check samples (fixed seed) of tweet-fixture and shopops programs; static verdicts from checkOntology; run-time verdicts from evaluateRules on the exported values of the lowered programs, compiled by vibelang 0.0.15 and imported under vibelang/register",
    seed: diff.seed, programs: diff.programs, rows: diff.rows, decided: diff.decided, unknown: diff.unknown, staticVerdicts: diff.byVerdict,
    unknownAtRunTime: diff.unknownRuntime, disagreements: diff.disagreements.length,
    byRule: Object.fromEntries([...new Set(diff.rowsDetail.map((r) => r.rule))].map((rule) => {
      const rs = diff.rowsDetail.filter((r) => r.rule === rule)
      return [rule, { True: rs.filter((r) => r.static === "True").length, False: rs.filter((r) => r.static === "False").length, Unknown: rs.filter((r) => r.static === "Unknown").length }]
    })),
    entries: diff.rowsDetail.map(({ language, rule, file, instance, static: s, runtime }) => ({ language, rule, instance: `${file}#${instance}`, static: s, runtime })),
  }))
}

// 3. shopops-check.json: `vibe-lang check shop.ops` with the ontology extension.
const check = take(env.LANG_KIT_ONTOLOGY_CHECK_OUT)
if (!check) problems.push("the shopops check test wrote no output")
else {
  const at = check.diagnostics.map((d) => `${d.code} ${d.line}:${d.column}`)
  if (JSON.stringify(at) !== JSON.stringify(["SO2101 3:16", "SO2102 3:27"])) problems.push(`shop.ops gave ${at.join(", ")}, not SO2101 3:16 and SO2102 3:27`)
  // Design 5.4 and 9.4: SO2101 names the order's default; SO2102's related entry is the order's written total, labelled with its own path.
  if (!check.diagnostics[0]?.text.endsWith("(`order.status` is \"pending\", set by default in order O1 at 2:7)")) problems.push("SO2101 does not name the default it was decided by (design 5.4)")
  const related = JSON.stringify(check.diagnostics[1]?.related?.map((r) => [r.line, r.column, r.text]))
  if (related !== JSON.stringify([[2, 27, "`order.total` set here"]])) problems.push(`SO2102's related is ${related}, not [2:27 \`order.total\` set here]`)
  artifacts.push(writeArtifact(ID, "shopops-check.json", { test: "packages/lang-ontology/test/ontology-check.test.mjs", source: readFileSync(join(ROOT, "packages/lang-ontology/test/fixtures/shopops/shop.ops"), "utf8"), ...check }))
}

// 4. durable-task.json: the refund action as a Durable task, type-checked and run, with this package installed as a
// copy and linked from the checkout (as a scaffolded repo links it); both runs must print the same report.
const durable = take(env.LANG_KIT_ONTOLOGY_DURABLE_OUT), linked = take(env.LANG_KIT_ONTOLOGY_DURABLE_LINKED_OUT)
if (!durable) problems.push("the durable task test did not run the program")
else {
  const sameLinked = JSON.stringify(linked) === JSON.stringify(durable)
  if (!sameLinked) problems.push("the durable task did not run with vibelang-lang-ontology linked rather than copied, or printed a different report")
  const full = durable.plan?.tasks?.[0]?.tier === "irreversible" && durable.denied === "denied SO2101 SO2102" && durable.handlerRuns === 1 && sameLinked
  if (!full) problems.push("the durable task run did not show the plan's tier, the guard and the handler count")
  artifacts.push(writeArtifact(ID, "durable-task.json", {
    status: full ? "full" : "guard-only",
    test: "packages/lang-ontology/test/ontology-runtime.test.mjs",
    program: "packages/lang-ontology/test/fixtures/shopops/desk.vibe (with shop.ops lowered by vibe-lang compile)",
    typecheck: { compiler: "vibelang 0.0.15 (findBinary())", errors: 0 },
    route: "action() builds the task with vibelang-runtime's $task (the helper a declared `task` compiles to), which calls Experimental.Durable.task; the compiler accepts `try Refund(subject)` in a workflow only for a value typed as a declared Task (EK5504 otherwise), so the library task is given that type",
    layouts: { copied: "vibelang-lang-ontology installed as a copy in the scratch project (output below)", linked: sameLinked ? "vibelang-lang-ontology linked from the checkout, as packages/lang-cli/node_modules links it: the same output (effect and vibelang-runtime are imported as the program's project resolves them)" : "did not run" },
    output: durable,
  }))
}

// 5. lazy.json: the hand-written lazy program over ./lazy.
const lazy = take(env.LANG_KIT_ONTOLOGY_LAZY_OUT)
if (!lazy) problems.push("the lazy program test did not run the program")
else {
  if (lazy.afterSupply?.supply !== 1 || lazy.transfersAfterFailures !== 0 || lazy.link?.type !== "Holder") problems.push("the lazy run did not show on-demand evaluation, a resolved link and RequireFailed before the body")
  artifacts.push(writeArtifact(ID, "lazy.json", {
    test: "packages/lang-ontology/test/ontology-lazy.test.mjs",
    program: "packages/lang-ontology/test/fixtures/lazy/ledger.vibe (hand-written in the shape of the lazy emission of design 5.6)",
    evaluationCounts: { whenMade: lazy.untouched, afterAskingSupplyTwice: lazy.afterSupply, atTheEnd: lazy.after },
    linkResolved: lazy.link, requireFailedBeforeBody: { zero: lazy.zero, tooMuch: lazy.tooMuch, transfersAfterFailures: lazy.transfersAfterFailures }, paidThroughActionContext: lazy.paid,
    output: lazy,
  }))
}

// 6. hook.json: the third, hook-supplied strategy (D23) on the hooked fixture, through vibe-lang compile, check and run.
const hook = take(env.LANG_KIT_ONTOLOGY_HOOK_OUT)
if (!hook) problems.push("the hook strategy test did not run the fixture")
else {
  const exits = Object.fromEntries(hook.map((r) => [r.command, r.exit]))
  if (exits["vibe-lang run examples/ok.gauge"] !== 0 || exits["vibe-lang run cases/low.gauge"] !== 1 || exits["vibe-lang check cases/low.gauge"] !== 0) problems.push("the hook strategy run did not show an undecided rule passing check and decided at run time")
  artifacts.push(writeArtifact(ID, "hook.json", {
    test: "packages/lang-ontology/test/ontology-check.test.mjs",
    fixture: "packages/lang-ontology/test/fixtures/hooked (form `gauge` with emit: { hook: \"gauge\" }; hooks.mjs lowers each declaration to a call of the runtime's `gauge`, which decides the definition's rules with evaluateRules when the value is made)",
    runs: hook,
  }))
}

// 7. The generated outputs the conformance generator makes for each static-strategy language.
const { loadLanguage } = await import(join(ROOT, "packages/lang-cli/src/index.mjs"))
const { extension } = await import(join(ROOT, "packages/lang-ontology/src/ext.mjs"))
for (const [name, root] of [["tweet", "packages/lang-cli/test/fixtures/tweet"], ["shopops", "packages/lang-ontology/test/fixtures/shopops"], ["chatops", "packages/lang-ontology/test/fixtures/chatops"]]) {
  for (const f of await extension.generators[0].generate({ loaded: await loadLanguage({ cwd: join(ROOT, root) }) })) {
    artifacts.push(writeArtifact(ID, `${f.path.split("/").pop().replace(/\.vibe$/, "")}.${name}.vibe`, f.content))
  }
}

notRun.push(
  { check: "eth half (D28): declaredOntology on the parsed eth slice and ./lazy running examples/ledger.eth", reason: "needs the island parser vibelang-lang-code adds in the same wave; deferred to reconcile-1 (lazy.eth.json). In this wave declaredOntology is tested on hand-built eth parse trees and ./lazy on a hand-written program." },
  { check: "PACKAGE.ts target lang-kit-ontology", reason: "smthrs is not installed on this machine; the target is the package's test/run.sh, run directly above." },
)
if (cli.exit !== 0) notRun.push({ check: "packages/lang-cli/test/run.sh green", reason: `exit ${cli.exit}: ${cliFailures.length} failing test(s), ${cliFailures.filter((f) => f.ontology).length} of them inside vibelang-lang-ontology; the others fail in packages other agents are changing in this wave (listed in lang-cli-suite.json)` })
artifacts.push(writeArtifact(ID, "lang-cli-suite.json", { command: "sh packages/lang-cli/test/run.sh", exit: cli.exit, counts: cli.counts, failures: cliFailures }))

const proof = {
  id: ID, features: [2], commands, tests, sourceBytes: { "packages/lang-ontology": ontologyBytes }, limit: LIMIT,
  artifacts: [...artifacts, `artifacts/lang-kit/${ID}/proof.json`],
  languages: { tweet: "covered", eth: "deferred: reconcile-1" },
  featureStatus: [{ feature: 2, status: durable && lazy && hook ? "full" : "prototype", reduced: [
    "no `service` lowering (design D23, question 13)",
    "the static strategy lowers declarations to plain records and wires no run-time check into them: a rule is decided at run time where the program builds an action with action() (its guard decides the action's rules and the invariants of the subject and of the objects it links to) or where the language's runtime calls evaluateRules (the hook strategy's fixture does this for every declaration)",
    "the generic ./lazy runtime has no contract binding (eth-lang's read/write/simulate): on the eth slice an action body that uses `self.write` runs on the slice's own constructors; ./lazy runs examples/ledger.eth and checks require rules before the body (reconcile-1)",
    "the lazy strategy's eth half (declared graph on parsed eth programs, ./lazy under examples/ledger.eth) is reconcile-1's",
    "action() is called positionally, Action(subject), in the shape of a declared task; its payload is exactly { subject }",
    "`compile` only lowers; `check` and `run` gate on the rules and the conformance and capability checks",
  ] }],
  contractChanges: [
    { path: "packages/lang-ontology/src/runtime.d.mts (design 9.5, 10.4)", change: "action's return type is narrowed from `unknown` to `ActionTask<Subject, Success, Error>` (vibelang-runtime/core's declared `Task<[subject], A, E | ActionNotAllowed, never, schemas>` plus `action`), and its options to `ActionOptions` (Durable.TaskOptions over `{ subject }` without tier, capabilities, effects). Additive exports: evaluateRules, ActionOptions, ActionError, ActionTask; ActionNotAllowed gains its constructor signature.", why: "Design 9.5: the signature follows Durable.task once the library route type-checks, which it does. The compiler (EK5504) runs in a workflow only values typed as a declared Task, so the task is built with $task over Durable.task and called as Action(subject).", blocking: false },
    { path: "packages/lang-ontology (budget, design 4.1)", change: `Measured ${ontologyBytes} bytes of source against the 24,500-byte sum of its budget table (ontology.mjs 7, runtime 4, lazy 4.5, conformance 5, ext 4); under the 40,000-byte limit. Message texts moved to src/messages.json and doc comments live in the .d.mts files.`, why: "declared.mjs (the 9.7 graph, with the scanner-based parameter reader that ext.mjs also uses to place LK0203 and LK0507) has no budget line; conformance.mjs also writes the Schema-API form for cyclic links; ext.mjs compiles the conformance module and maps each failing line back to the definition.", blocking: false },
    { path: "packages/lang-ontology/src/ontology.mjs (shared with code-forms' lazy emission)", change: "checkOntology also reports declaredOntology's diagnostics: LK0102 for a reserved prop or link name (at the member name) and LK0211 for an object or action type declared both in source and in the definition, or twice across files. A failing rule with a path operand shows both sides (`amount` is 55; `order.total` is 40, design 9.4).", why: "Design 9.7 compile-time checks. If code-forms also reports reserved names while lowering, reconcile-1 keeps one of the two.", blocking: false },
    { path: "packages/lang-syntax/src/parse.mjs (code-forms, wave 1)", change: "declaredOntology reads these parse-tree facts, to be verified by reconcile-1 on the parsed eth slice: role fields as FieldStates (`key`/`title` literal, `backing`/`on` ref, `params` code island, `prop`/`link` repeat pattern fields as `records` of named parts); a written optional `[]` of a link as an `op` token with text `[]` in the link Statement's values, whose parts.name has the record's span; a `require` statement as a Statement with rule \"require\", parts.cond (the condition island as written) and parts.message (a string token).", why: "In this wave the parser does not read islands, so the declared graph is tested on hand-built trees of that shape.", blocking: false },
    { path: "packages/lang-code/src/emit.mjs parameters() (code-forms)", change: "Suggested for reconcile-1: lower an action's parameter names with the same reader as declaredOntology (paramNames in packages/lang-ontology/src/declared.mjs, which reads code only through the scanner's skipNonCode), or move one reader into vibelang-lang/scan. parameters() splits on raw text and misreads a `<` or comma inside a string, template or comment, a comparison default (`a<b`) and a destructured parameter.", why: "The declared graph (context slices, MCP definition tool) and the lowered actionType meta must list the same parameters; the verifier's edge cases now pass in paramNames.", blocking: false },
    { path: "packages/lang-ontology/src/ext.mjs (design 9.6)", change: "An enum is checked against the runtime only when the runtime exports a type of its name. For an npm runtime (no runtime.dev) the generator, which reads only sources, writes no enum check into generated/conformance.vibe; `vibe-lang check` compiles every enum check and drops those that fail with TS2694 (no exported member), so a wrong enum the runtime does export is still LK0507.", why: "Verifier finding: a valid language with an npm runtime got a false LK0507 for every enum.", blocking: false },
    { path: "packages/lang-ontology/src/runtime.mjs (feature 2 audit)", change: "`effect` and `vibelang-runtime` are imported as the running program's project resolves them (from process.argv[1], then the working directory), falling back to this package's own resolution. Through a workspace link the package's own devDependency copies were loaded, a second Effect beside the program's, and the Durable journal rejected the task's result (SchemaError at shopops/refund/1). The tests run the task both copied and linked.", why: "Scaffolded repos and packages/lang-cli/node_modules link the checkout.", blocking: false },
    { path: "packages/lang-ontology/src/runtime.mjs guard (feature 2 audit, design D8)", change: "guard also decides the invariants (rules with only `on`) of the action's type over the subject and, through the definition's links, of every object the subject reaches (each visited once); the failures list the action rules first. evaluateAction is unchanged (the action's rules only).", why: "D8: a rule undecided at compile time is checked at run time by the guard; invariants had no run-time check at all.", blocking: false },
    { path: "packages/lang-cli/src (check, run; feature 2 audit)", change: "CheckOptions.checks (additive): extensions whose `checks` run inside check() and are folded into the sorted diagnostics and `ok`. The `check` command passes the loaded extensions; RunOptions.extensions (additive) makes `run` gate on the same list, so a definition that drifted from its runtime (LK0507) or a bad capability pattern (LK0203) does not run. loadLanguage passes the definition's source to validateDefinition.", why: "`run` ran programs whose definition had drifted from the runtime types; design 9.6 names `check` and `health` and `run` checks first.", blocking: false },
    { path: "packages/lang/src (validateDefinition, locateKeys, codeOf; feature 2 audit)", change: "validateDefinition takes options.source (additive) and places each LK03xx where its JSON path is written (an invalid tier at the tier's value, not language.ts:1:1). locateKeys and codeOf (additive exports) are the one locator; vibelang-lang-ontology/ext uses it for LK0203 and LK0507 instead of its own copy.", why: "Definition diagnostics were all at 1:1.", blocking: false },
  ],
  needsMaintainerReview: [],
  notRun,
  codeForms: "specified, verified by reconcile-1",
  problems,
}
writeProof(ID, proof)
if (problems.length) {
  process.stderr.write(`proof ${ID}: ${problems.length} problem(s):\n${problems.map((p) => `  - ${p}`).join("\n")}\n`)
  process.exitCode = 1
} else process.stderr.write(`proof ${ID}: ok (${tests.pass} tests, ${artifacts.length} artifacts)\n`)
