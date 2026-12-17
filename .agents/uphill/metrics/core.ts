import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spawnSync } from "node:child_process"
import { emit, ROOT } from "./_lib.ts"

const read = (file: string) => JSON.parse(readFileSync(file, "utf8"))
const core = join(ROOT, "packages/compiler")
const manifest = read(join(core, "package.json"))
const lock = read(join(core, "package-lock.json"))
const ts = manifest.dependencies.typescript
emit(
  "upstream-typescript",
  /^\d+\.\d+\.\d+$/.test(ts) && lock.packages["node_modules/typescript"]?.version === ts ? "pass" : "fail"
)
const hasDomains = Object.keys(lock.packages).some((path) =>
  /node_modules\/(?:effect|@effect\/[^/]+|@smthrs\/[^/]+|vibelang-(?:effect|smithers|proofs|runtime))$/.test(
    path
  )
)
emit("default-dependencies", hasDomains ? "fail" : "pass")
const registration = manifest.exports["./register"]
const entry = typeof registration === "string" ? registration : registration?.import
emit(
  "package-surface",
  [manifest.bin?.vibe, manifest.exports["."]?.import, entry].every(
    (p) => typeof p === "string" && existsSync(join(core, p))
  )
    ? "pass"
    : "fail"
)
const directory = mkdtempSync(join(tmpdir(), "vibe-metric-"))
try {
  const destination = join(directory, "application")
  const created = spawnSync(
    process.execPath,
    [resolve("packages/create-vibelang/bin/create-vibelang.mjs"), destination, "--no-install"],
    { cwd: directory, encoding: "utf8" }
  )
  const plain =
    created.status === 0 &&
    existsSync(join(destination, "src/index.ts")) &&
    !existsSync(join(destination, "vibe.config.json")) &&
    Object.keys(read(join(destination, "package.json")).dependencies ?? {}).length === 0
  emit("plain-starter", plain ? "pass" : "fail")
} finally {
  rmSync(directory, { recursive: true, force: true })
}
const lesson = readFileSync(join(ROOT, "docs/user/src/001-onboarding.md"), "utf8")
emit("onboarding", /TypeScript/i.test(lesson) && /tsconfig\.json/.test(lesson) ? "pass" : "fail")
