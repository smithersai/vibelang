// Type-checks the hand-written declaration files (*.d.mts) of each kit package on its own, with the published
// compiler (findBinary()), strict and with no ambient types: only the Node-side packages (lang-cli, lang-dev,
// lang-agent, lang-quality) get `types: ["node"]` from their own node_modules/@types.
//
//   node scripts/lang-kit/dts-check.mjs [--json]
// Exits 1 when a package's declarations do not type-check.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { KIT_PACKAGES } from "./footprint.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const NODE_SIDE = ["lang-cli", "lang-dev", "lang-agent", "lang-quality"]
const { findBinary } = await import(createRequire(join(ROOT, "packages/lang-cli/package.json")).resolve("vibelang/binary"))

function declarations(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".") || ["node_modules", "fixtures", "cases", "corpus"].includes(e.name)) continue
    if (e.isDirectory()) declarations(join(dir, e.name), out)
    else if (e.name.endsWith(".d.mts")) out.push(join(dir, e.name))
  }
  return out
}

const scratch = mkdtempSync(join(tmpdir(), "lang-kit-dts-"))
const results = {}
try {
  for (const p of KIT_PACKAGES) {
    const dir = join(ROOT, "packages", p), files = declarations(dir).sort()
    const node = NODE_SIDE.includes(p)
    const config = { compilerOptions: { noEmit: true, strict: true, module: "nodenext", moduleResolution: "nodenext", target: "es2022", skipLibCheck: false, types: node ? ["node"] : [], ...(node ? { typeRoots: [join(dir, "node_modules/@types")] } : {}) }, files }
    const project = join(scratch, `${p}.json`)
    writeFileSync(project, JSON.stringify(config))
    const r = spawnSync(findBinary(), ["-p", project], { encoding: "utf8" })
    results[`packages/${p}`] = { files: files.length, types: config.compilerOptions.types, exit: r.status, output: `${r.stdout}${r.stderr}`.split(ROOT).join("<repo>").trim() }
  }
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
const failed = Object.entries(results).filter(([, r]) => r.exit !== 0)
if (process.argv.includes("--json")) console.log(JSON.stringify({ results, failed: failed.map(([p]) => p) }, null, 2))
else {
  for (const [p, r] of Object.entries(results)) console.log(`${p.padEnd(28)} ${String(r.files).padStart(3)} .d.mts  types ${JSON.stringify(r.types).padEnd(9)} exit ${r.exit}${r.output ? `\n${r.output}` : ""}`)
  console.log(failed.length ? `dts-check: ${failed.length} package(s) do not type-check` : "dts-check: every kit package's declarations type-check on their own")
}
process.exitCode = failed.length ? 1 : 0
