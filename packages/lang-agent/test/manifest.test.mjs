// The package manifest the foundation wrote (design 4.1, 4.2): name, privacy, version, exports, pinned
// dependencies and link edges. It keeps passing as later waves add files.
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { test } from "node:test"

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const expected = {
  "name": "vibelang-lang-agent",
  "exports": [
    "./context",
    "./health",
    "./mcp",
    "./ext/context",
    "./ext/health",
    "./ext/mcp",
    "./package.json"
  ],
  "dependencies": {
    "vibelang-lang": "link:../lang",
    "vibelang-lang-ontology": "link:../lang-ontology",
    "vibelang-lang-cli": "link:../lang-cli",
    "vibelang-lang-skill": "link:../lang-skill"
  },
  "devDependencies": {
    "vibelang-lang-grammar": "link:../lang-grammar",
    "vibelang-lang-dev": "link:../lang-dev",
    "vibelang": "0.0.15",
    "effect": "4.1.1",
    "@effect/platform-node": "4.1.1",
    "vibelang-runtime": "0.0.15",
    "fast-check": "4.10.2"
  },
  "peerDependencies": {
    "effect": "^4.1.0",
    "@effect/platform-node": "^4.1.0",
    "vibelang-lang-grammar": "0.0.1",
    "vibelang-lang-dev": "0.0.1"
  }
}

test("the manifest is a private, version 0.0.1 ES module package with the repo's engines range", () => {
  assert.equal(pkg.name, expected.name)
  assert.equal(pkg.private, true)
  assert.equal(pkg.version, "0.0.1")
  assert.equal(pkg.type, "module")
  assert.equal(pkg.license, "Apache-2.0")
  assert.equal(pkg.engines?.node, "^22.22.3 || >=24.11.1")
})

test("every exports subpath of design section 10 is declared, each with types", () => {
  assert.deepEqual(Object.keys(pkg.exports), expected.exports)
  for (const [subpath, target] of Object.entries(pkg.exports)) {
    if (typeof target === "object") assert.ok(target.types?.endsWith(".d.mts") && target.default?.endsWith(".mjs"), subpath)
    if (typeof target === "object") assert.ok(existsSync(new URL(`../${target.types}`, import.meta.url)), `${subpath} types file exists`)
  }
})

test("dependencies are pinned exactly and kit packages are link: edges", () => {
  assert.deepEqual(pkg.dependencies ?? {}, expected.dependencies)
  assert.deepEqual(pkg.devDependencies ?? {}, expected.devDependencies)
  assert.deepEqual(pkg.peerDependencies ?? {}, expected.peerDependencies)
  for (const [name, spec] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    if (name.startsWith("vibelang-lang")) assert.match(spec, /^link:\.\.\/lang(-[a-z]+)?$/, name)
    else assert.match(spec, /^\d+\.\d+\.\d+$/, `${name} is pinned exactly`)
  }
})

test("bun.lock was committed by the foundation", () => {
  assert.ok(existsSync(new URL("../bun.lock", import.meta.url)))
})
