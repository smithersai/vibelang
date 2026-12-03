// The service pack against the Go mapper's goldens (test/fixtures/service), plus exact span-map positions and the
// prelude helpers it hands to the effect stage.
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { parity } from "./parity.mjs"
import { Engine, loadComposition, loadPacks } from "vibelang-lang-dag"
import { virtualToOriginalSpan } from "vibelang-lang-lower"

const here = fileURLToPath(new URL(".", import.meta.url))
const composition = join(here, "packs/vibe-prelude/service-schema.lang")
const fixtures = join(here, "fixtures/service")

async function engine() {
  const { composition: c } = loadComposition(composition)
  return new Engine(c, await loadPacks(c))
}

test("service fixtures match the Go mapper byte for byte, except recorded differences", async () => {
  const accepted = JSON.parse(readFileSync(join(fixtures, "accepted.json"), "utf8"))
  const result = await parity({ composition, goldens: join(fixtures, "goldens"), root: join(fixtures, "app/src"), accepted, show: 0 })
  assert.deepEqual(result.failed, [])
  assert.equal(result.total, 48)
  assert.equal(result.matched, 48 - Object.keys(accepted).length)
})

test("a service's name and members map to their source; the key class is synthesized", async () => {
  const source = "export service Users {\n  find(id: string): string\n  static readonly key = \"app/Users\"\n}\n"
  const p = (await engine()).project(join(fixtures, "app/src/exact.vibe"), source)
  assert.match(p.text, /export interface Users \{\n {2}find\(id: string\): string; readonly "~vibelang\/service"\?: "app\/Users" \} export abstract class Users extends \$service<Users>\("app\/Users"\) \{/)
  const name = p.text.indexOf("Users {")
  assert.deepEqual(virtualToOriginalSpan(p.segments, name, name + 5), [source.indexOf("Users"), source.indexOf("Users") + 5, 0])
  const find = p.text.indexOf("find(")
  assert.deepEqual(virtualToOriginalSpan(p.segments, find, find + 4), [source.indexOf("find"), source.indexOf("find") + 4, 0])
  const key = p.text.indexOf("static readonly")
  assert.deepEqual(virtualToOriginalSpan(p.segments, key, key + 6), [source.indexOf("static"), source.indexOf("static") + 6, 0])
})

test("the $service helper is aliased when the file spells it, in the one prelude line", async () => {
  const p = (await engine()).project(join(fixtures, "app/src/alias.vibe"), "// $service\nservice A { n: number }\n")
  assert.match(p.text, /^import \{ type \$PreludeLoaded, \$service as \$service_1 \} from "vibelang-ts-mapper\/prelude"; true satisfies \$PreludeLoaded;\n/)
  assert.match(p.text, /extends \$service_1<A>\("app\/src\/alias#A"\)/)
})

test("services keep TypeScript's meaning of the word: expressions, JSX containers and line breaks", async () => {
  const e = await engine()
  for (const source of ["const service = 1; export default service as number\n", "schema\nservice\nUsers\n", "service.find(1)\n"]) {
    assert.equal(e.project(join(fixtures, "app/src/plain.vibe"), source).text.replace(/^import[^\n]*\n/, ""), source)
  }
  const jsx = "const x = <p>{service S {}}</p>\n"
  assert.equal(e.project(join(fixtures, "app/src/plain.vibex"), jsx).text.replace(/^import[^\n]*\n/, ""), jsx)
})

test("a retired layer lowers to Layer.succeed, aliasing a Layer the file declares", async () => {
  const source = "service C { static readonly key = \"k\"; value: number }\ntype Layer = 1\nlayer Live: C {\n  readonly value = 1;\n}\n"
  const p = (await engine()).project(join(fixtures, "app/src/layer.vibe"), source)
  assert.match(p.text, /const Live = Layer_1\.succeed\(C, \{\n {2}value: 1\n\}\)/)
  assert.match(p.text, /^import \{ type \$PreludeLoaded, \$service, Layer as Layer_1 \}/)
})
