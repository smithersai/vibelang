import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { posix } from "node:path"
import { test } from "node:test"

const root = new URL("../../../../", import.meta.url)

// The build library is not a dependency of this package. Load the graph with a
// stand-in that records each target's input patterns relative to the root.
const recorder = (base) => `
const at = path => path.startsWith("//") ? path.slice(2) : ${JSON.stringify(base)} + path
const none = () => []
export const Smithers = {
  file: at, glob: paths => [paths].flat().map(at), Filegroup: ({ srcs }) => [srcs].flat(Infinity),
  Shell: { Test: ({ data }) => data.flat(Infinity) }, Host: { bin: none }, Suite: none, Package: ({ targets }) => targets
}`

async function loadGraph() {
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== "@smthrs/targets") return next(specifier, context)
      const base = new URL(".", context.parentURL).href.slice(root.href.length)
      return { url: "data:text/javascript," + encodeURIComponent(recorder(base)), shortCircuit: true }
    }
  })
  try {
    const { Package } = await import(new URL("PACKAGE.ts", root))
    const { Package: packages } = await import(new URL("packages/PACKAGE.ts", root))
    return { ...packages, ...Package }
  } finally {
    hooks.deregister()
  }
}

// Main publishes passing results to a shared cache under a key built from these
// inputs. An undeclared file can break without the target ever running again.
test("cached targets declare the files their commands read", async () => {
  const graph = await loadGraph()
  const declares = (target, path) => graph[target].some((pattern) => posix.matchesGlob(path, pattern))
  const shipped = ["compiler", "create-vibelang"].flatMap((name) =>
    JSON.parse(readFileSync(new URL(`packages/${name}/package.json`, root), "utf8")).files
      .map((entry) => ({ name, path: `packages/${name}/${entry}` })))
  assert.ok(shipped.some(({ path }) => path.endsWith("/template")) && shipped.some(({ path }) => path.endsWith("/skills")))
  for (const { name, path } of shipped) {
    for (const target of ["packed-install", ...(name === "compiler" ? [] : ["starter-test"])]) {
      assert.ok(declares(target, path) || declares(target, path + "/nested/file"), `${target} omits ${path}`)
    }
  }
  const reads = {
    "packed-install": ["packages/create-vibelang/test/starter-regressions.test.mjs"],
    "starter-test": ["packages/create-vibelang/test/starter-regressions.test.mjs",
      "scripts/testing/property.mjs", "scripts/testing/property-slice.mjs"],
    "compiler-test": ["packages/compiler/core/index.mjs", "packages/create-vibelang/package.json", "scripts/release/npm-pack.mjs",
      ".github/workflows/core.yml", "PACKAGE.ts", "packages/PACKAGE.ts"],
    "docs-check": ["packages/compiler/bin/vibelang", "packages/compiler/core/index.mjs", "packages/compiler/skills/vibelang/SKILL.md",
      "docs/design/src/000-intro.md", "docs/design/vips/README.md", "docs/design/0.0.x-kernel-facts.json", "docs/user/inventory.md",
      "site/tsconfig.views.json", "site/vibe.tmLanguage.json", "package.json", "LICENSE"]
  }
  for (const [target, paths] of Object.entries(reads)) {
    for (const path of paths) {
      readFileSync(new URL(path, root))
      assert.ok(declares(target, path), `${target} omits ${path}`)
    }
  }
})
