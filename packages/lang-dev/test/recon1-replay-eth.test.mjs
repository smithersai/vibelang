// reconcile-1: `vibe-lang replay` on the eth slice (design 15.4, deferred by replay), through the bin's dispatcher
// with every installed extension, on scratch copies whose vibelang-runtime is the shared checkout build
// (install.sh --runtime). examples/ledger.eth is recorded with --live, then replayed, with the slice's LedgerSchema
// and without it: the stdout is identical, and the bigints above 2^64 survive as decimal text (with the schema) or as
// tagged BigInt (without it). With LANG_KIT_RECON1_REPLAY_OUT set, the evidence is written there for the proof.
import assert from "node:assert/strict"
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { main } from "vibelang-lang-cli"
import { captureIo, ethFixture, scratchProject } from "vibelang-lang-cli/testing"

async function vibeLang(root, ...argv) {
  const io = captureIo(root)
  const code = await main(argv, io)
  return { code, out: io.out.join(""), err: io.err.join("") }
}
const TWO_64 = 2n ** 64n
const bigints = (text) => [...text.matchAll(/(\d+)n\b/g)].map((m) => BigInt(m[1]))

function withoutSchema(root) {
  const path = join(root, "language.ts"), text = readFileSync(path, "utf8")
  const next = text.replace("effects: [{ service: \"Ledger\", schema: \"LedgerSchema\" }]", "effects: [\"Ledger\"]")
  assert.notEqual(next, text, "the definition names LedgerSchema")
  writeFileSync(path, next)
}

test("examples/ledger.eth: record with --live, then replay, with LedgerSchema and without it", { timeout: 600_000 }, async () => {
  const evidence = {}
  for (const variant of ["withSchema", "withoutSchema"]) {
    const s = scratchProject({ from: ethFixture() })
    try {
      if (variant === "withoutSchema") withoutSchema(s.root)
      const direct = await vibeLang(s.root, "run", "examples/ledger.eth")
      assert.equal(direct.code, 0, direct.err)
      const recorded = await vibeLang(s.root, "replay", "examples/ledger.eth", "--record", "--live")
      assert.equal(recorded.code, 0, recorded.err)
      assert.match(recorded.err + recorded.out, /recorded 1 step to test\/replay\/ledger\.replay\.json/)
      const replayed = await vibeLang(s.root, "replay", "examples/ledger.eth")
      assert.equal(replayed.code, 0, replayed.err)
      const fixture = JSON.parse(readFileSync(join(s.root, "test/replay/ledger.replay.json"), "utf8"))
      const stdout = readFileSync(join(s.root, "test/replay/ledger.stdout.txt"), "utf8")
      assert.equal(replayed.out, stdout)
      assert.equal(replayed.out, direct.out)
      assert.ok(bigints(replayed.out).some((n) => n > TWO_64), replayed.out)
      const [step] = fixture.steps
      assert.deepEqual([fixture.format, step.service, step.method, step.request], ["service/1", "eth-slice/src/Ledger#Ledger", "balanceOf", ["0x00000000000000000000000000000000000000a1"]])
      const value = step.exit.value
      if (variant === "withSchema") assert.equal(value, "1000000000000000000000000")
      else assert.deepEqual(value, { $bigint: "1000000000000000000000000" })
      assert.ok(BigInt(typeof value === "string" ? value : value.$bigint) > TWO_64)
      evidence[variant] = { record: { exit: recorded.code, stdout: recorded.out, stderr: recorded.err }, replay: { exit: replayed.code, stdout: replayed.out }, run: { exit: direct.code, stdout: direct.out }, fixture }
    } finally {
      s.cleanup()
    }
  }
  assert.equal(evidence.withSchema.replay.stdout, evidence.withoutSchema.replay.stdout)
  if (process.env.LANG_KIT_RECON1_REPLAY_OUT) writeFileSync(process.env.LANG_KIT_RECON1_REPLAY_OUT, JSON.stringify(evidence, null, 2))
})

test("a replay that would reach the ledger again fails instead (the recording is the only source)", { timeout: 300_000 }, async () => {
  const s = scratchProject({ from: ethFixture() })
  try {
    assert.equal((await vibeLang(s.root, "replay", "examples/ledger.eth", "--record", "--live")).code, 0)
    const path = join(s.root, "test/replay/ledger.replay.json"), fixture = JSON.parse(readFileSync(path, "utf8"))
    writeFileSync(path, JSON.stringify({ ...fixture, steps: [] }, null, 2))
    const replayed = await vibeLang(s.root, "replay", "examples/ledger.eth")
    assert.notEqual(replayed.code, 0)
    assert.match(replayed.err + replayed.out, /UnrecordedServiceCall|not recorded|unrecorded/i)
  } finally {
    s.cleanup()
  }
})
