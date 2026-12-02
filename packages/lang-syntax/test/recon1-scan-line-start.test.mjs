// reconcile-1 (grammars' contract change): the scanner's look-behind stops at index 0. A source that starts with a
// line break followed by a slash in regex position used to loop forever in before(), so parse() and runs() hung.
// Each case runs in a child process with a timeout, so a regression fails this test instead of hanging the suite.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const scan = fileURLToPath(new URL("../src/scan.mjs", import.meta.url))
function inChild(body) {
  const code = `import * as S from ${JSON.stringify(scan)}\n${body}`
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 10_000 })
  assert.equal(r.signal, null, `the scanner did not return within 10 s (${body})`)
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}

for (const text of ["\n/re/\n", "\n/x/", "\n\n/x/g.test(s)\n", "\r\n/x/\n", "\n// c\n/x/\n"]) {
  test(`runs and skipNonCode return on ${JSON.stringify(text)}`, () => {
    const out = inChild(`const t = ${JSON.stringify(text)}\nconsole.log(JSON.stringify({ runs: S.runs(t), skip: S.skipNonCode(t, t.indexOf("/x") >= 0 ? t.indexOf("/x") : t.indexOf("/re")) }))`)
    const at = text.indexOf("/x") >= 0 ? text.indexOf("/x") : text.indexOf("/re")
    assert.ok(out.runs.some((r) => r.kind === "regex" && r.start === at), JSON.stringify(out.runs))
    assert.ok(out.skip > at)
  })
}

test("a division after a line break at index 0 is still read by what precedes it", () => {
  const out = inChild(`console.log(JSON.stringify([S.runs("\\n/ 2"), S.runs("a\\n/ 2 /")]))`)
  // Nothing precedes the slash: a regex, as at the start of a file. After `a` the slash divides.
  assert.deepEqual(out[0].map((r) => r.kind), ["code", "regex"])
  assert.deepEqual(out[1].map((r) => r.kind), ["code"])
})
