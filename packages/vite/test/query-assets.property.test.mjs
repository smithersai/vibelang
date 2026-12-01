import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import fc from "fast-check"
import { build } from "vite"
import vibelang from "../src/index.js"
import { checkProperty } from "../../../scripts/testing/property.mjs"

const repo = fileURLToPath(new URL("../../../", import.meta.url))
const compiler = process.env.VIBELANG_BINARY || join(repo, "packages/compiler/native/vibelang")

// A file whose name TypeScript reads as extensionless (`data.onto`, `notes`)
// can sit beside the VibeLang module that name resolves to (`data.onto.vibe`).
// `?raw` asks for the named file's text, so the file that is there is served.
async function rawImport(root, { stem, extension, exact }) {
  const name = stem + extension
  const directory = await mkdtemp(join(root, "case-"))
  await writeFile(join(directory, `${name}.vibe`), `export const lowered = ${JSON.stringify(`lowered ${name}`)}\n`)
  if (exact) await writeFile(join(directory, name), `source of ${name}\n`)
  await writeFile(join(directory, "entry.js"), `import text from "./${name}?raw"\nexport const read = text\n`)
  const result = await build({
    root: directory, configFile: false, plugins: [vibelang({ compiler })], logLevel: "silent",
    build: { write: false, minify: false, lib: { entry: join(directory, "entry.js"), formats: ["es"] } }
  })
  return (result.output || result[0].output).filter((file) => file.type === "chunk").map((file) => file.code).join("\n")
}

test("a ?raw import of a file that is there is that file, not the .vibe module beside it", async (t) => {
  const base = join(repo, "packages/vite/test/.fixtures")
  await mkdir(base, { recursive: true })
  const root = await mkdtemp(join(base, "query-assets-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  await writeFile(join(root, "package.json"), '{"type":"module"}')
  await writeFile(join(root, "tsconfig.json"), JSON.stringify({
    compilerOptions: { target: "ES2022", module: "ESNext", moduleResolution: "Bundler", strict: true, skipLibCheck: true, types: [] },
    include: ["**/*.vibe"]
  }))
  const check = async (input) => {
    const name = input.stem + input.extension
    const code = await rawImport(root, input)
    if (input.exact) {
      assert.match(code, new RegExp(`source of ${name.replaceAll(".", "\\.")}`), `${name}?raw must read ${name}`)
      assert.doesNotMatch(code, /lowered /, `${name}?raw must not read ${name}.vibe`)
    } else {
      // Nothing is named exactly, so the extensionless lookup still reaches the module's text.
      assert.match(code, /lowered /, `${name}?raw reaches ${name}.vibe when ${name} is absent`)
    }
  }
  // The case that was found: an ontology source beside its lowered module.
  await check({ stem: "t3code", extension: ".onto", exact: true })
  await check({ stem: "t3code", extension: ".onto", exact: false })
  await checkProperty(fc, {
    name: "vite-query-names-existing-file",
    rule: "An import with a query that names an existing file is served from that file, whatever .vibe module TypeScript's extensionless lookup would find beside it.",
    arbitrary: fc.record({
      stem: fc.array(fc.constantFrom("a", "b", "data", "x1", "_"), { minLength: 1, maxLength: 3 }).map((parts) => parts.join("")),
      extension: fc.constantFrom("", ".onto", ".txt", ".md", ".graphql", ".v2", ".onto.bak"),
      exact: fc.boolean()
    }),
    numRuns: 200, check, command: "node --test test/query-assets.property.test.mjs"
  })
})
