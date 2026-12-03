// Writes a pack's parity fixtures: each source becomes app/src/<name>, and the Go mapper's projection of it
// (typescript/tsc/cmd/vibelang-goldens, the artifacts/plugin-arch/goldens format) becomes goldens/<name>.json.
// Used by the per-pack generate.mjs scripts; run them once, the outputs are committed.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

export function writeGoldens(dir, sources) {
  const root = resolve(dir, "../../../../..")
  const src = join(dir, "app/src"), goldens = join(dir, "goldens")
  rmSync(src, { recursive: true, force: true }); rmSync(goldens, { recursive: true, force: true })
  mkdirSync(src, { recursive: true }); mkdirSync(goldens, { recursive: true })
  writeFileSync(join(dir, "app/package.json"), `{ "name": "app", "private": true }\n`)
  const requests = Object.entries(sources).map(([name, text]) => {
    writeFileSync(join(src, name), text)
    return { path: join(src, name), name }
  })
  const binary = process.env.VIBELANG_GOLDENS_BINARY ?? join(root, ".cache/bin/vibelang-goldens")
  if (!existsSync(binary)) spawnSync("go", ["build", "-trimpath", "-o", binary, "./cmd/vibelang-goldens"], { cwd: join(root, "typescript/tsc"), stdio: "inherit" })
  const out = spawnSync(binary, [], { input: requests.map(r => JSON.stringify({ path: r.path })).join("\n") + "\n", encoding: "utf8" })
  const lines = out.stdout.trim().split("\n")
  if (lines.length !== requests.length) throw new Error(`vibelang-goldens answered ${lines.length}/${requests.length}`)
  lines.forEach((line, i) => {
    const { path: _path, ...golden } = JSON.parse(line)
    writeFileSync(join(goldens, `${requests[i].name}.json`), `${JSON.stringify(golden)}\n`)
  })
  return requests.length
}
