// `vibe-lang fmt [files...] [--check | --write] [--vibe]` (design 11.2) in a scratch copy of the tweet fixture.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { after, test } from "node:test"
import { main } from "vibelang-lang-cli"
import { captureIo, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { extension } from "../src/ext/dev.mjs"

const project = scratchProject({ from: tweetFixture() })
after(() => project.cleanup())
const vibeLang = async (...argv) => {
  const io = captureIo(project.root)
  const code = await main(argv, io, { extensions: [extension] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}
const messy = 'voice  Messy {about   "a" ;  never "x" ,"y"}\nconst  kept=1\n'
const tidy = 'voice Messy {\n  about "a"\n  never "x", "y"\n}\nconst  kept=1\n'
const file = join(project.root, "examples", "messy.tweet")

test("the fixture is formatted: fmt --check exits 0 and files with errors are reported, not touched", async () => {
  const bad = readFileSync(join(project.root, "cases", "bad.tweet"), "utf8")
  const r = await vibeLang("fmt", "--check")
  assert.equal(r.code, 0, r.out + r.err)
  assert.match(r.out, /^fmt --check: 0 of \d+ files are not formatted\.$/m)
  assert.match(r.err, /^cases\/bad\.tweet: not formatted; it has \d+ errors \(see `vibe-lang check`\)\.$/m)
  assert.equal(readFileSync(join(project.root, "cases", "bad.tweet"), "utf8"), bad)
})

test("default prints a diff summary and changes nothing; --check exits 1; --write rewrites; then --check exits 0", async () => {
  writeFileSync(file, messy)
  const show = await vibeLang("fmt", "examples/messy.tweet")
  assert.equal(show.code, 0)
  assert.match(show.out, /^examples\/messy\.tweet: 1 line would be replaced by 4\n- voice {2}Messy/m)
  assert.match(show.out, /fmt: 1 of 1 file would change\. Run `vibe-lang fmt --write` to rewrite them\./)
  assert.equal(readFileSync(file, "utf8"), messy)
  const check = await vibeLang("fmt", "--check")
  assert.equal(check.code, 1)
  assert.match(check.out, /^not formatted: examples\/messy\.tweet$/m)
  const write = await vibeLang("fmt", "--write")
  assert.equal(write.code, 0)
  assert.match(write.out, /^formatted examples\/messy\.tweet$/m)
  assert.equal(readFileSync(file, "utf8"), tidy)
  assert.equal((await vibeLang("fmt", "--check")).code, 0)
  assert.equal((await vibeLang("fmt", "--write")).out.includes("formatted 0 of"), true)
})

test("usage errors exit 2: --check with --write, a missing file, an unknown flag", async () => {
  assert.equal((await vibeLang("fmt", "--check", "--write")).code, 2)
  const missing = await vibeLang("fmt", "examples/nope.tweet")
  assert.equal(missing.code, 2)
  assert.match(missing.err, /No such file: examples\/nope\.tweet/)
  assert.equal((await vibeLang("fmt", "--fix")).code, 2)
})

test("--vibe also formats host regions with vibelang/format, leaves the forms as they print, and is idempotent", async () => {
  writeFileSync(file, messy)
  const r = await vibeLang("fmt", "--write", "--vibe", "examples/messy.tweet")
  assert.equal(r.code, 0, r.out + r.err)
  assert.equal(readFileSync(file, "utf8"), tidy.replace("const  kept=1", "const kept = 1"))
  const again = await vibeLang("fmt", "--check", "--vibe", "examples/messy.tweet")
  assert.equal(again.code, 0, again.out + again.err)
})

test("--vibe on code-bearing forms: host text with literal rewrites (1.5 ether, 7 days, addresses) is formatted around them", async () => {
  const { ethFixture } = await import("vibelang-lang-cli/testing")
  const eth = scratchProject({ from: ethFixture() })
  try {
    const run = async (...argv) => {
      const io = captureIo(eth.root)
      const code = await main(argv, io, { extensions: [extension] })
      return { code, out: io.out.join(""), err: io.err.join("") }
    }
    const units = join(eth.root, "examples", "units.eth"), before = readFileSync(units, "utf8")
    const clean = await run("fmt", "--check", "--vibe", "examples/units.eth", "examples/ledger.eth")
    assert.equal(clean.err, "")
    assert.equal(clean.code, 0, clean.out)
    writeFileSync(units, before.replace("const fee = 1.5 ether + 30 gwei", "const   fee=1.5 ether+30 gwei").replace("const week = 7 days", "const week =7 days"))
    const r = await run("fmt", "--write", "--vibe", "examples/units.eth")
    assert.equal(r.err, "")
    assert.equal(r.code, 0, r.out)
    assert.equal(readFileSync(units, "utf8"), before, "the literals are kept as written and the host text around them is formatted")
  } finally {
    eth.cleanup()
  }
})

test("--vibe: host text the compiler's formatter cannot read is reported, counted in the summary, and exits 1", async () => {
  writeFileSync(file, "voice V {\n  about \"a\"\n}\nconst broken = (\n")
  for (const mode of [[], ["--check"], ["--write"]]) {
    const r = await vibeLang("fmt", ...mode, "--vibe", "examples/messy.tweet")
    assert.equal(r.code, 1, `${mode}: ${r.out}${r.err}`)
    assert.match(r.err, /^examples\/messy\.tweet: host text not formatted: /m)
    assert.match(r.out, /1 file could not be formatted/)
  }
  writeFileSync(file, messy)
})
