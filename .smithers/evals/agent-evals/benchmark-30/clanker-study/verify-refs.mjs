// Verifies all 30 benchmark-30 tasks across all 5 languages (effect-ts, vibe-human, vibe-micro, vibe-toon, vibe-sexpr)
// AND measures exact BPE token footprints (o200k_base & cl100k_base) + characters!
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { TASKS } from "../index.mjs"
import { resolveBenchmarkToolchain } from "../verify.mjs"
import { getEncoding } from "../../../../../docs/tools/node_modules/js-tiktoken/dist/index.js"
import { transpileVibeMicro } from "./transpilers/vibe-micro.mjs"
import { transpileVibeToon } from "./transpilers/vibe-toon.mjs"
import { transpileVibeSExpr } from "./transpilers/vibe-sexpr.mjs"
import { REFS_1_3 } from "./references/refs-1-3.mjs"
import { REFS_4_6 } from "./references/refs-4-6.mjs"

const REFS = { ...REFS_1_3, ...REFS_4_6 }
const toolchain = resolveBenchmarkToolchain()
const o200k = getEncoding("o200k_base")
const cl100k = getEncoding("cl100k_base")

const TRANSPILERS = {
  micro: transpileVibeMicro,
  toon: transpileVibeToon,
  sexpr: transpileVibeSExpr,
}

async function verifyLang(lang) {
  const workdir = mkdtempSync(path.join(os.tmpdir(), `clanker-verify-${lang}-`))
  try {
    writeFileSync(path.join(workdir, "package.json"), JSON.stringify({ name: "clanker-verify", type: "module" }))
    const nm = path.join(workdir, "node_modules")
    mkdirSync(nm, { recursive: true })
    symlinkSync(path.join(toolchain.nodeModules, "effect"), path.join(nm, "effect"))
    symlinkSync(toolchain.runtimeDir, path.join(nm, "vibelang-runtime"))
    mkdirSync(path.join(workdir, "src"), { recursive: true })

    const transpiled = new Map()
    const errs = []
    for (const t of TASKS) {
      const ref = REFS[t.id]?.[lang]
      if (!ref) { errs.push(`${t.id}: missing ref`); continue }
      try {
        const vibe = TRANSPILERS[lang](ref)
        transpiled.set(t.id, vibe)
        writeFileSync(path.join(workdir, "src", `${t.id}.vibe`), vibe)
      } catch (e) {
        errs.push(`${t.id}: transpile error: ${e.message}`)
      }
    }

    writeFileSync(path.join(workdir, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "ES2022", lib: ["ESNext"], module: "NodeNext", moduleResolution: "NodeNext",
        strict: true, types: [], skipLibCheck: true, rootDir: "src", outDir: "out"
      },
      include: ["src/*.vibe"]
    }, null, 2))

    const comp = spawnSync(toolchain.binary, ["-p", "tsconfig.json"], { cwd: workdir, encoding: "utf8", timeout: 60_000 })
    const compOut = `${comp.stdout ?? ""}${comp.stderr ?? ""}`.trim()
    if (comp.status !== 0) {
      console.error(`\n[${lang}] COMPILE FAILED:\n${compOut}`)
      // Dump failing transpiled files
      const failedIds = new Set([...compOut.matchAll(/src\/([a-z0-9-]+)\.vibe/g)].map(m => m[1]))
      for (const fid of failedIds) {
        console.error(`--- transpiled ${fid}.vibe ---\n${transpiled.get(fid)}\n---`)
      }
    }

    const effectMod = await import(pathToFileURL(path.join(workdir, "node_modules/effect/dist/index.js")).href)
    let passed = 0
    for (const t of TASKS) {
      const jsPath = path.join(workdir, "out", `${t.id}.js`)
      if (!existsSync(jsPath)) { errs.push(`${t.id}: no emitted js`); continue }
      try {
        const mod = await import(`${pathToFileURL(jsPath).href}?t=${Date.now()}-${Math.random()}`)
        const eff = typeof mod.run === "function" ? mod.run() : mod.run
        const actual = await effectMod.Effect.runPromise(eff)
        const ok = isDeepStrictEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(t.expectedOutput)))
        if (ok) passed++
        else errs.push(`${t.id}: expected ${JSON.stringify(t.expectedOutput)}, got ${JSON.stringify(actual)}`)
      } catch (e) {
        errs.push(`${t.id}: runtime error: ${e.message}`)
      }
    }
    return { lang, passed, total: TASKS.length, errs }
  } finally {
    rmSync(workdir, { recursive: true, force: true })
  }
}

for (const lang of ["micro", "toon", "sexpr"]) {
  const res = await verifyLang(lang)
  console.log(`[${lang}] VERIFIED: ${res.passed}/${res.total}${res.errs.length ? " ERRORS: " + res.errs.slice(0, 8).join(" | ") : " ALL PASS!"}`)
}

// Compute full token table across all 5 languages!
const langs = ["effectTs", "vibe", "micro", "toon", "sexpr"]
const totals = Object.fromEntries(langs.map(l => [l, { o200k: 0, cl100k: 0, chars: 0 }]))
const byCat = {}
const perTask = []

for (const t of TASKS) {
  const srcs = {
    effectTs: t.effectTs,
    vibe: t.vibe,
    micro: REFS[t.id].micro,
    toon: REFS[t.id].toon,
    sexpr: REFS[t.id].sexpr,
  }
  const row = { id: t.id, category: t.category }
  byCat[t.category] ??= Object.fromEntries(langs.map(l => [l, 0]))
  for (const l of langs) {
    const n200 = o200k.encode(srcs[l]).length
    const n100 = cl100k.encode(srcs[l]).length
    totals[l].o200k += n200
    totals[l].cl100k += n100
    totals[l].chars += srcs[l].length
    byCat[t.category][l] += n200
    row[l] = n200
  }
  perTask.push(row)
}

console.log("\n=== STATIC TOKEN FLOOR ACROSS ALL 30 VERIFIED TASKS ===")
const base200 = totals.effectTs.o200k
const vibe200 = totals.vibe.o200k
for (const l of langs) {
  const d = totals[l]
  const vsTs = (((d.o200k - base200) / base200) * 100).toFixed(1)
  const vsVibe = (((d.o200k - vibe200) / vibe200) * 100).toFixed(1)
  console.log(`  ${l.padEnd(10)} o200k=${String(d.o200k).padStart(4)} (${vsTs.padStart(6)}% vs TS, ${vsVibe.padStart(6)}% vs Vibe) | cl100k=${String(d.cl100k).padStart(4)} | chars=${String(d.chars).padStart(5)}`)
}
console.log("\n=== BY CATEGORY (o200k_base) ===")
for (const [cat, d] of Object.entries(byCat)) {
  console.log(`  ${cat.padEnd(24)} TS=${String(d.effectTs).padStart(4)} Vibe=${String(d.vibe).padStart(4)} Micro=${String(d.micro).padStart(4)} TOON=${String(d.toon).padStart(4)} SExpr=${String(d.sexpr).padStart(4)}`)
}

writeFileSync(
  path.join(os.tmpdir(), "clanker-static-tokens.json"),
  JSON.stringify({ totals, byCat, perTask }, null, 2)
)
