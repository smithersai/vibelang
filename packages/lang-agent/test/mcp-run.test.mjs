// The `run` tool end to end over stdio (design feature 7, 13.4) on both fixture languages. Each scratch copy records
// its example with `replay --record --live`, then gets a live layer whose every handler dies: a --run server replays
// the recording and prints the recorded stdout (the eth slice's bigints above 2^64 included), an unrecorded call fails
// with UnrecordedServiceCall, and a --run --live server does reach the dying layer, which shows replay never did.
import assert from "node:assert/strict"
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import { FROM_FILE, LANGUAGES, recordThenKillLive, scratch, source, startServer } from "./fixtures/mcp/support.mjs"

for (const lang of ["tweet", "eth"]) {
  describe(`${lang}: the run tool`, () => {
    const l = LANGUAGES[lang]
    let project, recorded, server
    before(async () => {
      project = scratch(lang)
      recorded = await recordThenKillLive(lang, project.root)
      server = startServer(project.root, ["--run"])
      await server.initialize()
    })
    after(async () => {
      await server?.close()
      project?.cleanup()
    })

    test("a server started with --run lists run", async () => {
      assert.deepEqual(await server.tools(), ["check", "run", "explain", "definition", "attempts", "context", "grammar", "skill"])
    })

    test(`run on ${l.example} replays its recording: exit 0 and the recorded stdout, while the live layer dies`, async () => {
      const r = await server.call("run", { source: source(lang, l.example) })
      assert.equal(r.isError, false)
      assert.equal(r.json.code, 0, r.json.stdout + r.json.stderr)
      assert.equal(r.json.stdout, recorded.stdout)
      assert.deepEqual([r.json.effects, r.json.fixture], ["replayed", recorded.fixture])
      assert.doesNotMatch(r.json.stdout + r.json.stderr, new RegExp(l.reached))
      if (lang === "eth") assert.ok([...r.json.stdout.matchAll(/(\d+)n\b/g)].some((m) => BigInt(m[1]) > 2n ** 64n), r.json.stdout)
      // The named fixture gives the same result.
      const named = await server.call("run", { source: source(lang, l.example), fixture: recorded.fixture.split("/").pop() })
      assert.equal(named.json.stdout, recorded.stdout)
    })

    test("run on a source with no recording returns the UnrecordedServiceCall text", async () => {
      const r = await server.call("run", { source: l.unrecorded(source(lang, l.example)) })
      assert.notEqual(r.json.code, 0)
      assert.equal(r.json.fixture, null)
      assert.match(r.json.stdout + r.json.stderr, /UnrecordedServiceCall: \S+ was never recorded\./)
      assert.doesNotMatch(r.json.stdout + r.json.stderr, new RegExp(l.reached))
    })

    test("run refuses unknown flags, missing recordings and from-file inputs, and leaves no scratch files", async () => {
      assert.match((await server.call("run", { source: "", flags: { nope: true } })).json.error, /^Unknown run flags nope;/)
      assert.match((await server.call("run", { source: "", fixture: "missing" })).json.error, /^No recording test\/replay\/missing\.replay\.json\.$/)
      const r = await server.call("run", { source: FROM_FILE[lang] })
      assert.equal(r.json.code, 1)
      if (lang === "eth") assert.deepEqual(r.json.diagnostics.map((d) => d.code), ["LK0111"])
      const left = (dir) => (existsSync(join(project.root, dir)) ? readdirSync(join(project.root, dir)).filter((f) => f.startsWith("mcp-")) : [])
      assert.deepEqual([...left(".vibelang"), ...left(".vibelang/run/.vibelang")], [])
    })

    test("a server started with --run --live reaches the live layer (which dies here)", async () => {
      const live = startServer(project.root, ["--run", "--live"])
      try {
        await live.initialize()
        const r = await live.call("run", { source: source(lang, l.example) })
        assert.equal(r.json.effects, "live")
        assert.notEqual(r.json.code, 0)
        assert.match(r.json.stdout + r.json.stderr, new RegExp(l.reached))
      } finally {
        await live.close()
      }
    })
  })
}
