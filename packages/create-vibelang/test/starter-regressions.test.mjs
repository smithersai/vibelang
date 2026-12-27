import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const compiler = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version
const packed = process.env.VIBELANG_PACKED_STARTER
const create = packed ? resolve(packed) : fileURLToPath(new URL("../bin/create-vibelang.mjs", import.meta.url))

// Keep the pre-truncation ASCII spelling explicit. The oracle does not assume
// that JS case folding or punctuation cleanup has been formally verified.
const cases = [
  { target: "", cleaned: "", reject: "empty directory argument" }, // 98e6dd348
  { target: "-it's here", cleaned: "it-s-here", quote: true }, // e730ac181, 98e6dd348
  { target: "_Node_Modules-", cleaned: "node_modules", name: "vibelang-app" }, // 661a03f2a
  { target: ".FAVICON.ico", cleaned: "favicon.ico", name: "vibelang-app" },
  { target: "A".repeat(214) + "Z", cleaned: "a".repeat(214) + "z", name: "a".repeat(214) }, // 1d209a623
  { target: "file", cleaned: "file", path: "file", reject: "is not a directory" }, // e6e1685b2
  { target: "file/app", cleaned: "app", path: "blockedParent", reject: "Could not create" }, // 34ec5ec0b
  { target: "missing", cleaned: "missing", install: "missing" } // 5272c36c7
]

function scenario(input) {
  const { target, cleaned, path = "available", install = "manual", manager = "pnpm" } = input
  const result = input.reject ? { reject: input.reject }
    : install === "missing" ? { recover: manager + " was not found" }
    : { steps: [manager + " install", manager + " run build", manager + " run start"] }
  const escaped = target.split("'").join("'\\''")
  const metadata = result.reject ? null : {
    name: input.name ?? (cleaned || "vibelang-app"), version: "0.0.0", compiler
  }
  return {
    sample: { target, cleaned, path, install, manager, compiler },
    expected: { result, metadata, escaped }
  }
}

function exercise(input) {
  const { sample, expected } = scenario(input)
  const { target, manager, path, install } = sample
  const { result, metadata, escaped } = expected
  const cwd = mkdtempSync(join(tmpdir(), "vibe-plan-"))
  try {
    if (path !== "available") writeFileSync(join(cwd, "file"), "keep")
    const flags = install === "manual" ? ["--no-install"] : []
    // Windows treats environment keys case-insensitively. Remove inherited
    // aliases before overriding PATH and the invoking package manager.
    const env = { ...process.env }
    for (const key of Object.keys(env)) {
      if (/^(path|npm_config_user_agent)$/i.test(key)) delete env[key]
    }
    const run = spawnSync(process.execPath, [create, ...flags, ...(input.extra ?? []), "--", target], {
      cwd, encoding: "utf8",
      // No manager on PATH. A missing installer must leave a usable scaffold,
      // whereas --no-install must never attempt installation in the first place.
      env: { ...env, PATH: cwd, npm_config_user_agent: manager + "/99" }
    })
    assert.equal(run.status, result.steps ? 0 : 1, run.error?.message ?? run.stderr)
    if (result.reject) {
      assert.ok(run.stderr.includes(result.reject), run.stderr)
      assert.equal(run.stdout, "")
      assert.deepEqual(readdirSync(cwd), path === "available" ? [] : ["file"])
      if (path !== "available") assert.equal(readFileSync(join(cwd, "file"), "utf8"), "keep")
      return
    }
    const app = join(cwd, target)
    const manifest = JSON.parse(readFileSync(join(app, "package.json")))
    assert.equal(manifest.name, metadata.name)
    assert.equal(manifest.version, metadata.version)
    assert.deepEqual(manifest.devDependencies, { vibelang: metadata.compiler })
    assert.doesNotMatch(readFileSync(join(app, "README.md"), "utf8"), /scripts\/setup\.sh|local VibeLang checkout/)
    if (result.recover) {
      assert.ok(run.stderr.includes(result.recover), run.stderr)
      assert.ok(run.stderr.includes(manager + " install in " + target), run.stderr)
      assert.doesNotMatch(run.stdout, /Next steps:/)
      return
    }
    const cd = "cd " + (target.startsWith("-") ? "-- " : "") + (input.quote ? "'" + escaped + "'" : target)
    assert.doesNotMatch(run.stdout, /Installing dependencies/)
    assert.deepEqual(run.stdout.trimEnd().split(/\r?\n/).slice(1),
      ["Next steps:", ...[cd, ...result.steps].map(command => "  " + command)])
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

for (const input of cases) {
  test("starter plan for " + JSON.stringify(input.target.slice(0, 24)), () => exercise(input))
}

// VIBELANG_CHECK_STARTER_PROOF=1 npm test --prefix packages/create-vibelang
// checks the universal model and its decision for each fixture against the CLI.
if (process.env.VIBELANG_CHECK_STARTER_PROOF === "1") {
  test("Lean starter decisions agree with the CLI regression expectations", () => {
    const vectors = cases.map(scenario)
    const proof = new URL("../../../verify/lean/Starter.lean", import.meta.url)
    const run = spawnSync("lean", ["-DwarningAsError=true", "--run", fileURLToPath(proof),
      ...vectors.map(({ sample }) => JSON.stringify(sample))], {
      cwd: new URL(".", proof), encoding: "utf8"
    })
    assert.equal(run.status, 0, run.error?.message ?? run.stderr + run.stdout)
    assert.deepEqual(run.stdout.trim().split("\n").map(line => JSON.parse(line)), vectors.map(v => v.expected))
  })
}

if (!packed) {
  test("generated targets preserve scaffold, recovery and manual install contracts", async () => {
    const fc = await import("fast-check")
    const { checkProperty } = await import("../../../scripts/testing/property.mjs")
    await checkProperty(fc, {
      name: "starter-plan",
      rule: "create-vibelang README: directory and --no-install behavior",
      command: "node --test packages/create-vibelang/test/starter-regressions.test.mjs",
      regressions: new URL("./property-regressions/", import.meta.url),
      arbitrary: fc.record({
        input: fc.oneof(
          fc.constantFrom(...cases),
          fc.integer({ min: 210, max: 226 }).map(n =>
            ({ target: "B".repeat(n), cleaned: "b".repeat(n), name: "b".repeat(Math.min(n, 214)) })),
          fc.array(fc.constantFrom("'", " ", "$", "#", "雪"), { minLength: 1, maxLength: 12 })
            .map(chars => ({ target: "-app" + chars.join("") + "end", cleaned: "app-end", quote: true }))
        ),
        manager: fc.constantFrom("pnpm", "bun", "npm", "yarn"),
        extra: fc.array(fc.constant("--no-git"), { maxLength: 4 })
      }),
      numRuns: 64,
      check: ({ input, manager, extra }) => exercise({ ...input, manager, extra })
    })
  })
}
