// Scaffold, PortSlice and Verify: the language repository is created with create-vibelang --lang, given the accepted
// ontology, then an agent ports one slice into it (gated on the original tests and their digests), and the new
// repository's own build and test scripts verify the result.
import { copyFileSync, cpSync, existsSync, readFileSync, rmSync, symlinkSync } from "node:fs"
import { basename, join } from "node:path"
import { NODE, validateDraft } from "./draft.mjs"
import { ontologyLost, ontologyOf } from "./ontology.mjs"
import { listFiles, SOURCE, TEST } from "./read-repo.mjs"
import { KIT, MAX_ATTEMPTS, plural, quote, readJson, runAgent, sh, sha256, tail, writeJson, writeText } from "./run.mjs"

/** The template's own example of its `greet` form, which an ontology-only language cannot check. */
export const templateExample = (extension) => [`examples/hello${extension}`, `corpus/ok${extension}`, "test/cases/hello.golden.json", "test/replay/hello.replay.json", "test/replay/hello.stdout.txt"]

export async function scaffold(payload, options, p) {
  const { name, extension } = readJson(p.gate).language
  rmSync(p.language, { recursive: true, force: true })
  const args = ["language", "--lang", name, ...(extension === `.${name}` ? [] : ["--ext", extension]), "--no-install", "--no-git"]
  const command = `${quote(NODE)} ${quote(KIT.create)} ${args.map(quote).join(" ")}`
  const created = await sh(command, { cwd: p.run })
  writeText(p.log("scaffold"), `$ create-vibelang ${args.join(" ")}\nexit ${created.code}\n${created.stdout}${created.stderr}`)
  if (created.code !== 0) throw new Error(`create-vibelang exited ${created.code}: ${tail(created.stdout + created.stderr, 4)}`)
  copyFileSync(p.accepted, join(p.language, "language.ts"))
  // The agents still draft a language.ts (an object for the IR constructor), so it replaces the template's
  // language.lang; the kit loads either (plugin-architecture plan, item C).
  rmSync(join(p.language, "language.lang"), { force: true })
  const manifest = readJson(join(p.language, "package.json"))
  writeJson(join(p.language, "package.json"), { ...manifest, vibelang: { ...manifest.vibelang, definition: "language.ts" } })
  const removed = templateExample(extension).filter((f) => existsSync(join(p.language, f)))
  for (const f of removed) rmSync(join(p.language, f))
  // The kit packages are unpublished: the new repository installs them by linking the checkout's kit install.
  symlinkSync(KIT.modules, join(p.language, "node_modules"), "dir")
  // The scaffold as it stands before the port, so the report can show the port as a diff.
  rmSync(p.scaffold, { recursive: true, force: true })
  cpSync(p.language, p.scaffold, { recursive: true, filter: (src) => basename(src) !== "node_modules" })
  return {
    summary: `create-vibelang ${args.join(" ")}: ${listFiles(p.language).length} files; language.ts is the accepted ontology; removed the template's greet example (${removed.length} files)`,
    files: listFiles(p.language).length,
    removed,
  }
}

function portPrompt({ payload, inventory, definition, rejected }) {
  return [
    `# Task: port the slice "${payload.slice}" of ${payload.repository} into its language`,
    "",
    "You are the PortSlice step of a durable conversion flow. The working directory is the new language repository, made with `create-vibelang --lang`; its `language.ts` is the ontology the gate accepted. Follow step 3 and step 5 of the codebase-to-language skill (`vibe-lang skills get codebase-to-language`).",
    "",
    `- Goal of the language: ${payload.goal}`,
    `- The original repository is a working copy at CONVERT_REPO. Its test command \`${payload.testCommand}\` must still pass there, and its test files must stay byte for byte as they are.`,
    "- Add forms to `language.ts` only for what the slice writes by hand; keep the ontology. Put the types the forms lower to in `src/index.vibe` (set `runtime.dev`).",
    "- The gate compares your `language.ts` with the accepted ontology: every object type, field (its kind, type, list and required), link, enum value, action (its object, tier and capabilities) and rule code stays. A form's declaration name may take the place of an object's key field. Add; do not replace.",
    "- Add at least one real program of the slice under `examples/`, taken from the repository's own data, and run `vibe-lang test --update` once to write its golden.",
    "- Rewrite README.md for this language: the template's text documents a `greet` form it no longer has, and `health` checks every block in it.",
    "- Do not hand-edit `generated/`. Do not add a fix, codemod or migrate command.",
    "",
    "## The accepted ontology (language.ts)",
    "",
    "```ts",
    definition.trimEnd(),
    "```",
    "",
    "## Inventory (from ReadRepo)",
    "",
    ...inventory.exports.slice(0, 200).map((e) => `- ${e.kind} \`${e.name}\` (${e.file}:${e.line})`),
    "",
    "Test files that must not change:",
    ...inventory.tests.map((t) => `- ${t.file}`),
    ...(rejected ? ["", `## The gate rejected port ${rejected.attempt}`, "", ...rejected.problems.map((x) => `- ${x}`)] : []),
    "",
  ].join("\n")
}

/** Source files of the repository's copy that differ from the ones ReadRepo digested: changed, added, removed. */
export function sourceChanges(inventory, root) {
  if (!inventory.sources) return undefined
  const before = new Map(inventory.sources.map((s) => [s.file, s.sha256]))
  const now = listFiles(root).filter((f) => SOURCE.test(f) && !TEST.test(f))
  return {
    changed: now.filter((f) => before.has(f) && before.get(f) !== sha256(readFileSync(join(root, f), "utf8"))),
    added: now.filter((f) => !before.has(f)),
    removed: [...before.keys()].filter((f) => !now.includes(f)),
  }
}

/**
 * The PortSlice gate: the original tests pass, their digests are unchanged, the language checks, and it keeps the
 * accepted ontology. It also records which source files of the repository's copy the port changed: when none did,
 * the test run shows only that the copy is intact, and the report says so.
 */
export async function portGate(payload, inventory, p, attempt, accepted) {
  const changed = inventory.tests.filter((t) => !existsSync(join(p.repo, t.file)) || sha256(readFileSync(join(p.repo, t.file), "utf8")) !== t.sha256).map((t) => t.file)
  const tests = await sh(payload.testCommand, { cwd: p.repo })
  writeText(p.log(`port-slice.test.${attempt}`), `$ ${payload.testCommand}\nexit ${tests.code}\n${tests.stdout}${tests.stderr}`)
  const checked = await validateDraft(join(p.language, "language.ts"), { ontologyOnly: false })
  const errors = checked.diagnostics.filter((d) => d.category === "error")
  const lost = accepted && checked.language ? ontologyLost(accepted, ontologyOf(checked.language)) : []
  const problems = [
    ...changed.map((f) => `test file changed or removed: ${f}`),
    ...(tests.code === 0 ? [] : [`\`${payload.testCommand}\` exited ${tests.code}: ${tail(tests.stdout + tests.stderr, 5)}`]),
    ...errors.map((d) => `${d.file}:${d.line}:${d.column} ${d.code} ${d.text.split("\n")[0]}`),
    ...lost.map((x) => `the port does not keep the accepted ontology: ${x}`),
  ]
  return { attempt, ok: problems.length === 0, testExit: tests.code, unchangedTests: inventory.tests.length - changed.length, changed, sources: sourceChanges(inventory, p.repo), ontologyKept: lost.length === 0, codes: [...new Set(errors.map((d) => d.code))], problems }
}

export async function portSlice(payload, options, p) {
  if (!options.agent) throw new Error("PortSlice needs an agent: set CONVERT_AGENT to a command that reads its prompt on stdin")
  const inventory = readJson(p.inventory)
  const accepted = readJson(p.gate).ontology
  if (!accepted) throw new Error("gate.json holds no accepted ontology to keep; run Gate again (delete outcomes/gate.json and the outcomes after it)")
  const attempts = []
  for (let attempt = 1; ; attempt++) {
    const prompt = p.prompt("port-slice", attempt)
    writeText(prompt, portPrompt({ payload, inventory, definition: readFileSync(join(p.language, "language.ts"), "utf8"), rejected: attempts.at(-1) }))
    await runAgent(options.agent, { prompt, cwd: p.language, env: { CONVERT_RUN: p.run, CONVERT_REPO: p.repo, CONVERT_LANGUAGE: p.language, CONVERT_STEP: "port-slice", CONVERT_ATTEMPT: String(attempt) }, log: p.log(`port-slice.${attempt}`) })
    const result = await portGate(payload, inventory, p, attempt, accepted)
    attempts.push(result)
    if (result.ok) {
      writeJson(p.port, { accepted: attempt, attempts })
      const touched = result.sources ? result.sources.changed.length + result.sources.added.length + result.sources.removed.length : 0
      return { summary: `port ${attempt} accepted: \`${payload.testCommand}\` exit 0, ${plural(result.unchangedTests, "test file")} unchanged, language.ts checks and keeps the accepted ontology; ${plural(touched, "source file")} of the repository changed`, attempts: attempt }
    }
    if (attempt >= MAX_ATTEMPTS) {
      writeJson(p.port, { accepted: null, attempts })
      throw new Error(`the PortSlice gate rejected ${attempt} ports; last: ${result.problems.join("; ")}`)
    }
  }
}

/** The scaffolded repository's own `build` then `test` scripts, with its node_modules/.bin on PATH. */
export async function verify(payload, options, p) {
  const manifest = readJson(join(p.language, "package.json"))
  const scripts = []
  for (const script of ["build", "test"]) {
    const command = manifest.scripts?.[script]
    if (!command) throw new Error(`the language repository has no ${script} script`)
    const r = await sh(command, { cwd: p.language, env: { PATH: `${join(p.language, "node_modules/.bin")}:${process.env.PATH}`, NO_COLOR: "1" } })
    writeText(p.log(`verify.${script}`), `$ ${command}\nexit ${r.code}\n${r.stdout}${r.stderr}`)
    scripts.push({ script, command, exit: r.code, output: tail(r.stdout + r.stderr, 12) })
    if (r.code !== 0) {
      writeJson(p.verify, { ok: false, scripts })
      throw new Error(`the language's ${script} script exited ${r.code}: ${tail(r.stdout + r.stderr, 6)}`)
    }
  }
  writeJson(p.verify, { ok: true, scripts })
  return { summary: `build exit 0; test (${manifest.scripts.test}) exit 0`, scripts: scripts.map(({ script, exit }) => ({ script, exit })) }
}
