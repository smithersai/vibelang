// End to end over stdio (design feature 7) on both fixture languages: the real `vibe-lang mcp` bin in a scratch copy,
// driven as an MCP client would. The default server has no `run` tool; every other tool answers with one JSON text;
// source sent over MCP never reads a file (LK0111).
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { after, before, describe, test } from "node:test"
import { FROM_FILE, LANGUAGES, scratch, source, startServer } from "./fixtures/mcp/support.mjs"

const goldenBad = JSON.parse(readFileSync(new URL("../../lang-cli/test/cases/bad.json", import.meta.url), "utf8"))
const at = (d) => `${d.code} ${d.line}:${d.column}`

for (const lang of ["tweet", "eth"]) {
  describe(`${lang}: the default stdio server`, () => {
    const l = LANGUAGES[lang]
    let project, server
    before(async () => {
      project = scratch(lang)
      server = startServer(project.root)
    })
    after(async () => {
      await server?.close()
      project?.cleanup()
    })

    test("initialize names the language; tools/list has every tool but run, and no fix tool", async () => {
      const init = await server.initialize()
      assert.equal(init.result.serverInfo.name, lang === "tweet" ? "tweet-fixture" : "eth-slice")
      assert.equal(init.result.protocolVersion, "2025-06-18")
      const tools = await server.tools()
      assert.deepEqual(tools, ["check", "explain", "definition", "attempts", "context", "grammar", "skill"])
      assert.ok(!tools.includes("run"))
      assert.ok(!tools.some((t) => /fix/.test(t)))
    })

    test(`check on ${l.bad} returns its seeded defects`, async () => {
      const r = await server.call("check", { source: source(lang, l.bad), file: l.bad.split("/").pop() })
      assert.equal(r.isError, false)
      assert.equal(r.json.ok, false)
      if (lang === "tweet") {
        const strip = ({ file, lowered, ...d }) => d
        assert.equal(r.json.diagnostics.length, 8)
        assert.deepEqual(r.json.diagnostics.map(strip), goldenBad.diagnostics.map(strip))
      } else {
        assert.deepEqual(r.json.diagnostics.map(at), ["LK0110 3:14", "LK0110 4:15", "LK0104 9:8", "LK0105 12:8", "SOL 18:5", "ES2101 22:7", "LK0006 26:12"])
        const sol = r.json.diagnostics.find((d) => d.code === "SOL")
        assert.deepEqual([sol.origin, sol.text], ["loader", "ParserError: Expected ';' but got identifier"])
      }
      assert.ok(r.json.diagnostics.every((d) => d.file === l.bad.split("/").pop()))
    })

    test("a check cannot materialize a project example through a relative import", async () => {
      const sibling = join(project.root, l.example + ".vibe")
      assert.ok(!existsSync(sibling))
      const r = await server.call("check", { source: `import { x } from "../../../${l.example}.vibe"\n` })
      assert.deepEqual(r.json.diagnostics.map((d) => d.code), ["LK0111"])
      assert.ok(!existsSync(sibling) && !existsSync(sibling + ".map"))
    })

    test("a from-file input over MCP reads no file", async () => {
      const r = await server.call("check", { source: FROM_FILE[lang] })
      assert.equal(r.json.ok, false)
      if (lang === "eth") {
        assert.deepEqual(r.json.diagnostics.map(at), ["LK0111 1:10"])
        // The header as the caller wrote it: the server's directories are not shown to an untrusted caller.
        assert.match(r.json.diagnostics[0].text, /^`from "\.\/x\.sol"` is not available here/)
      } else assert.ok(!r.json.diagnostics.some((d) => d.code === "LK0109"), "no loader ran")
    })

    test("explain: a kit code and a rule code of the language; an unknown code is an error result", async () => {
      const [kit, rule] = await Promise.all(l.explain.map((code) => server.call("explain", { code })))
      assert.deepEqual([kit.json.kind, kit.json.code], ["kit", l.explain[0]])
      assert.ok(kit.json.entry.title && kit.json.text.startsWith(`${l.explain[0]}: `))
      assert.deepEqual([rule.json.kind, rule.json.rule.code], ["rule", l.explain[1]])
      const unknown = await server.call("explain", { code: "ZZ0001" })
      assert.deepEqual(unknown, { isError: true, json: { error: "Unknown code ZZ0001." } })
    })

    test("definition: the ids, then one item; an unknown name is an error result", async () => {
      const list = (await server.call("definition", {})).json
      assert.deepEqual(Object.keys(list), ["name", "extension", "forms", "enums", "objects", "actions", "rules"])
      const one = (await server.call("definition", { name: l.definition })).json
      if (lang === "eth") {
        // Declared in source (9.7): the object type and the action with its run-time `require` rules.
        assert.ok(list.objects.includes("CoinToken") && list.actions.includes("Pay"))
        // Only examples/ declares the advertised ontology: no seeded-defect case (cases/) or reference input.
        assert.deepEqual([list.objects, list.actions], [["ContractDef", "ObjectType", "ActionType", "Query", "Holder", "CoinToken"], ["Pay"]])
        assert.deepEqual([one.kind, one.definition.declared, one.definition.on, one.definition.runtimeRules.length], ["action", true, "CoinToken", 2])
      } else {
        assert.deepEqual(list.forms, ["voice", "thought", "rubric", "tweet", "schedule"])
        assert.deepEqual([one.kind, one.definition.type, one.definition.keywords], ["form", "TweetSpec", ["tweet", "thread"]])
      }
      assert.equal((await server.call("definition", { name: "Nope" })).isError, true)
    })

    test("attempts ranks a clean candidate above two seeded-defect ones, and applies no fix", async () => {
      const candidates = [l.defects[0], l.defects[1], l.clean]
      const r = (await server.call("attempts", { candidates })).json
      assert.equal(r.ranking[0], 2)
      assert.deepEqual(r.candidates.map((c) => c.ok), [false, false, true])
      assert.ok(r.candidates.slice(0, 2).every((c) => c.errors > 0))
      assert.ok(r.candidates[1].ruleViolations > 0, JSON.stringify(r.candidates[1].byCode))
      assert.equal(r.candidates[2].errors, 0)
      assert.ok(r.candidates[2].lowered.length > 0 && r.candidates.every((c) => c.tokens > 0))
      // The runtime is imported by its module name, as in a user's program, not by a path inside the server's checkout.
      const runtime = lang === "tweet" ? "tweet-fixture" : "eth-slice"
      assert.ok(r.candidates.every((c) => [...c.lowered.matchAll(/ from "([^"]+)"/g)].every((m) => m[1] === runtime)), r.candidates[2].lowered.split("\n")[0])
      assert.match(r.candidates[2].lowered, new RegExp(`from "${runtime}"`))
      assert.deepEqual((await server.call("attempts", { candidates: [...candidates].reverse() })).json.ranking[0], 0)
    })

    test("context, grammar and skill answer from the definition", async () => {
      const slice = (await server.call("context", { focus: l.focus, budget: 600 })).json
      assert.ok(slice.tokens <= 600 && slice.included[0].id === `focus:${l.focus}`, JSON.stringify(slice.included[0]))
      const grammar = (await server.call("grammar", { profile: l.profile })).json
      assert.match(grammar.lark, /^start:/m)
      assert.equal(grammar.manifest.profile, l.profile)
      const skill = (await server.call("skill")).json
      assert.match(skill.text, new RegExp(`^name: ${lang === "tweet" ? "tweet-fixture" : "eth-slice"}$`, "m"))
      assert.ok(skill.tokens <= skill.budget)
      assert.equal((await server.call("context", { focus: "NoSuchThing" })).isError, true)
    })

    test("the server ends when stdin closes and wrote nothing but JSON-RPC to stdout", async () => {
      assert.equal(await server.close(), 0)
      assert.deepEqual(server.noise, [])
      server = undefined
    })
  })
}
