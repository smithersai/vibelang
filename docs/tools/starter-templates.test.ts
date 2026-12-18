import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { defaultCompiler, linkModules } from "./check-snippets"
import { stage } from "./first-run-stage"
import { prepareExample } from "../../scripts/prepare-examples.mjs"
import { packedArchive } from "../../scripts/release/npm-pack.mjs"

const repo = resolve(import.meta.dir, "../..")
const compiler = defaultCompiler()
const forms = join(repo, "typescript/built/local/vibelang-forms")
const templates = readdirSync(join(repo, "templates"), { withFileTypes: true }).filter(entry => entry.isDirectory())
const expected: Record<string, string> = { app: "Hello, VibeLang!\nRecovered from EmptyName\n" }
// Browser starters print nothing from Node, so they have no stdout contract;
// they still compile with zero diagnostics, have zero legacy sites and pass
// their tests.
const browser = ["effect-ui"]

// installBrowser installs a browser starter's own dependencies (its @effect/ui
// pins are not in the shared node_modules) with this checkout's compiler and
// Vite plugin and a packed runtime, so the runtime resolves the app's Effect.
function installBrowser(temp: string, app: string) {
  const tarballs = join(temp, "tarballs")
  mkdirSync(tarballs)
  const packed = spawnSync("npm", ["pack", join(repo, "packages/runtime"), "--pack-destination", tarballs, "--json", "--silent", "--ignore-scripts"], { encoding: "utf8" })
  expect(packed.status, packed.stderr).toBe(0)
  const runtime = join(tarballs, packedArchive(packed.stdout).filename)
  const effect = JSON.parse(readFileSync(join(repo, "packages/runtime/package.json"), "utf8")).devDependencies.effect
  prepareExample(join(repo, "templates", browser[0]), app, {
    vibelang: join(repo, "packages/compiler"), "vibelang-runtime": runtime, "vibelang-vite": join(repo, "packages/vite")
  }, effect)
  const installed = spawnSync("bun", ["install", "--no-cache"], { cwd: app, encoding: "utf8", timeout: 300_000 })
  expect(installed.status, installed.stdout + installed.stderr).toBe(0)
}

// No skip on a missing compiler/runtime: the queue must build this checkout.
test("every template has an exact output contract or is a browser starter", () => {
  expect(templates.map(entry => entry.name).sort()).toEqual([...Object.keys(expected), ...browser].sort())
})

for (const { name } of templates) {
  const isBrowser = browser.includes(name)
  test(`starter ${name}: zero diagnostics, zero legacy sites, ${isBrowser ? "" : "exact main output and "}tests`, async () => {
    const temp = mkdtempSync(join(tmpdir(), "starter-forms-"))
    try {
      const app = join(temp, name)
      if (isBrowser) installBrowser(temp, app)
      else {
        linkModules(temp)
        cpSync(join(repo, "templates", name), app, { recursive: true, filter: path =>
          !["node_modules", "dist", ".vibelang"].includes(path.split("/").at(-1)!) && !path.endsWith(".d.vibe.ts") })
      }
      const run = async (args: string[]) => {
        const result = await stage(args, { cwd: app, env: { ...process.env, VIBELANG_BINARY: compiler } })
        expect({ args, exitCode: result.exitCode, failure: result.failure, stderr: result.stderr })
          .toEqual({ args, exitCode: 0, failure: "", stderr: "" })
        return result.stdout
      }
      // The test config includes the test sources, which the production build
      // excludes; the browser starter's one config already includes them.
      const config = isBrowser ? "tsconfig.json" : "tsconfig.test.json"
      expect(await run([compiler, "-p", config, "--pretty", "false"])).toBe("")
      expect(await run([forms, "-legacy", config, "-compiler", compiler])).toBe("0 legacy sites\n")
      if (!isBrowser) expect(await run(["node", "--enable-source-maps", "dist/main.js"])).toBe(expected[name])
      const vitest = isBrowser ? join(app, "node_modules/vitest/vitest.mjs") : join(repo, "docs/tools/node_modules/vitest/vitest.mjs")
      const tests = await run(["node", vitest, "run"])
      expect(tests).toMatch(/\bTests\s+2 passed\b/)

      if (name === "app") {
        const main = join(app, "src/main.vibe")
        const current = readFileSync(main, "utf8")
        // Native negative controls: neither retired syntax nor warnings may pass.
        const controls = [
          current.replace('try greeter.greet("VibeLang")', 'try Greeter.greet("VibeLang")'),
          current.replace('greeter.greet("") catch effect (error) => {', 'try { try greeter.greet("") } catch (error) {'),
          current + "\nconst legacy: Effect<number> = succeed(1)\n",
          current + '\neffect function aliasCall() { const alias = Greeter; return try alias.greet("Ada") }\n',
        ]
        for (const [index, source] of controls.entries()) {
          expect(source).not.toBe(current)
          writeFileSync(main, source)
          if (index === 2) {
            const warning = await stage([compiler, "-p", "tsconfig.test.json", "--noEmit", "--pretty", "false"], { cwd: app })
            expect(warning.exitCode).toBe(0)
            expect(warning.stdout + warning.stderr).toContain("EK4856")
          }
          const rejected = await stage([forms, "-legacy", "tsconfig.test.json", "-compiler", compiler], { cwd: app })
          expect(rejected.exitCode, "legacy control " + index + ": " + rejected.stderr).not.toBe(0)
          expect(rejected.stderr).toContain("zero diagnostics")
        }
        writeFileSync(main, current + '\nfunction ordinary() { try { return 1 } catch { return 0 } }\nconst text = "try Greeter.greet and try { } catch";\n')
        expect(await run([forms, "-legacy", "tsconfig.test.json", "-compiler", compiler])).toBe("0 legacy sites\n")
      }
    } finally { rmSync(temp, { recursive: true, force: true }) }
  }, 180_000)
}
