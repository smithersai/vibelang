import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { checks, cliCommands, compilerCodes, configKeys, context, currentVersion, identifiedCodes, renderVipTable, runChecks, selectChecks, switchLabels, vipTablePath } from "./docs-freshness.mjs"
import { appendixPath, codeMapPath, withoutGoComments, writeCodeMap } from "./docs-freshness-diagnostics.mjs"
import { writeGenerated } from "./docs-freshness.mjs"
import { checkRetiredForms } from "./docs-freshness-forms.mjs"
import { acknowledge, areas, digest, ledgerPath } from "./docs-freshness-landed.mjs"
import { notForms, retiredForms } from "./retired-forms.mjs"

const clean = context()
const read = path => clean.read(path)
const problems = (id, overlay) => runChecks(context(undefined, overlay), [id])[0].problems
const plantedVip = "**Status:** accepted by Will, 2026-12-01.\n\nA planted proposal.\n"

test("every check passes on the clean tree, and the generated VIP table is current", () => {
  for (const { id, problems } of runChecks(clean)) assert.deepEqual(problems, [], id)
  assert.equal(read(vipTablePath), renderVipTable(clean))
})

test("the source parsers still find what they check, so a refactor cannot empty a check", () => {
  for (const command of ["--lsp", "lint", "prove", "run", "format"]) assert.ok(cliCommands(clean).includes(command), command)
  for (const key of ["vibe", "vibelang", "diagnostics", "severities", "experimental"]) assert.ok(configKeys(clean).includes(key), key)
  assert.ok(compilerCodes(clean).size > 200, "compiler diagnostic table")
  assert.ok(compilerCodes(clean).has("EK0101"))
})

test("an accepted VIP with no user page fails, and so does a stale VIP table", () => {
  const vip = { "docs/design/vips/0999-planted.md": "# VIP-999: planted\n\n" + plantedVip }
  const found = problems("vip-pages", vip)
  assert.ok(found.some(line => line.includes("VIP-999 is accepted but no page")), found.join("\n"))
  assert.ok(found.some(line => line.includes(`${vipTablePath} is stale`)), found.join("\n"))
  assert.ok(problems("vip-pages", { [vipTablePath]: read(vipTablePath).replace("| accepted |", "| denied |") }).length > 0)
})

test("the VIP index must list every VIP with the status its file records", () => {
  const index = read("docs/design/vips/README.md")
  const row = index.split("\n").find(line => line.startsWith("| [1]("))
  assert.ok(row)
  assert.match(problems("vip-index", { "docs/design/vips/README.md": index.replace(row + "\n", "") }).join("\n"), /no row for VIP-1\b/)
  assert.match(problems("vip-index", { "docs/design/vips/README.md": index.replace(row, row.replace("accepted", "denied")) }).join("\n"), /VIP-1 is denied in the index/)
})

test("an accepted VIP the release notes never name fails, and a baseline entry that is no longer needed fails", () => {
  assert.match(problems("release-notes", { "docs/design/vips/0999-planted.md": "# VIP-999: planted\n\n" + plantedVip }).join("\n"), /VIP-999 is accepted but/)
  // The VIP, its baseline entry and its note are all planted, so documenting
  // any real VIP and dropping its baseline entry leaves this test valid.
  const baseline = JSON.parse(read("docs/tools/docs-freshness-baseline.json"))
  baseline.vipsAcceptedBeforeReleaseNotes = { ...baseline.vipsAcceptedBeforeReleaseNotes, 999: "planted" }
  const overlay = {
    "docs/design/vips/0999-planted.md": "# VIP-999: planted\n\n" + plantedVip,
    "docs/tools/docs-freshness-baseline.json": JSON.stringify(baseline)
  }
  assert.deepEqual(problems("release-notes", overlay).filter(line => line.includes("VIP-999")), [])
  const notes = read("docs/user/src/setup/release-notes.md") + "\n- VIP-999 planted mention.\n"
  assert.match(problems("release-notes", { ...overlay, "docs/user/src/setup/release-notes.md": notes }).join("\n"), /VIP-999 is now in the release notes/)
})

test("an EK code the compiler declares without a row that identifies it fails", () => {
  const planted = "package vibelang\n\nvar EK9999 = message(9999, errorCategory, \"planted\")\n"
  const go = { "typescript/tsc/internal/vibelang/planted.go": planted }
  assert.match(problems("diagnostic-codes", go).join("\n"), /EK9999: the compiler declares it, but no row of Appendix B/)
  // A mention in another code's description is not an entry.
  const appendix = read(appendixPath).replace(/^(\| `EK0101` \|[^\n]*?)\|$/m, "$1 See also EK9999. |")
  const codeMap = read(codeMapPath).replace(/^(\| `EK1503` \|[^\n]*?)\|$/m, "$1 See also EK9999. |")
  assert.notEqual(appendix, read(appendixPath))
  assert.notEqual(codeMap, read(codeMapPath))
  const mentioned = problems("diagnostic-codes", { ...go, [appendixPath]: appendix, [codeMapPath]: codeMap }).join("\n")
  assert.match(mentioned, /EK9999: the compiler declares it, but no row of Appendix B/)
  assert.match(mentioned, /code index is stale/)
  // A test file may name any code.
  assert.deepEqual(problems("diagnostic-codes", { "typescript/tsc/internal/vibelang/planted_test.go": planted }), [])
})

test("deleting a code's row from the diagnostic code map fails even while Appendix B still describes it", () => {
  const row = read(codeMapPath).split("\n").find(line => line.startsWith("| `EK1503` |"))
  assert.ok(row)
  assert.ok(identifiedCodes(read(appendixPath), true).has("EK1503"))
  const deleted = { [codeMapPath]: read(codeMapPath).replace(row + "\n", "") }
  assert.match(problems("diagnostic-codes", deleted).join("\n"), /EK1503: the compiler declares it, but no row of docs\/user\/src\/vibelang-features\/diagnostic-code-map\.md/)
  // Regenerating lists it in the code index, so the user page keeps an entry.
  const regenerated = { [codeMapPath]: writeCodeMap(context(undefined, deleted)) }
  assert.match(regenerated[codeMapPath], /^\| `EK1503` \| \[Appendix B\]/m)
  assert.deepEqual(problems("diagnostic-codes", regenerated), [])
  // A renumbering table's "Previous code" column documents nothing.
  assert.equal(identifiedCodes("| Previous code | Current code |\n| --- | --- |\n| `EK1503` | `EK0101` |\n").size, 0)
})

test("regenerating the code map refuses a missing, repeated or reordered marker and writes nothing", () => {
  const map = read(codeMapPath)
  const begin = map.split("\n").find(line => line.startsWith("<!-- Generated by docs/tools/docs-freshness.mjs"))
  const end = "<!-- End of generated codes. -->"
  assert.ok(begin && map.includes(end))
  const broken = [
    map.replace(end, ""),
    map.replace(begin, ""),
    map + "\n" + end + "\n",
    map.replace(begin, "").replace(end, end + "\n" + begin)
  ]
  for (const text of broken) {
    const ctx = context(undefined, { [codeMapPath]: text })
    assert.throws(() => writeCodeMap(ctx), /exactly one/)
    const writes = []
    assert.throws(() => writeGenerated(ctx, path => writes.push(path)), /exactly one/)
    assert.deepEqual(writes, [], "a refused regeneration writes no file, so the page stays byte for byte")
    assert.match(problems("diagnostic-codes", { [codeMapPath]: text }).join("\n"), /exactly one/)
  }
})

test("a diagnostic the compiler no longer declares fails while its rows and a guide example still name it", () => {
  const declaration = "typescript/tsc/internal/vibelang/declaration_body.go"
  const registry = "typescript/tsc/internal/core/vibe_diagnostic_registry.go"
  const drop = text => text.split("\n").filter(line => !line.includes("EK1503")).join("\n")
  const removed = { [declaration]: drop(read(declaration)), [registry]: drop(read(registry)) }
  assert.notEqual(removed[declaration], read(declaration))
  assert.equal(compilerCodes(context(undefined, removed)).has("EK1503"), false)
  // The code map row, the Appendix B row and the code index stay as they were.
  const found = problems("diagnostic-codes", removed).join("\n")
  assert.match(found, /EK1503: .*Appendix B.* identifies it as current, but the compiler no longer declares it/)
  assert.match(found, /EK1503: .*diagnostic-code-map\.md identifies it as current, but the compiler no longer declares it/)
  const page = "docs/user/src/setup/alpha.md"
  assert.match(problems("retired-codes", { ...removed, [page]: read(page) + "\nReported as `EK1503`.\n" }).join("\n"), /names retired diagnostic EK1503/)
  // The mapper declares its codes as numbered constants.
  assert.ok(compilerCodes(clean).has("EK9005"))
})

test("a page that prints a retired EK code fails", () => {
  const page = "docs/user/src/setup/alpha.md"
  assert.match(problems("retired-codes", { [page]: read(page) + "\nReported as `EK4618`.\n" }).join("\n"), /names retired diagnostic EK4618/)
  // So does a code only diagnostic-retired-codes.json records, unless the page says it is retired.
  assert.match(problems("retired-codes", { [page]: read(page) + "\nReported as `EK4403`.\n" }).join("\n"), /names retired diagnostic EK4403/)
  assert.deepEqual(problems("retired-codes", { [page]: read(page) + "\nThe old `EK4403` is retired.\n" }), [])
})

test("a compiler command or configuration key no page shows fails", () => {
  const main = read("typescript/tsc/cmd/tsc/main.go").replace('\t\tcase "--lsp":', '\t\tcase "--planted":\n\t\t\treturn 0\n\t\tcase "--lsp":')
  assert.match(problems("cli-config", { "typescript/tsc/cmd/tsc/main.go": main }).join("\n"), /`vibelang --planted` is a command/)
  const bin = read("packages/compiler/bin/vibelang").replace('process.argv[2] === "agents"', 'process.argv[2] === "planted") {} else if (process.argv[2] === "agents"')
  assert.match(problems("cli-config", { "packages/compiler/bin/vibelang": bin }).join("\n"), /`vibelang planted` is a command/)
  const vibe = read("typescript/tsc/internal/tsoptions/vibe.go").replace('\t\tcase "proofDir":', '\t\tcase "plantedKey":\n\t\tcase "proofDir":')
  assert.match(problems("cli-config", { "typescript/tsc/internal/tsoptions/vibe.go": vibe }).join("\n"), /configuration key `plantedKey`/)
})

test("a second label on a command's case, or a config key with digits, is still checked", () => {
  const main = read("typescript/tsc/cmd/tsc/main.go").replace('\t\tcase "--lsp":', '\t\tcase "--lsp", "--language-server":')
  assert.notEqual(main, read("typescript/tsc/cmd/tsc/main.go"))
  const found = problems("cli-config", { "typescript/tsc/cmd/tsc/main.go": main }).join("\n")
  assert.match(found, /`vibelang --language-server` is a command/)
  assert.doesNotMatch(found, /`vibelang --lsp` is a command/)
  const vibe = read("typescript/tsc/internal/tsoptions/vibe.go").replace('\t\tcase "proofDir":', '\t\tcase "mode2":\n\t\tcase "proofDir":')
  assert.match(problems("cli-config", { "typescript/tsc/internal/tsoptions/vibe.go": vibe }).join("\n"), /configuration key `mode2`/)
  // A label of a switch nested in a case is a value, not a key.
  assert.deepEqual(switchLabels('\tswitch key {\n\tcase "a",\n\t\t"b":\n\t\tswitch value {\n\t\tcase "nested":\n\t\t}\n\t}\n', "key"), ["a", "b"])
})

test("a README install command with a missing flag, script or published file fails", () => {
  const readme = read("README.md")
  const cases = [
    [readme.replace("npm create vibelang@latest my-app -- --ui", "npm create vibelang@latest my-app -- --planted"), /passes --planted/],
    [readme.replace("npm run test", "npm run planted"), /`npm run planted` runs a script/],
    [readme.replace("node_modules/vibelang/editor/", "node_modules/vibelang/planted/"), /reads planted\/vibelang\.vsix, which the vibelang package does not publish/],
    // A published directory does not vouch for a file it lacks.
    [readme.replace("node_modules/vibelang/editor/vibelang.vsix", "node_modules/vibelang/editor/missing-file"), /reads editor\/missing-file, which the vibelang package does not publish/],
    // An argument the recognizer does not expect is rejected, not skipped.
    [readme.replace("npm create vibelang@latest my-app -- --ui", "npm create vibelang@latest my-app -- --ui=bogus"), /passes --ui=bogus, which create-vibelang does not accept/],
    [readme.replace("npm create vibelang@latest my-app -- --ui", "npm create vibelang@latest my-app other -- --ui"), /must name exactly one directory/],
    [readme.replace("bun create vibelang@latest my-app", "bun create vibelang@latest my-app --bogus"), /passes --bogus/],
    [readme.replace(/You need Node [\d.]+/, "You need Node 20.0.0"), /Node versions it names do not match/],
    // A shell comment or a blank line ahead of the command does not hide it.
    [readme.replace("npm create vibelang@latest my-app -- --ui\n", "# Create the app\n\nnpm create vibelang@latest my-app -- --ui=bogus\n"), /passes --ui=bogus, which create-vibelang does not accept/],
    [readme.replace("bun create vibelang@latest my-app\ncd my-app", "# Create the app\nbun create vibelang@latest my-app # with Bun\ncd other-app"), /`cd other-app` does not enter the created my-app/],
    [readme.replace("bun run start", "# Start it\nbun run planted # the server"), /`bun run planted` runs a script/]
  ]
  for (const [text, expected] of cases) assert.match(problems("readme-install", { "README.md": text }).join("\n"), expected)
})

test("a reference definition or inline link in angle brackets may name a file with a space", () => {
  const page = "docs/user/src/setup/alpha.md"
  const with_ = text => problems("relative-links", { [page]: read(page) + text, "docs/user/src/setup/planted page.md": "# Planted\n" })
  assert.match(with_("\nSee [setup][guide].\n\n[guide]: <missing page.md>\n").join("\n"), /broken relative link missing page\.md/)
  assert.match(with_("\nSee [setup](<missing page.md#part>).\n").join("\n"), /broken relative link missing page\.md/)
  assert.deepEqual(with_("\nSee [setup][guide].\n\n[guide]: <planted page.md> \"Title\"\n"), [])
  assert.deepEqual(with_("\nSee [setup](<planted page.md>).\n"), [])
})

test("a broken relative link fails", () => {
  const page = "docs/user/src/setup/alpha.md"
  assert.match(problems("relative-links", { [page]: read(page) + "\nSee [the missing page](missing-page.md).\n" }).join("\n"), /broken relative link missing-page\.md/)
  // Reference-style links resolve through their definitions.
  const reference = "\nSee [setup][guide].\n\n[guide]: missing-page.md\n"
  assert.match(problems("relative-links", { [page]: read(page) + reference }).join("\n"), /broken relative link missing-page\.md/)
  assert.match(problems("relative-links", { [page]: read(page) + "\n[guide]: <missing-page.md#part> \"Title\"\n" }).join("\n"), /broken relative link missing-page\.md/)
  assert.deepEqual(problems("relative-links", { [page]: read(page) + "\nSee [setup][guide].\n\n[guide]: alpha.md\n" }), [])
  // Links inside code are not links.
  assert.deepEqual(problems("relative-links", { [page]: read(page) + "\n`[x](missing-page.md)`\n" }), [])
})

test("a vibelang.sh link to a missing page, or a skill path to a missing page, fails", () => {
  const page = "docs/user/src/setup/alpha.md"
  assert.match(problems("site-urls", { [page]: read(page) + "\nSee https://vibelang.sh/setup/planted-page.\n" }).join("\n"), /setup\/planted-page names no site page/)
  // The published skill is one exact file; a near miss is still a missing page.
  assert.deepEqual(problems("site-urls", { [page]: read(page) + "\nLoad https://vibelang.sh/SKILL.md.\n" }), [])
  assert.match(problems("site-urls", { [page]: read(page) + "\nLoad https://vibelang.sh/SKILLS.md.\n" }).join("\n"), /SKILLS names no site page/)
  assert.match(problems("site-urls", { [page]: read(page) + "\nLoad https://vibelang.sh/setup/SKILL.md.\n" }).join("\n"), /setup\/SKILL names no site page/)
  // A build artifact is its exact address only: a second `.md` names no file the build writes.
  assert.match(problems("site-urls", { [page]: read(page) + "\nLoad https://vibelang.sh/SKILL.md.md.\n" }).join("\n"), /SKILL\.md names no site page/)
  assert.match(problems("site-urls", { [page]: read(page) + "\nRead https://vibelang.sh/llms.txt.md.\n" }).join("\n"), /llms\.txt names no site page/)
  assert.deepEqual(problems("site-urls", { [page]: read(page) + "\nRead https://vibelang.sh/llms.txt and https://vibelang.sh/llms-full.txt.\n" }), [])
  const skill = "packages/compiler/skills/vibelang/SKILL.md"
  const planted = read(skill).replace("`error-management/018-retrying`", "`error-management/018-planted`")
  assert.notEqual(planted, read(skill))
  assert.match(problems("skill-paths", { [skill]: planted }).join("\n"), /`error-management\/018-planted` names no page/)
})

test("a stale version or count quoted in prose fails", () => {
  const page = "docs/user/src/setup/alpha.md"
  const old = "0.0.1"
  assert.notEqual(currentVersion(clean), old)
  assert.match(problems("versions", { [page]: read(page) + `\nInstall vibelang@${old}.\n` }).join("\n"), /quotes 0\.0\.1,/)
  // The claim is planted, so the test does not depend on the guide's wording.
  const planted = { "docs/design/vips/0999-planted.md": "# VIP-999: planted\n\n" + plantedVip }
  assert.deepEqual(problems("counts", { ...planted, [page]: read(page) + "\nThere are 1 accepted VIPs numbered 900 to 999.\n" }), [])
  assert.match(problems("counts", { ...planted, [page]: read(page) + "\nThere are 0 accepted VIPs numbered 900 to 999.\n" }).join("\n"), /the source of truth says 1/)
})

test("known drift owned by another lane is reported apart, and fails once fixed so the list only shrinks", () => {
  const baseline = JSON.parse(read("docs/tools/docs-freshness-baseline.json"))
  for (const entry of baseline.knownDrift) {
    assert.ok(checks.some(check => check.id === entry.check), entry.check)
    assert.ok(entry.owner, "each known drift names the owner who fixes it")
  }
  const readme = read("README.md")
  const fixed = readme.replace(/\bVibe 0\.0\.\d+/, "Vibe " + currentVersion(clean))
  if (fixed !== readme) assert.match(problems("versions", { "README.md": fixed }).join("\n"), /knownDrift no longer occurs/)
})

test("a second change to a feature the release notes already document fails until a note or exemption covers it", () => {
  const source = "typescript/tsc/internal/vibelang/try.go"
  const fixed = { [source]: read(source) + "\n// A planted second fix to try (VIP-5).\n" }
  assert.match(read("docs/user/src/setup/release-notes.md"), /VIP-5\b/)
  assert.match(problems("landed-changes", fixed).join("\n"), /^compiler changed since its last release note or exemption/m)
  // A test or a version bump is not a shipped change.
  assert.deepEqual(problems("landed-changes", { "typescript/tsc/internal/vibelang/planted_test.go": "package vibelang\n" }), [])
  const version = currentVersion(clean)
  const identity = "typescript/tsc/internal/vibelang/identity.go"
  const compiler = areas(clean).compiler
  assert.equal(digest(context(undefined, { [identity]: read(identity).replaceAll(version, "9.9.9") }), compiler, "9.9.9"), digest(clean, compiler, version))
  // A pending note covers it, and keeps covering it once a release folds it.
  const note = "docs/user/changes/planted-try-fix.md"
  const noted = { ...fixed, [note]: "A planted try fix that users can see.\n" }
  const ledger = { ...noted, [ledgerPath]: acknowledge(context(undefined, noted), version, "compiler", { note: "planted-try-fix.md" }) }
  assert.deepEqual(problems("landed-changes", ledger), [])
  assert.match(problems("landed-changes", { ...ledger, [note]: null }).join("\n"), /cites docs\/user\/changes\/planted-try-fix\.md, which is neither pending nor, with its whole text, in/)
  // A release folds under the top section, whether or not it is still marked unreleased.
  const folded = read("docs/user/src/setup/release-notes.md").replace(/^(## \d+\.\d+\.\d+(?: \(unreleased\))?\n)/m, "$1\n- A planted try fix that users can see.\n")
  assert.notEqual(folded, read("docs/user/src/setup/release-notes.md"))
  assert.deepEqual(problems("landed-changes", { ...ledger, [note]: null, "docs/user/src/setup/release-notes.md": folded }), [])
  // An exemption needs a reason.
  const exempt = { ...fixed, [ledgerPath]: acknowledge(context(undefined, fixed), version, "compiler", { exempt: "planted refactor" }) }
  assert.deepEqual(problems("landed-changes", exempt), [])
  const blank = JSON.parse(exempt[ledgerPath])
  delete blank.areas.compiler.notes
  blank.areas.compiler.exempt = " "
  assert.match(problems("landed-changes", { ...exempt, [ledgerPath]: JSON.stringify(blank) }).join("\n"), /names neither a note nor an exemption reason/)
  assert.throws(() => acknowledge(clean, version, "compiler", {}), /exactly one of/)
  assert.throws(() => acknowledge(clean, version, "nowhere", { exempt: "x" }), /unknown area/)
})

test("a behavior change anywhere in the shipped compiler sources needs a note, not only in internal/vibelang", () => {
  const options = "typescript/tsc/internal/tsoptions/vibe.go"
  assert.match(read(options), /case "proofDir":/)
  const changed = { [options]: read(options).replace('case "proofDir":', 'case "proofDir", "plantedAlias":') }
  assert.match(problems("landed-changes", changed).join("\n"), /^compiler changed since its last release note or exemption/m)
  const checker = "typescript/tsc/internal/checker/checker.go"
  assert.match(problems("landed-changes", { [checker]: read(checker) + "\n// planted\n" }).join("\n"), /^compiler changed/m)
  // The fuzz oracle and the build file do not ship in the compiler.
  const fuzz = "typescript/tsc/internal/vibelangfuzz/planted.go"
  assert.deepEqual(problems("landed-changes", { [fuzz]: "package vibelangfuzz\n", "typescript/tsc/PACKAGE.ts": read("typescript/tsc/PACKAGE.ts") + "\n" }), [])
})

test("acknowledging a second change keeps the first change's pending note", () => {
  const version = currentVersion(clean)
  const source = "typescript/tsc/internal/vibelang/try.go"
  const first = { [source]: read(source) + "\n// planted fix A\n", "docs/user/changes/planted-a.md": "Planted fix A that users can see.\n" }
  const afterA = { ...first, [ledgerPath]: acknowledge(context(undefined, first), version, "compiler", { note: "planted-a.md" }) }
  const second = { ...afterA, [source]: afterA[source] + "// planted fix B\n", "docs/user/changes/planted-b.md": "Planted fix B that users can see.\n" }
  for (const how of [{ note: "planted-b.md" }, { exempt: "planted refactor B" }]) {
    const afterB = { ...second, [ledgerPath]: acknowledge(context(undefined, second), version, "compiler", how) }
    assert.deepEqual(problems("landed-changes", afterB), [])
    const entry = JSON.parse(afterB[ledgerPath]).areas.compiler
    assert.ok(entry.notes.some(note => note.file === "planted-a.md"), JSON.stringify(entry))
    // Deleting A's note before a release publishes it fails.
    assert.match(problems("landed-changes", { ...afterB, "docs/user/changes/planted-a.md": null }).join("\n"), /cites docs\/user\/changes\/planted-a\.md, which is neither pending nor, with its whole text, in/)
  }
})

test("only a nonempty pending note under docs/user/changes can acknowledge a change", () => {
  const version = currentVersion(clean)
  const source = "typescript/tsc/internal/vibelang/try.go"
  const fixed = { [source]: read(source) + "\n// planted\n", "docs/user/changes/planted-empty.md": "  \n" }
  const ctx = context(undefined, fixed)
  for (const note of ["../src/setup/alpha.md", "README.md", "planted-empty.md", "missing-note.md", "sub/planted.md"]) {
    assert.throws(() => acknowledge(ctx, version, "compiler", { note }), Error, note)
  }
  // A stored entry gets the same validation.
  const ledger = JSON.parse(acknowledge(ctx, version, "compiler", { exempt: "planted" }))
  for (const file of ["../src/setup/alpha.md", "README.md", "planted-empty.md"]) {
    ledger.areas.compiler = { digest: ledger.areas.compiler.digest, notes: [{ file, text: "" }] }
    assert.match(problems("landed-changes", { ...fixed, [ledgerPath]: JSON.stringify(ledger) }).join("\n"), /is not a nonempty pending note|neither pending nor/, file)
  }
})

test("a new public package is a shipped area the ledger must acknowledge", () => {
  const planted = { "packages/planted/package.json": JSON.stringify({ name: "vibelang-planted", version: "0.0.0" }), "packages/planted/index.mjs": "export {}\n" }
  assert.match(problems("landed-changes", planted).join("\n"), /shipped area package:vibelang-planted has no entry/)
})

test("--only rejects an unknown check ID instead of running no check", () => {
  assert.match(selectChecks("vip-page").error, /unknown check vip-page/)
  assert.match(selectChecks("").error, /unknown check/)
  assert.deepEqual(selectChecks("vip-pages,counts").only, ["vip-pages", "counts"])
  assert.equal(selectChecks(undefined).only.length, checks.length)
  const run = spawnSync(process.execPath, [fileURLToPath(new URL("./docs-freshness.mjs", import.meta.url)), "--check", "--only", "vip-page"], { encoding: "utf8" })
  assert.equal(run.status, 2, run.stdout + run.stderr)
})

test("the freshness page claims only what the repository establishes: a failing check, not a blocked merge", () => {
  // Whether a failing pull request check blocks a merge is branch protection,
  // which the repository does not record.
  const page = read("docs/user/src/setup/docs-freshness.md")
  assert.doesNotMatch(page, /does not merge|cannot merge|blocks? (?:the |a )?merg/i)
  assert.match(page, /fails the pull request check/)
})

test("a published note must keep its whole text, so a release that drops its last sentence fails", () => {
  const version = currentVersion(clean)
  const source = "typescript/tsc/internal/vibelang/try.go"
  const note = "docs/user/changes/planted-two.md"
  const intro = "Planted feature X now has an introduction that runs past sixty characters easily."
  const body = `${intro} The planted fix makes X stop crashing on empty input.\n`
  const fixed = { [source]: read(source) + "\n// planted fix A\n", [note]: body }
  const ledger = { ...fixed, [ledgerPath]: acknowledge(context(undefined, fixed), version, "compiler", { note: "planted-two.md" }) }
  const fold = text => {
    const notes = read("docs/user/src/setup/release-notes.md")
    const folded = notes.replace(/^(## \d+\.\d+\.\d+(?: \(unreleased\))?\n)/m, `$1\n- ${text}\n`)
    assert.notEqual(folded, notes)
    return folded
  }
  const partial = { ...ledger, [note]: null, "docs/user/src/setup/release-notes.md": fold(intro) }
  assert.match(problems("landed-changes", partial).join("\n"), /cites docs\/user\/changes\/planted-two\.md, which is neither pending nor, with its whole text, in/)
  assert.deepEqual(problems("landed-changes", { ...partial, "docs/user/src/setup/release-notes.md": fold(body.trim()) }), [])
  // A later acknowledgment keeps the partly published note outstanding.
  const later = { ...partial, [source]: partial[source] + "// planted fix B\n" }
  const afterB = { ...later, [ledgerPath]: acknowledge(context(undefined, later), version, "compiler", { exempt: "planted refactor B" }) }
  assert.ok(JSON.parse(afterB[ledgerPath]).areas.compiler.notes.some(entry => entry.file === "planted-two.md"))
  assert.match(problems("landed-changes", afterB).join("\n"), /planted-two\.md, which is neither pending/)
})

test("removing a shipped template keeps its ledger entry and needs a note or exemption", () => {
  const version = currentVersion(clean)
  const gone = Object.fromEntries(clean.tracked("templates/effect-ui").map(path => [path, null]))
  assert.ok(gone["templates/effect-ui/package.json"] === null)
  assert.equal(areas(context(undefined, gone))["template:effect-ui"], undefined)
  const found = problems("landed-changes", gone).join("\n")
  assert.match(found, /template:effect-ui no longer ships; its removal needs a release note or exemption/)
  assert.doesNotMatch(found, /remove it/)
  const acknowledged = { ...gone, [ledgerPath]: acknowledge(context(undefined, gone), version, "template:effect-ui", { exempt: "planted removal" }) }
  assert.equal(JSON.parse(acknowledged[ledgerPath]).areas["template:effect-ui"].digest, "removed")
  assert.deepEqual(problems("landed-changes", acknowledged), [])
  // The template coming back is a change again.
  assert.match(problems("landed-changes", { [ledgerPath]: acknowledged[ledgerPath] }).join("\n"), /template:effect-ui changed since/)
})

test("the compiler digest reads tracked build inputs, so an untracked local binary is not a change", t => {
  const root = mkdtempSync(join(tmpdir(), "docs-freshness-digest-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: root, encoding: "utf8" }).status, 0, args.join(" "))
  git("init", "-q")
  mkdirSync(join(root, "typescript/tsc/cmd/tsc"), { recursive: true })
  writeFileSync(join(root, "typescript/tsc/cmd/tsc/main.go"), "package main\n")
  git("add", "-A")
  const sources = ["typescript/tsc"]
  const before = digest(context(root), sources, "9.9.9")
  writeFileSync(join(root, "typescript/tsc/tsc-local"), "\x7fELF planted binary")
  assert.equal(digest(context(root), sources, "9.9.9"), before)
  // A new source counts once it is tracked, as jj tracks it on its next snapshot.
  writeFileSync(join(root, "typescript/tsc/cmd/tsc/new.go"), "package main\n")
  git("add", "typescript/tsc/cmd/tsc/new.go")
  assert.notEqual(digest(context(root), sources, "9.9.9"), before)
})

test("trackedFiles falls back to jj in a non-colocated jj workspace, ignoring untracked output and keeping tracked dotfiles", t => {
  const probe = spawnSync("jj", ["--version"], { encoding: "utf8" })
  if (probe.status !== 0 || probe.error) t.skip("jj unavailable")
  const root = mkdtempSync(join(tmpdir(), "docs-freshness-jj-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const jj = (...args) => assert.equal(spawnSync("jj", ["--no-pager", ...args], { cwd: root, encoding: "utf8" }).status, 0, args.join(" "))
  jj("git", "init", "--no-colocate")
  mkdirSync(join(root, "templates/app"), { recursive: true })
  writeFileSync(join(root, "templates/app/.gitattributes"), "*.vibe text eol=lf\n")
  writeFileSync(join(root, "templates/app/package.json"), '{"name":"app"}\n')
  writeFileSync(join(root, ".gitignore"), "untracked-local\n")
  jj("status")
  const sources = ["templates/app"]
  const before = digest(context(root), sources, "9.9.9")
  assert.ok(context(root).tracked("templates/app").includes("templates/app/.gitattributes"))
  writeFileSync(join(root, "templates/app/untracked-local"), "ignored output")
  jj("status")
  assert.equal(digest(context(root), sources, "9.9.9"), before)
  writeFileSync(join(root, "templates/app/index.vibe"), "export const n = 1\n")
  jj("status")
  assert.notEqual(digest(context(root), sources, "9.9.9"), before)
})

test("a retired diagnostic a guide still prints fails after its reference rows are removed too", () => {
  const declaration = "typescript/tsc/internal/vibelang/declaration_body.go"
  const registry = "typescript/tsc/internal/core/vibe_diagnostic_registry.go"
  const drop = text => text.split("\n").filter(line => !line.includes("EK1503")).join("\n")
  // A comment that still quotes the code declares nothing.
  const removed = { [declaration]: drop(read(declaration)) + '\n// formerly "EK1503"\n', [registry]: drop(read(registry)) }
  assert.equal(compilerCodes(context(undefined, removed)).has("EK1503"), false)
  const tables = { ...removed, [appendixPath]: drop(read(appendixPath)), [codeMapPath]: drop(read(codeMapPath)) }
  const regenerated = { ...tables, [codeMapPath]: writeCodeMap(context(undefined, tables)) }
  assert.doesNotMatch(regenerated[codeMapPath] + read("docs/tools/diagnostic-retired-codes.json"), /EK1503/)
  assert.deepEqual(problems("diagnostic-codes", regenerated), [])
  const page = "docs/user/src/setup/alpha.md"
  assert.match(problems("retired-codes", { ...regenerated, [page]: read(page) + "\nReported as `EK1503`.\n" }).join("\n"), /alpha\.md: names retired diagnostic EK1503/)
  assert.deepEqual(problems("retired-codes", regenerated), [])
})

test("Go comments are blanked before codes are read, while string literals stay", () => {
  const source = 'var a = "https://x" // "EK0001"\n/* "EK0002"\n*/ var b = `//EK0003` + "\\"EK0004" + \'"\'\n'
  const code = withoutGoComments(source)
  assert.equal(code.split("\n").length, source.split("\n").length)
  assert.doesNotMatch(code, /EK0001|EK0002/)
  assert.match(code, /"https:\/\/x"/)
  assert.match(code, /`\/\/EK0003`/)
  assert.match(code, /EK0004/)
})

test("a README script that runs before `cd` into the created app fails", () => {
  const readme = read("README.md")
  const planted = readme.replace("npm create vibelang@latest my-app -- --ui\ncd my-app\n", "npm create vibelang@latest my-app -- --ui\n")
  assert.notEqual(planted, readme)
  assert.match(problems("readme-install", { "README.md": planted }).join("\n"), /`npm run dev` runs outside the created my-app/)
  const late = readme.replace("bun create vibelang@latest my-app\ncd my-app\nbun run start", "bun create vibelang@latest my-app\nbun run start\ncd my-app")
  assert.match(problems("readme-install", { "README.md": late }).join("\n"), /`bun run start` runs outside the created my-app/)
})

test("an inline link destination may hold balanced parentheses", () => {
  const page = "docs/user/src/setup/alpha.md"
  const link = "\nSee [setup](setup(old).md) and [part](setup(old).md#top).\n"
  assert.deepEqual(problems("relative-links", { [page]: read(page) + link, "docs/user/src/setup/setup(old).md": "# Old\n" }), [])
  assert.match(problems("relative-links", { [page]: read(page) + link }).join("\n"), /broken relative link setup\(old\)\.md/)
  assert.doesNotMatch(problems("relative-links", { [page]: read(page) + link }).join("\n"), /link setup\(old\n|link setup\(old$/m)
})

test("a user page that teaches a retired form in its prose fails, while its fenced examples stay valid", () => {
  const page = "docs/user/src/requirements-management/025-services.md"
  assert.ok(read(page).includes("```vibe"), "the page keeps its compiled fenced examples")
  const planted = read(page) + "\nTo declare a service, write `service class Users { find(id: string): User }`.\n"
  assert.match(problems("retired-forms", { [page]: planted }).join("\n"), /025-services\.md: `service class Users \{ find\(id: string\): User \}` writes the retired form `service class` \(EK0909\)/)
  // In a table cell too.
  const row = read(page) + "\n| Form | Use |\n| --- | --- |\n| `layer Live: Users { … }` | provides Users |\n"
  assert.match(problems("retired-forms", { [page]: row }).join("\n"), /writes the retired form `layer Live: Service \{ … \}` \(EK2121\)/)
  // Saying that the form is retired, or naming its code, describes history.
  assert.deepEqual(problems("retired-forms", { [page]: read(page) + "\nThe retired `service class Users { }` spelling no longer compiles.\n" }), [])
  assert.deepEqual(problems("retired-forms", { [page]: read(page) + "\nWriting `service class Users { }` reports EK0909.\n" }), [])
  // The retired-forms migration page shows retired forms on purpose.
  const migration = "docs/user/src/setup/migrating-retired-forms.md"
  assert.deepEqual(problems("retired-forms", { [migration]: read(migration) + "\nWrite `service class Users { }` as `service Users { }`.\n" }), [])
})

test("a new retirement diagnostic needs a retired form or a reason, and the registry only names live codes", () => {
  const planted = "package vibelang\n\nvar EK9998 = message(9998, errorCategory, \"planted spelling is retired: write the new one.\")\n"
  const go = { "typescript/tsc/internal/vibelang/planted.go": planted }
  assert.match(problems("retired-forms", go).join("\n"), /EK9998 is a retirement diagnostic, but docs\/tools\/retired-forms\.mjs gives it neither/)
  // A code the migration page names is one too.
  const migration = "docs/user/src/setup/migrating-retired-forms.md"
  const named = { ...go, "typescript/tsc/internal/vibelang/planted.go": planted.replace("is retired: write", "changed: write"), [migration]: read(migration) + "\nThe planted form reports `EK9998`.\n" }
  assert.match(problems("retired-forms", named).join("\n"), /EK9998 is a retirement diagnostic/)
  assert.deepEqual(problems("retired-forms", { "typescript/tsc/internal/vibelang/planted.go": planted.replace("is retired: write", "changed: write") }), [])
  // A retired-form entry or a notForms reason for a code the compiler dropped fails.
  const ctx = context()
  const forms = [{ code: "EK9997", form: "planted", spelling: "planted-form", program: "" }]
  assert.match(checkRetiredForms(ctx, forms, notForms).join("\n"), /EK9997 \(`planted`\) is not a code the compiler declares/)
  assert.match(checkRetiredForms(ctx, retiredForms, { ...notForms, EK0101: "planted" }).join("\n"), /notForms lists EK0101, which is not an active retirement diagnostic/)
})
