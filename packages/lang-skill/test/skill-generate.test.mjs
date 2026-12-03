// The generated SKILL.md of the tweet fixture (feature 4): byte-stable, under its budget, one checked example per
// form, the Commands section read from the command table plus the declared commands, and a parseable stamp.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { COMMAND_TABLE, compilerInfo, kitContext, languageCommands, loadLanguage } from "vibelang-lang-cli"
import { scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { countTokens } from "vibelang-lang-cli/tokens"
import { checkMarkdown, extractFences, generateSkill, harvestExamples, lintPage, renderSection, skillStamp, synopsis } from "../src/index.mjs"
import { brief } from "../src/skill/render.mjs"

const golden = new URL("./fixtures/skill/SKILL.tweet.md", import.meta.url)
const project = scratchProject({ from: tweetFixture() })
after(() => project.cleanup())
let loaded, context, first

before(async () => {
  loaded = await loadLanguage({ cwd: project.root })
  context = await kitContext(loaded, { extensions: [] })
  first = await generateSkill(loaded, context)
  if (process.env.LANG_KIT_SKILL_UPDATE === "1") writeFileSync(golden, first.text)
})

test("generation is byte-stable: twice in a row, and equal to the committed golden", async () => {
  const second = await generateSkill(loaded, context)
  assert.equal(second.text, first.text)
  assert.equal(first.text, readFileSync(golden, "utf8"))
})

test("the skill is under the fixture's budget of 1800 tokens, counted with o200k_base, with per-section counts", () => {
  assert.equal(first.budget, 1800)
  assert.equal(first.tokens, countTokens(first.text))
  assert.ok(first.tokens <= first.budget, `${first.tokens} tokens`)
  assert.deepEqual(first.diagnostics, [])
  assert.deepEqual(first.sections.map((s) => s.id), ["front", "forms", "enums", "ontology", "commands", "donts", "stamp"])
  for (const s of first.sections) assert.ok(s.tokens > 0, s.id)
})

test("every form has one example, pinned ones win, and each example block lowers and type-checks clean", async () => {
  const examples = await harvestExamples(loaded)
  assert.deepEqual(Object.keys(examples), ["voice", "thought", "rubric", "tweet", "schedule"])
  assert.equal(examples.voice.file, "examples/shower-thought.tweet")
  assert.equal(examples.voice.name, "Will")
  assert.equal(examples.schedule.name, "LaunchTuesday")
  assert.deepEqual(examples.schedule.names, ["Will", "Origin", "Launch", "LaunchThread", "LaunchTuesday"])
  assert.equal(examples.tweet.name, "ParkingLines", "the shortest tweet declaration")
  const page = join(project.root, "SKILL.generated.md")
  writeFileSync(page, first.text)
  const [report] = await checkMarkdown(loaded, [page], { ...context, requireBlocks: true, budget: first.budget })
  assert.deepEqual(report.failures, [])
  const language = report.blocks.filter((b) => b.fence.lang === "tweet")
  assert.equal(language.length, 5, "one language block per form")
  assert.ok(language.every((b) => b.status === "ok"))
  const lowered = report.blocks.filter((b) => b.fence.lang === "vibe")
  assert.equal(lowered.length, 1)
  assert.equal(lowered[0].status, "ok")
  assert.equal(lowered[0].fence.directives.lowered, true)
  for (const form of loaded.language.forms) {
    const section = first.text.split(`### ${form.id}\n`)[1].split("\n### ")[0]
    assert.equal(extractFences(section, "x").filter((f) => f.lang === "tweet").length, 1, form.id)
    assert.ok(section.includes(synopsis(form)), form.id)
  }
})

test("Commands lists every COMMAND_TABLE row and every declared domain command, with the language's bin", () => {
  const commands = renderSection(loaded, "commands", { ...context, examples: {} })
  assert.match(commands, /Run as `tweet-fixture <command>`/)
  for (const row of COMMAND_TABLE) assert.ok(commands.includes(`\`${brief(row, loaded.language)}\``), row.name)
  for (const own of languageCommands(loaded.language)) assert.ok(commands.includes(`- \`${brief(own, loaded.language)}\`: ${own.summary}`), own.name)
  assert.match(commands, /`skills get\|list --json --allow-mismatch`/)
  assert.match(commands, /`run <file> --only --schedule --json --live --store`/)
  assert.match(commands, /`schedule add\|list\|cancel --at --name --force`/)
  assert.equal(renderSection(loaded, "commands", { ...context, examples: {} }), commands, "the same whichever extensions are installed")
})

test("Rules and Don'ts carry every rule code and message, the derived don'ts and skill.donts", () => {
  const rules = renderSection(loaded, "ontology", { ...context, examples: {} })
  for (const r of loaded.language.rules) assert.ok(rules.includes(`\`${r.code}\``) && rules.includes(r.message), r.code)
  assert.match(rules, /Action `publish` on Scheduled \(irreversible; `net:post:https:\/\/api\.x\.com\/\*\*`\)/)
  const donts = renderSection(loaded, "donts", { ...context, examples: {} })
  assert.match(donts, /`never "a", "b"`, not `never a, b` \(LK0102\)/)
  assert.match(donts, /LK0104/)
  assert.match(donts, /LK0101/)
  assert.match(donts, /- Do not write `never hashtags`; list items are quoted strings\./)
  assert.equal(renderSection(loaded, "literals", { ...context, examples: {} }), "", "no rewrite, no Literals section")
  assert.match(renderSection(loaded, "enums", { ...context, examples: {} }), /- `Format`: single, thread, long/)
})

test("the stamp names the language, version, definition hash, compiler, kit and text digest, and skillStamp parses it", () => {
  const stamp = skillStamp(first.text), line = /<!-- vibe-lang skill [^\n]*-->/.exec(first.text)[0]
  // The digest is the sha256 of the page without its stamp, so a hand edit anywhere in the page changes it.
  const digest = createHash("sha256").update(first.text.replace(line, "")).digest("hex").slice(0, 12)
  assert.deepEqual(stamp, { language: "tweet-fixture", version: "0.0.1", hash: loaded.language.hash.slice(0, 12), vibelang: compilerInfo().version, kit: "0.0.1", text: digest })
  assert.ok(first.text.endsWith(`kit:0.0.1 text:${digest} -->\n`))
  const { text: _, ...older } = stamp
  assert.deepEqual(skillStamp(first.text.replace(/ text:[0-9a-f]{12} -->/, " -->")), older, "a stamp without a digest (an older kit) still parses")
  assert.equal(skillStamp("no stamp here"), undefined)
  assert.ok(first.text.startsWith("---\nname: tweet-fixture\ndescription: "))
  // The definition hash is in the stamp, so the notice at the top does not repeat it (tokens count against the budget).
  assert.ok(first.text.includes("\n<!-- Generated by vibe-lang build from language.lang. Do not edit. -->\n"))
  assert.equal(first.text.split(loaded.language.hash.slice(0, 12)).length, 2, "the definition hash appears once, in the stamp")
})

test("a pinned example that does not check clean is never shown: the harvest rule picks a clean one, generation warns, SK03 flags the pin", async () => {
  const copy = scratchProject({ from: tweetFixture() })
  try {
    // `voice` is pinned to examples/shower-thought.tweet#Will; break that declaration only (LK0102 under `check`).
    const path = join(copy.root, "examples/shower-thought.tweet"), text = readFileSync(path, "utf8")
    writeFileSync(path, text.replace('handle "@fucory"', "handle 42"))
    const l = await loadLanguage({ cwd: copy.root }), examples = await harvestExamples(l)
    for (const [form, ex] of Object.entries(examples)) assert.ok(!ex.source.includes("handle 42"), `${form}: ${ex.file}#${ex.name} shows the broken pin`)
    assert.ok(examples.voice, "a voice example is still shown")
    assert.notEqual(examples.voice.file, "examples/shower-thought.tweet", "the shortest clean voice of examples/, not the broken pin")
    const s = await generateSkill(l, await kitContext(l, { extensions: [] }))
    assert.ok(!s.text.includes("handle 42"))
    assert.deepEqual(s.warnings, ["the pinned example examples/shower-thought.tweet#Will of form voice is missing or does not check clean, so it is not used"])
    const ds = lintPage(l, "SKILL.md", s.text, { fresh: s.text, examples: s.examples, definitionLints: true })
    assert.deepEqual(ds.map((d) => d.code), ["SK03"])
    assert.match(ds[0].text, /shower-thought\.tweet#Will` of form voice is not a voice declaration in that file that checks clean/)
  } finally {
    copy.cleanup()
  }
})
