import { strict as assert } from "node:assert"
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const create = fileURLToPath(new URL("../bin/create-vibelang.mjs", import.meta.url))
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version

function run(cwd, ...args) {
  return spawnSync(process.execPath, [create, ...args], { cwd, encoding: "utf8", env: { ...process.env, npm_config_user_agent: "npm/11.0.0 node/v26.0.0" } })
}

test("copies the starter app and pins the VibeLang packages to its own version", () => {
  const scratch = mkdtempSync(join(tmpdir(), "create-vibelang-"))
  try {
    const result = run(scratch, "My App", "--no-install", "--no-git")
    assert.equal(result.status, 0, result.stderr)
    const app = join(scratch, "My App")
    for (const file of ["src/index.ts", "tsconfig.json", ".gitignore", "README.md"]) {
      assert.ok(existsSync(join(app, file)), file)
    }
    const manifest = JSON.parse(readFileSync(join(app, "package.json"), "utf8"))
    assert.equal(manifest.name, "my-app")
    assert.deepEqual(manifest.devDependencies, {vibelang: version})
    assert.equal(manifest.dependencies, undefined)
    assert.ok(!existsSync(join(app, "vibe.config.json")))
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test("leaves files generated in the template out of a new app", (t) => {
  const directory = scratch(t)
  const own = join(directory, "own")
  for (const part of ["bin", "package.json", "template"]) {
    cpSync(fileURLToPath(new URL("../" + part, import.meta.url)), join(own, part), { recursive: true })
  }
  const files = (app) => readdirSync(join(directory, app), { recursive: true }).sort()
  const scaffold = (app) => {
    const result = spawnSync(process.execPath, [join(own, "bin/create-vibelang.mjs"), app, "--no-install"], {
      cwd: directory, encoding: "utf8"
    })
    assert.equal(result.status, 0, result.stderr)
  }
  scaffold("clean")
  // What installing and building the template in place leaves behind.
  for (const file of ["node_modules/vibelang/index.js", "dist/index.js", ".vibe/declarations/index.d.ts", ".prototype/x", "bun.lock"]) {
    mkdirSync(join(own, "template", file, ".."), { recursive: true })
    writeFileSync(join(own, "template", file), "generated")
  }
  scaffold("built")
  assert.ok(files("clean").includes("tsconfig.json"))
  assert.deepEqual(files("built"), files("clean"))
})

test("refuses a directory that is not empty", () => {
  const scratch = mkdtempSync(join(tmpdir(), "create-vibelang-"))
  try {
    mkdirSync(join(scratch, "app"))
    writeFileSync(join(scratch, "app", "keep.txt"), "mine")
    const result = run(scratch, "app", "--no-install")
    assert.equal(result.status, 1)
    assert.match(result.stderr, /app is not empty/)
    assert.equal(readFileSync(join(scratch, "app", "keep.txt"), "utf8"), "mine")
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test("rejects unknown options", () => {
  const result = run(tmpdir(), "--template", "x")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /unknown option --template/)
})

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), "create-vibelang-cli-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return directory
}

test("help and version exit successfully without creating an app", (t) => {
  const directory = scratch(t)
  for (const flag of ["-h", "--help", "-v", "--version"]) {
    const result = run(directory, flag)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), flag.endsWith("h") || flag === "--help"
      ? "Usage: create-vibelang [directory] [--no-install]" : version)
    assert.ok(!existsSync(join(directory, "vibelang-app")))
  }
})

test("rejects extra positional arguments before writing files", (t) => {
  const directory = scratch(t)
  const result = run(directory, "first", "second", "--no-install")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /unexpected argument second/)
  assert.ok(!existsSync(join(directory, "first")))
})

test("uses the default directory and accepts an existing empty directory", (t) => {
  const directory = scratch(t)
  mkdirSync(join(directory, "vibelang-app"))
  const result = run(directory, "--no-install")
  assert.equal(result.status, 0, result.stderr)
  const manifest = JSON.parse(readFileSync(join(directory, "vibelang-app/package.json"), "utf8"))
  assert.equal(manifest.name, "vibelang-app")
})

test("can scaffold the current directory", (t) => {
  const directory = scratch(t)
  const result = run(directory, ".", "--no-install")
  assert.equal(result.status, 0, result.stderr)
  assert.ok(existsSync(join(directory, "src/index.ts")))
})

test("normalizes directory names to npm package names", (t) => {
  const directory = scratch(t)
  for (const [name, expected] of [["Hello WORLD!", "hello-world"], ["...Hidden_App--", "hidden_app"], ["日本語", "vibelang-app"], ["A~B.C_2", "a~b.c_2"]]) {
    const result = run(directory, name, "--no-install")
    assert.equal(result.status, 0, result.stderr)
    const manifest = JSON.parse(readFileSync(join(directory, name, "package.json"), "utf8"))
    assert.equal(manifest.name, expected)
  }
})

const windows = process.platform === "win32"

function writeInstaller(bin, manager, source) {
  if (windows) {
    writeFileSync(join(bin, manager + ".mjs"), source)
    writeFileSync(join(bin, manager + ".cmd"),
      `@echo off\r\n"${process.execPath}" "%~dp0${manager}.mjs" %*\r\nexit /b %errorlevel%\r\n`)
  } else {
    writeFileSync(join(bin, manager), `#!${process.execPath}\n${source}`, { mode: 0o755 })
  }
}

// Exercise the printed POSIX command in Git Bash on Windows. Its pwd -W
// returns the native drive path, which Node can resolve just like pwd -P.
function checkDirectory(directory, name, command) {
  const shell = windows ? join(process.env.ProgramFiles, "Git", "bin", "bash.exe") : "/bin/sh"
  const pwd = windows ? "pwd -W" : "pwd -P"
  const changed = spawnSync(shell, ["-c", command + " && " + pwd], { cwd: directory, encoding: "utf8" })
  if (changed.error) throw changed.error
  assert.equal(changed.status, 0, changed.stderr)
  // Windows temp paths can use an 8.3 alias that Git Bash expands. Compare
  // directory identities so both spellings must resolve to the same object.
  const actual = statSync(changed.stdout.trim(), { bigint: true })
  const expected = statSync(join(directory, name), { bigint: true })
  assert.equal(actual.dev, expected.dev)
  assert.equal(actual.ino, expected.ino)
}

// Exercise real subprocess installation without contacting a registry. Each
// shim records the cwd and arguments, and proves the template was ready first.
test("rejects an empty directory argument before writing files", (t) => {
  const directory = scratch(t)
  const result = run(directory, "", "--no-install")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /empty directory argument/)
  assert.deepEqual(readdirSync(directory), [])
})

for (const manager of ["npm", "bun", "pnpm", "yarn"]) {
  test(`--no-install prints the missing ${manager} install step before the build`, (t) => {
    const directory = scratch(t)
    const result = spawnSync(process.execPath, [create, "app", "--no-install"], {
      cwd: directory, encoding: "utf8",
      env: { ...process.env, npm_config_user_agent: `${manager}/99.0.0` }
    })
    assert.equal(result.status, 0, result.stderr)
    assert.ok(result.stdout.includes(`cd app\n  ${manager} install\n  ${manager} run build\n  ${manager} run start`))
    assert.doesNotMatch(result.stdout, /Installing dependencies/)
  })

  test(`installs with the invoking ${manager} and prints its next steps`, (t) => {
    const directory = scratch(t)
    const bin = join(directory, "bin")
    mkdirSync(bin)
    writeInstaller(bin, manager, `import { writeFileSync, existsSync } from "node:fs"\nwriteFileSync(${JSON.stringify(join(directory, "install.json"))}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), ready: existsSync("src/index.ts") }))\n`)
    const result = spawnSync(process.execPath, [create, "app"], {
      cwd: directory, encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, npm_config_user_agent: `${manager}/99.0.0` }
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(readFileSync(join(directory, "install.json"), "utf8")), {
      argv: ["install"], cwd: realpathSync(join(directory, "app")), ready: true
    })
    assert.match(result.stdout, new RegExp(`Installing dependencies with ${manager}`))
    assert.match(result.stdout, new RegExp(`${manager} run build`))
    assert.doesNotMatch(result.stdout, new RegExp(`cd app\\n  ${manager} install`))
  })
}

test("propagates install failure and leaves a recoverable scaffold", (t) => {
  const directory = scratch(t)
  const bin = join(directory, "bin")
  mkdirSync(bin)
  writeInstaller(bin, "npm", "process.exit(42)\n")
  const result = spawnSync(process.execPath, [create, "app"], {
    cwd: directory, encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, npm_config_user_agent: "npm/11" }
  })
  assert.equal(result.status, 42)
  assert.match(result.stderr, /npm install failed\. Run it again in app/)
  assert.ok(existsSync(join(directory, "app/src/index.ts")))
  assert.doesNotMatch(result.stdout, /Next steps:/)
})

test("falls back to the host package manager for an unknown user agent", (t) => {
  const directory = scratch(t)
  const result = spawnSync(process.execPath, [create, "app", "--no-install"], {
    cwd: directory, encoding: "utf8", env: { ...process.env, npm_config_user_agent: "other/1" }
  })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, new RegExp(`${process.versions.bun ? "bun" : "npm"} run build`))
})

test("a missing installer exits with failure and useful recovery instructions", (t) => {
  const directory = scratch(t)
  const result = spawnSync(process.execPath, [create, "app"], {
    cwd: directory, encoding: "utf8",
    env: { ...process.env, PATH: directory, npm_config_user_agent: "pnpm/99" }
  })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /pnpm was not found/)
  assert.match(result.stderr, /Install pnpm.*pnpm install.*app/)
  assert.ok(existsSync(join(directory, "app/src/index.ts")))
  assert.doesNotMatch(result.stdout, /Next steps:/)
})

// 01108b7e8 fixed both the template and the generated app. Test the template
// separately because the CLI overwrites its version during scaffolding.
test("the starter template has a fresh version and standalone instructions", () => {
  const manifest = JSON.parse(readFileSync(new URL("../template/package.json", import.meta.url), "utf8"))
  assert.equal(manifest.version, "0.0.0")
  const readme = readFileSync(new URL("../template/README.md", import.meta.url), "utf8")
  assert.doesNotMatch(readme, /scripts\/setup\.sh|local VibeLang checkout/)
})

test("the packaged template resets stale metadata, restores dotfiles and excludes generated artifacts", (t) => {
  const directory = scratch(t)
  const packaged = join(directory, "package")
  mkdirSync(join(packaged, "bin"), { recursive: true })
  cpSync(create, join(packaged, "bin/create-vibelang.mjs"))
  cpSync(new URL("../package.json", import.meta.url), join(packaged, "package.json"))
  cpSync(new URL("../template", import.meta.url), join(packaged, "template"), { recursive: true })
  // A matching template version would hide a missing reset in the CLI.
  const templateManifest = join(packaged, "template/package.json")
  const stale = JSON.parse(readFileSync(templateManifest, "utf8"))
  stale.version = "0.0.6"
  stale.devDependencies = { vibelang: "file:../compiler" }
  writeFileSync(templateManifest, JSON.stringify(stale))
  for (const ignored of ["node_modules", "dist", ".prototype"]) {
    mkdirSync(join(packaged, "template", ignored), { recursive: true })
    writeFileSync(join(packaged, "template", ignored, "excluded.txt"), "generated")
  }
  writeFileSync(join(packaged, "template/bun.lock"), "generated lock")
  writeFileSync(join(packaged, "template/packaged-only.txt"), "published template")
  const result = spawnSync(process.execPath, [join(packaged, "bin/create-vibelang.mjs"), "app", "--no-install"], {
    cwd: directory, encoding: "utf8"
  })
  assert.equal(result.status, 0, result.stderr)
  const app = join(directory, "app")
  const manifest = JSON.parse(readFileSync(join(app, "package.json"), "utf8"))
  assert.equal(manifest.version, "0.0.0")
  assert.deepEqual(manifest.devDependencies, { vibelang: version })
  assert.equal(readFileSync(join(app, "packaged-only.txt"), "utf8"), "published template")
  for (const name of ["gitignore"]) {
    assert.ok(existsSync(join(app, `.${name}`)))
    assert.ok(!existsSync(join(app, name)))
  }
  for (const ignored of ["node_modules", "dist", ".prototype", "bun.lock"]) {
    assert.ok(!existsSync(join(app, ignored)), ignored)
  }
})


test("new apps start at version 0.0.0", (t) => {
  const directory = scratch(t)
  const result = run(directory, "app", "--no-install")
  assert.equal(result.status, 0, result.stderr)
  const app = join(directory, "app")
  assert.equal(JSON.parse(readFileSync(join(app, "package.json"), "utf8")).version, "0.0.0")
})

test("new app READMEs omit repository setup instructions", (t) => {
  const directory = scratch(t)
  const result = run(directory, "app", "--no-install")
  assert.equal(result.status, 0, result.stderr)
  assert.doesNotMatch(readFileSync(join(directory, "app/README.md"), "utf8"), /scripts\/setup\.sh|local VibeLang checkout/)
})
test("reserved npm package names use a valid fallback", (t) => {
  for (const name of ["node_modules", "favicon.ico", "NODE_MODULES", "Favicon.ico"]) {
    const directory = scratch(t)
    const result = run(directory, name, "--no-install")
    assert.equal(result.status, 0, result.stderr)
    assert.equal(JSON.parse(readFileSync(join(directory, name, "package.json"), "utf8")).name, "vibelang-app")
  }
})

test("new npm package names stay within 214 characters", (t) => {
  const directory = scratch(t)
  for (const name of ["a".repeat(230), "b".repeat(213) + "-more"]) {
    const result = run(directory, name, "--no-install")
    assert.equal(result.status, 0, result.stderr)
    const actual = JSON.parse(readFileSync(join(directory, name, "package.json"), "utf8")).name
    assert.equal(actual.length, 214)
    assert.equal(actual, name.slice(0, 214))
  }
})

test("refuses a file target without an uncaught filesystem error", (t) => {
  const directory = scratch(t)
  writeFileSync(join(directory, "app"), "keep me")
  const result = run(directory, "app", "--no-install")
  assert.equal(result.status, 1)
  assert.match(result.stderr, /create-vibelang: app is not a directory/)
  assert.doesNotMatch(result.stderr, /ENOTDIR|at .*\.mjs:/)
  assert.equal(readFileSync(join(directory, "app"), "utf8"), "keep me")
})

test("printed cd commands reach targets containing shell metacharacters", (t) => {
  const directory = scratch(t)
  for (const name of ["My App", "it's here", "cash$HOME", "`literal`", "~", "./-leading"]) {
    const result = run(directory, name, "--no-install")
    assert.equal(result.status, 0, result.stderr)
    const command = result.stdout.match(/^  (cd .+)$/m)?.[1]
    assert.ok(command)
    checkDirectory(directory, name, command)
  }
})

test("filesystem failures report the target and recovery without a stack trace", (t) => {
  const directory = scratch(t)
  writeFileSync(join(directory, "parent"), "preserve")
  symlinkSync("absent", join(directory, "dangling"))
  for (const [target, code] of [["parent/app", /ENOTDIR/], ["dangling", /ENOENT|EEXIST/], ["x".repeat(256), windows ? /ENOENT|ENAMETOOLONG/ : /ENAMETOOLONG/]]) {
    const result = run(directory, target, "--no-install")
    assert.equal(result.status, 1)
    assert.match(result.stderr, /create-vibelang: Could not create/)
    assert.ok(result.stderr.includes(target))
    assert.match(result.stderr, code)
    assert.match(result.stderr, /path.*permissions.*new or empty directory/)
    assert.doesNotMatch(result.stderr, /\n\s+at |node:fs|Node\.js v/)
    assert.doesNotMatch(result.stdout, /Created|Next steps/)
  }
  assert.equal(readFileSync(join(directory, "parent"), "utf8"), "preserve")
})

test("supports POSIX -- end-of-options separator including leading-dash target directories", (t) => {
  const directory = scratch(t)
  const result = run(directory, "--no-install", "--", "-dash-app")
  assert.equal(result.status, 0, result.stderr)
  assert.ok(existsSync(join(directory, "-dash-app/src/index.ts")))
  const manifest = JSON.parse(readFileSync(join(directory, "-dash-app/package.json"), "utf8"))
  assert.equal(manifest.name, "dash-app")
  const command = result.stdout.match(/^  (cd .+)$/m)?.[1]
  assert.equal(command, "cd -- -dash-app")
  checkDirectory(directory, "-dash-app", command)
})

test("create-vibelang version stays aligned with the compiler package version", () => {
  const compilerVersion = JSON.parse(readFileSync(new URL("../../compiler/package.json", import.meta.url), "utf8")).version
  assert.equal(version, compilerVersion)
})
