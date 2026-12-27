import assert from "node:assert/strict"
import { mkdirSync, readFileSync, symlinkSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, isAbsolute, join } from "node:path"
import { pathToFileURL } from "node:url"
import { historical, scratch } from "../history/archive.mjs"

const plugin = scratch()
plugin.write("package.json", { type: "module" })
const require = createRequire(join(plugin.root, "package.json"))
for (const [pkg, expected, path] of [
  ["magic-string", "1.4.3", process.env.VIBELANG_MAGIC_STRING],
  ["@jridgewell/remapping", "2.3.5", process.env.VIBELANG_REMAPPING],
  ["vite", /^8\./, process.env.VIBELANG_VITE]
]) {
  assert.ok(path && isAbsolute(path), "supply the " + pkg + " package directory")
  const metadata = JSON.parse(readFileSync(join(path, "package.json"), "utf8"))
  assert.equal(metadata.name, pkg)
  if (typeof expected === "string") assert.equal(metadata.version, expected)
  else assert.match(metadata.version, expected)
  const location = join(plugin.root, "node_modules", pkg)
  mkdirSync(dirname(location), { recursive: true })
  symlinkSync(path, location, "junction")
}
for (const file of ["index", "url-output", "relative-output", "worker-output", "paths-imports", "relative-imports", "vibe-directive"]) {
  plugin.write(file + ".js", historical("packages/vite/src/" + file + ".js"))
}
const url = name => pathToFileURL(join(plugin.root, name + ".js")).href
const { default: vibelang } = await import(url("index"))
const { build } = await import(pathToFileURL(require.resolve("vite")).href)

export { plugin, url, vibelang, build }
