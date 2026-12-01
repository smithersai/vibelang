import assert from "node:assert/strict"
import { test } from "node:test"
import { formatSource } from "../format.mjs"

// The declarations and statements of VIP-74, 75, 77, 78 and 79 format without
// losing a token, and formatting the result again changes nothing.
const forms = {
  "schema data (VIP-74)": [
    "export   schema   data Shape {\n  Empty\n  Circle {readonly radius:number}\n  Rectangle { width:number;height?:number }\n}\n",
    ["schema data Shape", "Circle { readonly radius: number }", "height?: number"],
  ],
  "tagged catch (VIP-75)": [
    'export effect function f(id: string) {\n  return fetchItem(id)   catch {when NotFound:"missing";\n   when RateLimited(let e):try sleep(e.retryAfter),"retry";default:"rest"}\n}\n',
    ['when NotFound: "missing";', 'when RateLimited(let e): try sleep(e.retryAfter), "retry";', 'default: "rest"'],
  ],
  "brand and where (VIP-77)": [
    'export schema NoteId = brand string\nexport schema Tagged = brand "app/Tagged" string\nexport schema Port = int where 1..65535\nexport schema Ratio = number where 0..<1\nexport schema Slug = string where /^[a-z0-9-]+$/ && (s) => s.length <= 64\nexport schema User {\n  readonly id:brand string\n  readonly age:   int where 0..150\n  readonly bio?: string where (s) => s.length <= 500\n}\n',
    ["schema NoteId = brand string", 'brand "app/Tagged" string', "int where 1..65535", "number where 0..<1", "string where /^[a-z0-9-]+$/ && (s) => s.length <= 64", "readonly id: brand string", "readonly age: int where 0..150"],
  ],
  "api (VIP-78)": [
    'export api NotesApi {\n  base "/api"\n\n  GET "/notes" as list (query: { q?: string }) -> ReadonlyArray<Note>\n  GET "/notes/:id" as get (path: { id: NoteId }) -> Note ! NoteNotFound @ 404\n\n  group health {\n    GET "/health" -> { readonly ok: boolean }\n  }\n}\n',
    ['base "/api"', 'GET "/notes/:id" as get (path: { id: NoteId }) -> Note ! NoteNotFound @ 404', "group health {"],
  ],
  "defer (VIP-79)": [
    "export effect function f(log: string[]) {\n  defer log.push(\"a\")\n  defer try orDie(close())\n  defer {try step(log)}\n  defer (exit) {log.push(exit._tag)}\n  return 1\n}\n",
    ['defer log.push("a")', "defer try orDie(close())", "defer {\n    try step(log)\n  }", "defer (exit) {\n    log.push(exit._tag)\n  }"],
  ],
}

for (const [name, [source, kept]] of Object.entries(forms)) {
  test(`formatting accepts ${name}`, () => {
    const formatted = formatSource(source, "alpha-forms.vibe")
    for (const text of kept) assert.ok(formatted.includes(text), `${JSON.stringify(text)} is missing from:\n${formatted}`)
    assert.equal(formatSource(formatted, "alpha-forms.vibe"), formatted)
  })
}
