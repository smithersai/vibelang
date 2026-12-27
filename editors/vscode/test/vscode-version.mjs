// The editor tests default to the oldest VS Code the extension supports.
import { readFileSync } from "node:fs"

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"))
const minimum = /^\^(\d+\.\d+\.\d+)$/.exec(manifest.engines.vscode)
if (minimum === null) {
  throw new Error(`Cannot read a minimum VS Code version from engines.vscode: ${manifest.engines.vscode}`)
}
export const defaultVSCodeVersion = minimum[1]
