// Shared helpers of the language-kit proof scripts (design 15.2, rule 4). Every proof records commands that really
// ran, with their exit codes; nothing here invents a result.
import { spawnSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { tmpdir, homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { measureFootprint as measure, LIMIT } from "../footprint.mjs"

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
export const artifactDir = (id) => join(ROOT, "artifacts", "lang-kit", id)

/** Runs a shell command from the repo root; returns { command, exit, stdout, stderr, ms }. */
export function runCommand(command, options = {}) {
  const started = Date.now()
  const r = spawnSync("sh", ["-c", command], { cwd: options.cwd ?? ROOT, env: { ...process.env, ...options.env }, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: options.timeout ?? 30 * 60_000 })
  const out = { command, exit: r.status ?? (r.signal ? 128 : 1), stdout: r.stdout ?? "", stderr: r.stderr ?? "", ms: Date.now() - started }
  if (options.echo !== false) process.stderr.write(`proof: ${command} -> exit ${out.exit} (${out.ms} ms)\n`)
  return out
}

/** Node's test reporter summary lines (ℹ tests / pass / fail / skipped) of one run. */
export function testCounts(text) {
  const n = (k) => Number(new RegExp(`^ℹ ${k} (\\d+)$`, "m").exec(text)?.[1] ?? 0)
  const skipped = [...text.matchAll(/^\s*﹣ (.*?) \(.*\) # SKIP(?: (.*))?$/gm)].map((m) => ({ name: m[1], reason: m[2] ?? "skipped" }))
  return { tests: n("tests"), pass: n("pass"), fail: n("fail"), skipped }
}

/** Runs `sh <runner>` (a kit package's test/run.sh) or `node --test <files>` and counts the results. */
export function runNodeTests(runnerOrFiles, options = {}) {
  const command = Array.isArray(runnerOrFiles) ? `node --test ${runnerOrFiles.join(" ")}` : `sh ${runnerOrFiles}`
  const r = runCommand(command, options)
  return { ...r, counts: testCounts(r.stdout + r.stderr) }
}

export function runBunTests(files, options = {}) {
  const r = runCommand(`bun test ${files.join(" ")}`, options)
  const n = (k) => Number(new RegExp(`^\\s*(\\d+) ${k}$`, "m").exec(r.stdout + r.stderr)?.[1] ?? 0)
  return { ...r, counts: { tests: n("pass") + n("fail"), pass: n("pass"), fail: n("fail"), skipped: [] } }
}

export const measureFootprint = () => Object.fromEntries(Object.entries(measure(ROOT)).map(([p, r]) => [p, r.bytes]))
export { LIMIT }

const ABSOLUTE = () => [ROOT, homedir(), tmpdir(), "/private/var/folders", "/private/tmp", "/Users/", "/home/"].filter(Boolean)
/** Throws when a text holds an absolute path of this machine (proofs carry repo-relative paths only). */
export function assertNoAbsolutePaths(text, label = "artifact") {
  const hit = ABSOLUTE().find((p) => text.includes(p))
  if (hit) throw new Error(`${label} contains an absolute path (${hit.slice(0, 12)}...)`)
  return text
}

/** Replaces machine paths in captured output with placeholders before it is written into an artifact. */
export function scrub(text, extra = {}) {
  let out = text
  for (const [path, label] of Object.entries(extra)) out = out.split(path).join(label)
  out = out.split(ROOT).join("<repo>").split(process.execPath).join("<node>")
  return out.replace(/\/private\/var\/folders\/[^\s'")]*\/(vibe-lang-[\w]+)/g, "<scratch:$1>").replace(/\/var\/folders\/[^\s'")]*\/(vibe-lang-[\w]+)/g, "<scratch:$1>").split(homedir()).join("<home>")
}

export function writeArtifact(id, name, content) {
  const path = join(artifactDir(id), name)
  mkdirSync(dirname(path), { recursive: true })
  const text = typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n"
  writeFileSync(path, assertNoAbsolutePaths(text, name))
  return `artifacts/lang-kit/${id}/${name}`
}

export function writeProof(id, proof) {
  return writeArtifact(id, "proof.json", proof)
}
