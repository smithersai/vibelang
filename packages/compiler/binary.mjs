import { checkedOverride, executablePath } from "./compiler-override.mjs"
import { existsSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

// Supported native compiler platforms; Windows uses @smthrs/cli-<platform>.
const platforms = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"]

function resolveTsgo(from, packageDir) {
  const platform = process.platform
  const arch = process.arch
  const ext = platform === "win32" ? ".exe" : ""
  const tsgoDirs = []
  const addDir = (dir) => { if (dir && !tsgoDirs.includes(dir)) tsgoDirs.push(dir) }
  for (const anchor of [from, join(process.cwd(), "package.json")]) {
    try { addDir(dirname(createRequire(anchor).resolve("vibelang-tsgo/package.json"))) } catch { /* not installed here */ }
  }
  const sibling = join(packageDir, "../tsgo")
  if (existsSync(join(sibling, "package.json"))) addDir(sibling)
  for (const dir of tsgoDirs) {
    const local = join(dir, "native", `tsgo-${platform}-${arch}${ext}`)
    if (existsSync(local)) return local
    const pkg = `vibelang-tsgo-${platform}-${arch}`
    try {
      const manifest = createRequire(join(dir, "package.json")).resolve(`${pkg}/package.json`)
      const candidate = join(dirname(manifest), platform === "win32" ? "tsgo.exe" : "tsgo")
      if (existsSync(candidate)) return candidate
    } catch { /* prebuilt platform package not installed */ }
  }
  return undefined
}

// resolveNativeBinary locates the native compiler executable without exiting:
// VIBELANG_BINARY, else VIBELANG_TSGO, else patched tsgo via vibelang-tsgo,
// else native/<exe> beside the package, else the installed platform package,
// or undefined if none exists.
export function resolveNativeBinary({
  from = import.meta.url,
  packageDir = fileURLToPath(new URL(".", import.meta.url)),
  launcher = fileURLToPath(new URL("./bin/vibelang", import.meta.url))
} = {}) {
  if (process.env.VIBELANG_BINARY) {
    return executablePath(checkedOverride(process.env.VIBELANG_BINARY, launcher))
  }
  if (process.env.VIBELANG_TSGO) {
    return executablePath(checkedOverride(process.env.VIBELANG_TSGO, launcher))
  }
  const tsgo = resolveTsgo(from, packageDir)
  if (tsgo !== undefined) return tsgo
  const executable = process.platform === "win32" ? "vibelang.exe" : "vibelang"
  const local = join(packageDir, "native", executable)
  if (existsSync(local)) return local
  const target = `${process.platform}-${process.arch}`
  const name = process.platform === "win32" ? `@smthrs/cli-${target}` : `vibelang-${target}`
  try {
    const manifest = createRequire(from).resolve(`${name}/package.json`)
    return join(dirname(manifest), "bin", executable)
  } catch {
    return undefined
  }
}

// findBinary returns the native compiler: VIBELANG_BINARY, else VIBELANG_TSGO,
// else patched tsgo via vibelang-tsgo, else the installed platform package.
export function findBinary() {
  const found = resolveNativeBinary()
  if (found !== undefined) return found
  const target = `${process.platform}-${process.arch}`
  const name = `vibelang-tsgo-${target}`
  const lines = [
    `vibelang: no patched tsgo binary is installed for ${target}.`,
    `vibelang supports ${platforms.join(", ")}.`
  ]
  if (platforms.includes(target)) {
    lines.push(`Reinstall without omitting optional dependencies so ${name} installs.`)
  }
  lines.push("In a VibeLang checkout, run sh scripts/build-vibelang.sh (or sh scripts/tsgo/build.sh), or set VIBELANG_TSGO / VIBELANG_BINARY.")
  throw Object.assign(new Error(lines.join("\n")), { code: "ERR_VIBELANG_BINARY" })
}
