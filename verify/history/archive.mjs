import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

// Last tree before f050698078 extracted the prior implementation. Read only
// the listed JS helpers. Never install or invoke the old repository's scripts.
export const revision = "1ac0a8445f6577b0d679a575c30fc0e1915e9347"
export const compiler = fileURLToPath(new URL("../../packages/compiler/bin/vibelang", import.meta.url))
export const ts = createRequire(new URL("../../packages/compiler/package.json", import.meta.url))("typescript")

export function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), "vibelang-history-"))
  const cleanup = () => rmSync(root, { recursive: true, force: true })
  if (t) t.after(cleanup)
  else after(cleanup)
  const write = (file, value) => {
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === "string" ? value : JSON.stringify(value))
    return path
  }
  return { root, write }
}

// The --fix refusal protocol was removed before the extraction. Its final
// implementation is available in the parent of 20cbcf0afa.
export const beforeFixRemoval = "64790727a2941506497f87882a9dfa5f84f585d6"

export function historical(path, snapshot = revision) {
  if (snapshot !== revision && snapshot !== beforeFixRemoval) throw new Error("Unexpected historical tree")
  return execFileSync("git", ["--no-replace-objects", "cat-file", "blob", snapshot + ":" + path], { encoding: "utf8" })
}

export function archive(folder, files, snapshot = revision) {
  const { root, write } = scratch()
  for (const file of files) {
    const name = file === "package.json" ? file : file + ".mjs"
    write(name, historical(folder + "/" + name, snapshot))
  }
  return file => import(pathToFileURL(join(root, file + ".mjs")))
}

export function proofTraces() {
  const proof = new URL("../lean/History.lean", import.meta.url)
  return JSON.parse(execFileSync("lean", ["-DwarningAsError=true", "--run", fileURLToPath(proof)], {
    cwd: new URL(".", proof), encoding: "utf8"
  }))
}
