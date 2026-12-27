// Install the local VSIX into an isolated VS Code profile and exercise a workspace compiler.
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath, runTests } from "@vscode/test-electron"
import { defaultVSCodeVersion } from "./vscode-version.mjs"

const here = path.dirname(fileURLToPath(import.meta.url))
const extensionRoot = path.resolve(here, "..")
const repo = path.resolve(extensionRoot, "..", "..")
const vsix = path.join(extensionRoot, "vibelang.vsix")
const vibelang = path.resolve(process.env.VIBELANG ?? path.join(repo, "packages", "compiler", "bin", "vibelang"))
// Keep lifecycle mocks in the package's normal test command too.
const unit = spawnSync("bun", ["test", "--timeout", "60000", "test/unit.test.ts"], { cwd: extensionRoot, stdio: "inherit", timeout: 300000 })
if (unit.error || unit.status !== 0) throw new Error(`unit suite failed: ${unit.error ?? unit.signal ?? unit.status}`)

for (const [what, file] of [
  ["the packaged extension; run bun run package", vsix],
  ["the workspace compiler", vibelang]
]) {
  if (!existsSync(file)) {
    console.error(`test: missing ${what}: ${file}`)
    process.exit(1)
  }
}

// VS Code puts IPC sockets in its user data directory, and macOS limits socket
// paths to about 100 bytes, so keep the scratch directory short there.
const scratch = mkdtempSync(path.join(process.platform === "darwin" ? "/tmp" : os.tmpdir(), "es-vscode-"))
const project = path.join(scratch, "project")
const extensionsDir = path.join(scratch, "extensions")
const userDataDir = path.join(scratch, "user-data")
mkdirSync(path.join(project, "node_modules", ".bin"), {recursive:true})
symlinkSync(vibelang,path.join(project, "node_modules", ".bin", "vibelang"))
writeFileSync(path.join(project,"tsconfig.json"), JSON.stringify({compilerOptions:{module:"NodeNext",strict:true}, include:["*"]}))
writeFileSync(path.join(project,"vibe.config.json"), '{"plugins":["./numbers.mjs"]}')
writeFileSync(path.join(project,"numbers.mjs"), 'export default {name:"numbers",forms:["forty two"],transform({source}){const start=source.indexOf("forty two");return {edits:start<0?[]:[{start,end:start+9,text:"42"}]}}}')
writeFileSync(path.join(project,"main.vibe"), 'export const n: number = forty two;\nexport const bad: number = "wrong";\n')
writeFileSync(path.join(project,"plain.ts"), 'export const text: string = 7;\n')

try {
  const vscodeExecutablePath =
    process.env.VSCODE_EXECUTABLE ??
    (await downloadAndUnzipVSCode({
      version: process.env.VSCODE_VERSION ?? defaultVSCodeVersion,
      cachePath: path.resolve(process.env.VSCODE_TEST_CACHE ?? path.join(extensionRoot, ".vscode-test"))
    }))
  const cli = resolveCliPathFromVSCodeExecutablePath(vscodeExecutablePath)
  const install = spawnSync(cli, [`--extensions-dir=${extensionsDir}`, `--user-data-dir=${userDataDir}`, "--install-extension", vsix], {
    stdio: "inherit"
  })
  if (install.status !== 0) throw new Error(`installing ${vsix} exited with ${install.status}`)
  const pass = (name, ...args) =>
    runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath: path.join(here, "harness"),
      extensionTestsPath: path.join(here, "harness", "index.js"),
      launchArgs: [project, `--extensions-dir=${extensionsDir}`, `--user-data-dir=${userDataDir}`, "--disable-telemetry", ...args],
      extensionTestsEnv: { VIBELANG_TEST_WORKSPACE: project, VIBELANG_TEST_EXTENSIONS: extensionsDir, VIBELANG_TEST_PASS: name,
        VIBELANG_TEST_COMPILER: vibelang, FC_ARTIFACT_DIR: path.resolve(process.env.FC_ARTIFACT_DIR ?? path.join(extensionRoot, ".cache/property-failures")) }
    })
  // First with VS Code's TypeScript features on, as a new install has them.
  await pass("default")
  // Then with the built-in TypeScript extension disabled, so VibeLang
  // serves .ts files too.
  await pass("typescript-off", "--disable-extension=vscode.typescript-language-features")
  // @vscode/test-electron always adds --disable-workspace-trust. Launch this
  // pass directly so VS Code's real trust service gates the installed extension.
  const untrusted = path.join(scratch, "untrusted"), trustProfile = path.join(scratch, "trust-profile")
  mkdirSync(path.join(untrusted, "node_modules/.bin"), { recursive: true })
  writeFileSync(path.join(untrusted, "main.vibe"), "export const value = 1\n")
  const marker = path.join(untrusted, "node_modules/.bin/invoked")
  writeFileSync(path.join(untrusted, "node_modules/.bin/vibelang"), '#!/bin/sh\n: > "$(dirname "$0")/invoked"\nexit 99\n', { mode: 0o755 })
  mkdirSync(path.join(trustProfile, "User"), { recursive: true })
  writeFileSync(path.join(trustProfile, "User/settings.json"), JSON.stringify({
    "security.workspace.trust.enabled": true, "security.workspace.trust.startupPrompt": "never"
  }))
  await new Promise((resolve, reject) => {
    const child = spawn(vscodeExecutablePath, [untrusted, `--extensions-dir=${extensionsDir}`, `--user-data-dir=${trustProfile}`,
      `--extensionDevelopmentPath=${path.join(here, "harness")}`, `--extensionTestsPath=${path.join(here, "harness/index.js")}`,
      "--no-sandbox", "--disable-gpu-sandbox", "--skip-welcome", "--skip-release-notes", "--disable-telemetry"],
    { stdio: "inherit", env: { ...process.env, VIBELANG_TEST_PASS: "untrusted", VIBELANG_TEST_WORKSPACE: untrusted,
      VIBELANG_TEST_SERVER_MARKER: marker } })
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("untrusted editor pass timed out")) }, 120000)
    child.on("error", error => { clearTimeout(timer); reject(error) })
    child.on("exit", (code, signal) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`untrusted editor: ${code ?? signal}`)) })
  })
  console.log("test: the packaged extension passed")
} catch (error) {
  console.error(`test: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  rmSync(scratch, { recursive: true, force: true })
}
