import { requireOrSkip } from "./prerequisites.mjs"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import fc from "fast-check"
import { checkProperty } from "../../../scripts/testing/property.mjs"
import compile from "../knip.mjs"

// vibelang/knip's stubs carry the JSDoc TypeScript attaches to each export,
// whose tags Knip reads (`/** @public */` keeps an export no module imports).
// The oracle is TypeScript itself: for a module written in the syntax the two
// languages share, every exported name's JSDoc in the stub module equals its
// JSDoc in the original. drive-t3code found the gap on t3code's shared Net.
const repo = fileURLToPath(new URL("../../../", import.meta.url))
const native = process.env.VIBELANG_BINARY || join(repo, "typescript/built/local/tsc")
const modules = process.env.EFFECT_NODE_MODULES || join(repo, "experiments/node_modules")
const missing = [native, join(modules, "typescript")].find((path) => !existsSync(path))
const skip = requireOrSkip(missing !== undefined && `run typescript/vibelang/smoke.sh first; missing ${missing}`)
if (!process.env.VIBELANG_BINARY && !skip) process.env.VIBELANG_BINARY = native
const quote = "Type checkers use `.d.vibe.ts`; linters, Knip, bundlers and test runners read `.vibe`."

const trivia = ["/** @public */", "/** A doc. */", "/**\n * Two lines.\n * @internal\n */", "/* @public */", "// @public", "", "/***/"]
const after = ["", " /** @public */", " // @public", " /* note */"]
const kinds = ["const", "pair", "function", "class", "interface", "type", "local"]

function statement(kind, i) {
  return {
    const: `export const n${i} = 1`,
    pair: `export const n${i} = 1, m${i} = 2`,
    function: `export function n${i}() {}`,
    class: `export class N${i} {}`,
    interface: `export interface N${i} {}`,
    type: `export type N${i} = number`,
    local: `const n${i} = 1`,
  }[kind]
}

function source(input) {
  return input.map((s, i) => [...s.before.map((t) => t + "\n"), statement(s.kind, i), s.after, "\n"].join("")).join("")
}

// Each exported name and the text of the JSDoc comments TypeScript gives it.
function exportedDocs(ts, text) {
  const file = ts.createSourceFile("m.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const docs = {}
  const exported = (node) => ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export
  const read = (node) => ts.getJSDocCommentsAndTags(node).map((doc) => doc.getText(file))
  for (const node of file.statements) {
    if (ts.isVariableStatement(node) && exported(node.declarationList.declarations[0])) {
      for (const d of node.declarationList.declarations) docs[d.name.getText(file)] = read(d)
    } else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && exported(node)) {
      docs[node.name.getText(file)] = read(node)
    }
  }
  return docs
}

test("the JSDoc oracle quotes the current specification", () => {
  assert.ok(readFileSync(join(repo, "docs/design/src/007-tooling.md"), "utf8").includes(quote))
})

test("each export's stub has the JSDoc TypeScript attaches to the export", { skip }, async () => {
  const ts = createRequire(join(modules, "typescript/package.json"))("typescript")
  let diagnostics = ""
  await checkProperty(fc, {
    name: "knip-export-jsdoc",
    rule: "docs/design/src/007-tooling.md: " + quote + "; Knip reads an export's JSDoc tags",
    command: "node --test knip.property.test.mjs",
    regressions: new URL("./property-regressions/", import.meta.url),
    numRuns: 80,
    arbitrary: fc.array(fc.record({
      kind: fc.constantFrom(...kinds),
      before: fc.array(fc.constantFrom(...trivia), { maxLength: 3 }),
      after: fc.constantFrom(...after),
    }), { minLength: 1, maxLength: 5 }),
    artifacts: (input) => ({ "module.vibe": source(input) }),
    diagnostics: () => diagnostics,
    check: (input) => {
      const text = source(input)
      const stub = compile(text, "src/module.vibe")
      diagnostics = stub
      assert.deepEqual(exportedDocs(ts, stub), exportedDocs(ts, text))
    },
  })
})

// A file may hold module blocks (VIP-40) and import their exports by the block's name, which is
// no TypeScript statement. t3code's knip run lost every import of 86 web modules to one such line.
const blockNames = ["throwing", "parse", "check", "platform"]
const moduleBlocks = fc.uniqueArray(fc.record({
  name: fc.constantFrom(...blockNames),
  packages: fc.uniqueArray(fc.constantFrom("effect/Schema", "effect/DateTime", "./local.ts", "../up.vibe"), { maxLength: 3 }),
  exports: fc.uniqueArray(fc.constantFrom("encode", "decode", "toFixed", "stamp"), { minLength: 1, maxLength: 4 }),
  form: fc.constantFrom("named", "namespace", "renamed"),
  before: fc.boolean(),
}), { minLength: 1, maxLength: 4, selector: (block) => block.name })

function blockSource(blocks) {
  const lines = ['import { outer } from "./outer.ts"']
  const uses = ["outer"]
  blocks.forEach((block, index) => {
    const body = [
      ...block.packages.map((specifier, at) => `  import * as P${index}${at} from ${JSON.stringify(specifier)}`),
      ...block.exports.map((name) => `  export const ${name} = (value: number): string => String(value)`),
    ]
    const declaration = [`module ${block.name} {`, ...body, "}"]
    const local = (name) => `${name}${index}`
    const statement = block.form === "namespace" ? `import * as ${local("ns")} from ${block.name}`
      : `import { ${block.exports.map((name) => `${name} as ${local(name)}`).join(", ")} } from ${block.name}`
    uses.push(block.form === "namespace" ? `${local("ns")}.${block.exports[0]}(1)` : `${local(block.exports[0])}(1)`)
    lines.push(...(block.before ? [...declaration, statement] : [statement, ...declaration]))
  })
  lines.push(`export const all = () => [${uses.join(", ")}]`, "")
  return lines.join("\n")
}

test("a module with module blocks compiles to TypeScript that keeps every import of a module", { skip, timeout: 600_000 }, () => {
  const ts = createRequire(join(modules, "typescript/package.json"))("typescript")
  fc.assert(fc.property(moduleBlocks, (blocks) => {
    const output = compile(blockSource(blocks), "src/blocks.vibe")
    const file = ts.createSourceFile("blocks.ts", output, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    assert.deepEqual(file.parseDiagnostics.map((d) => d.messageText), [], output)
    const imported = file.statements.filter(ts.isImportDeclaration).map((node) => node.moduleSpecifier.text).sort()
    const expected = ["vibelang-runtime", "./outer.ts", ...blocks.flatMap((block) => block.packages)].sort()
    assert.deepEqual(imported, expected, output)
    assert.match(output, /^export const all = 0$/m)
  }), { numRuns: 200, seed: 20261201 })
})
