// `vibelang agents`: wires a repository's coding agents to VibeLang, each
// through its own extension points, and runs the post-edit check they call.
//
//   vibelang agents init [dir]    write the skill, instructions, LSP and hooks
//   vibelang agents check <file>  print the diagnostics of each file's project
//   vibelang agents hook          the same check as a PostToolUse hook
//
// docs/maintainers/coding-agents.md cites each agent's documentation.
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, win32 } from "node:path"
import { fileURLToPath } from "node:url"
import { isVibeLangFile } from "./vibe-directive.mjs"

const packageDirectory = dirname(fileURLToPath(import.meta.url))
const skillSource = join(packageDirectory, "skills/vibelang/SKILL.md")
const hookTag = "vibelang agents hook"
const sectionStart = "<!-- vibelang agents: start. `npx vibelang agents init` writes this section; rerun it to update. -->"
const sectionEnd = "<!-- vibelang agents: end -->"
const header = "Written by `npx vibelang agents init`; rerun it to update."
// The generated opencode plugin runs without this package, so it carries the
// rules of vibe-directive.mjs for a TypeScript source with the `// @vibe`
// directive; test/agents-vibex.test.mjs holds the two copies together.
const directiveRules = {
  directive: String.raw`^\uFEFF?(?:#![^\n]*\n)?\/\/ @vibe[ \t]*(?:[\r\n]|$)`,
  typeScriptSource: String.raw`\.(?:tsx?|[cm]ts)$`,
  typeScriptDeclaration: String.raw`\.d\.(?:[cm]ts|(?:[^./\\]+\.)?ts)$`
}

export async function main(args, findBinary) {
  const [command, ...rest] = args
  if (command === "init") {
    let root
    try { root = realpathSync(resolve(rest[0] ?? ".")) }
    catch (error) {
      console.error(`vibelang agents init: cannot open the target: ${error.message}. Pass an existing project directory containing package.json.`)
      return 1
    }
    return init(root)
  }
  try {
    if (command === "check") return check(rest, findBinary)
    if (command === "hook") return hook(findBinary)
  } catch (error) {
    if (error.code !== "ERR_VIBELANG_BINARY") throw error
    console.error(error.message)
    return 1
  }
  console.error(command === undefined || command === "--help" ? usage : `vibelang agents: unknown command ${command}.\n${usage}`)
  return command === "--help" ? 0 : 2
}

const usage = `Usage:
  vibelang agents init [dir]    Set up Claude Code, Codex, opencode, Cursor and VS Code for .vibe and .vibex files
  vibelang agents check <file>  Print the diagnostics of each file's project
  vibelang agents hook          Run check for the files a PostToolUse hook event names (stdin JSON)`

// ---- init

// init writes every agent's configuration under root and prints what it
// wrote. Each file it merges keeps the keys it doesn't own.
export function init(root) {
  if (!existsSync(join(root, "package.json"))) {
    console.error(`vibelang agents init: ${root} has no package.json; run it at the repository root.`)
    return 1
  }
  const command = invocationArguments(root)
  const run = shellCommand(command)
  if (run === "npx --no -- vibelang" && !existsSync(join(root, "node_modules/.bin/vibelang"))) {
    console.log("vibelang agents init: vibelang is not installed here yet; the commands below run once it is.")
  }
  const written = []
  const write = (path, text) => {
    const file = join(root, path)
    if (existsSync(file) && readFileSync(file, "utf8") === text) return
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
    written.push(path)
  }
  const skipped = []

  // Skills: Codex, opencode, Cursor and VS Code read .agents/skills; Claude Code reads .claude/skills.
  const skill = readFileSync(skillSource, "utf8")
  write(".agents/skills/vibelang/SKILL.md", skill)
  write(".claude/skills/vibelang/SKILL.md", skill)

  // Instructions: every agent reads AGENTS.md; Claude Code reads CLAUDE.md instead when one exists.
  write("AGENTS.md", withSection(read(join(root, "AGENTS.md")), section(command)))
  for (const path of ["CLAUDE.md", ".claude/CLAUDE.md"]) {
    if (existsSync(join(root, path))) write(path, withSection(read(join(root, path)), section(command)))
  }

  // Claude Code (and Cursor and VS Code, which load its hooks): a PostToolUse hook after each edit.
  const hookCommand = `${run} agents hook`
  write(".claude/settings.json", json(withHook(readJson(root, ".claude/settings.json"), "Edit|Write|MultiEdit", hookCommand)))
  // Claude Code's language servers come from plugins; a plugin under .claude/skills is the repository's.
  write(".claude/skills/vibelang-lsp/.claude-plugin/plugin.json", json(claudePlugin(command)))

  // Codex: the same hook after apply_patch, from the project's .codex layer.
  write(".codex/hooks.json", json(withHook(readJson(root, ".codex/hooks.json"), "apply_patch", hookCommand)))

  // opencode: the language server, whose diagnostics its edit tools report, and a plugin that runs check.
  if (existsSync(join(root, "opencode.jsonc")) && !existsSync(join(root, "opencode.json"))) {
    skipped.push(`opencode.jsonc: add "lsp": ${JSON.stringify(opencodeLsp(command))} by hand`)
  } else {
    const config = readJson(root, "opencode.json")
    if (config.lsp !== false) {
      config.$schema ??= "https://opencode.ai/config.json"
      config.lsp = { ...(typeof config.lsp === "object" ? config.lsp : {}), ...opencodeLsp(command) }
      write("opencode.json", json(config))
    } else skipped.push(`opencode.json turns LSP off ("lsp": false); left it`)
  }
  write(".opencode/plugins/vibelang.js", opencodePlugin(command))

  for (const path of written) console.log(`vibelang agents init: wrote ${path}`)
  for (const note of skipped) console.log(`vibelang agents init: skipped ${note}`)
  if (written.length === 0) console.log("vibelang agents init: every agent is already set up.")
  console.log("Claude Code loads the language server plugin, and Codex runs the hook, once you trust this folder (in Codex, review the hook in /hooks).")
  console.log("VS Code and Cursor: install the VibeLang extension, code --install-extension node_modules/vibelang/editor/vibelang.vsix.")
  return 0
}

// invocation is the command that runs vibelang from root: npx finds it in
// root's node_modules, or through --prefix in the nearest package above the
// current directory that has it, as in a workspace that doesn't hoist it.
// `--` keeps npx from reading vibelang's flags as its own.
export function invocation(root, cwd = process.cwd()) {
  return shellCommand(invocationArguments(root, cwd))
}

function invocationArguments(root, cwd = process.cwd()) {
  const has = (directory) => existsSync(join(directory, "node_modules/.bin/vibelang"))
  const strictlyInside = (directory) => {
    const path = relative(root, directory)
    return path !== "" && !path.startsWith("..") && !isAbsolute(path)
  }
  if (!has(root)) {
    for (let directory = resolve(cwd); strictlyInside(directory); directory = dirname(directory)) {
      if (has(directory)) {
        const path = relative(root, directory)
        return ["npx", "--no", "--prefix", path.startsWith("-") ? "./" + path : path, "--", "vibelang"]
      }
    }
  }
  return ["npx", "--no", "--", "vibelang"]
}

// Hook commands run in a shell; LSP and execFile commands keep their argv.
function shellCommand(args) {
  return args.map((arg) => /^[A-Za-z0-9_./:@%+=,-]+$/.test(arg) ? arg : "'" + arg.replaceAll("'", "'\\''") + "'").join(" ")
}

// prose is invocation as a person types it.
function prose(command) {
  return shellCommand([command[0], ...command.slice(2, -2), command.at(-1)])
}

function section(command) {
  const run = prose(command)
  return `${sectionStart}
## VibeLang

\`.vibe\` and \`.vibex\` files are Vibe (VibeLang): vibe your own language on TypeScript, compiled to JavaScript that runs on Effect. Load the \`vibelang\` skill (\`.agents/skills/vibelang/SKILL.md\`) before you write or review one.

- After you edit \`.vibe\` or \`.vibex\` files, run \`${run} agents check <file>...\`. It prints each diagnostic left; fix every error before you finish. Claude Code, Codex and opencode run it for you after each edit and show you the result.
- \`${run} --noEmit\` checks the whole project. Each \`EKxxxx\` diagnostic says how to fix it.
- \`${run} lint\` runs the built-in Effect type-aware rules using the repository’s compiler configuration; pass \`--project <config>\` for a non-default config. It uses the same Effect language-service plugin configuration as the compiler and emits no files. Run it before finishing a change.
${sectionEnd}`
}

// withSection replaces the section between the markers, or appends it.
export function withSection(text, block) {
  const start = text.indexOf(sectionStart.slice(0, 27))
  const end = text.indexOf(sectionEnd)
  if (start >= 0 && end > start) return text.slice(0, start) + block + text.slice(end + sectionEnd.length)
  if (text.trim() === "") return `${block}\n`
  return `${text.replace(/\n*$/, "")}\n\n${block}\n`
}

// withHook puts one PostToolUse matcher group running command in a Claude
// Code or Codex hooks document, replacing the group an earlier init wrote.
export function withHook(config, matcher, command) {
  const hooks = { ...config.hooks }
  const groups = (hooks.PostToolUse ?? []).filter((group) => !group.hooks?.some((h) => String(h.command).includes(hookTag)))
  hooks.PostToolUse = [...groups, { matcher, hooks: [{ type: "command", command, timeout: 300, statusMessage: "Checking VibeLang files" }] }]
  return { ...config, hooks }
}

function claudePlugin(argv) {
  const [command, ...args] = argv
  return {
    name: "vibelang-lsp",
    description: `VibeLang language server for .vibe and .vibex files: diagnostics and hover. ${header}`,
    lspServers: {
      vibelang: { command, args: [...args, "--lsp", "--stdio"], extensionToLanguage: { ".vibe": "vibe", ".vibex": "vibex" } }
    }
  }
}

function opencodeLsp(command) {
  return { vibelang: { command: [...command, "--lsp", "--stdio"], extensions: [".vibe", ".vibex"] } }
}

function opencodePlugin(command) {
  return `// ${header}
// After opencode edits a .vibe or .vibex file, or a TypeScript file whose
// first line is // @vibe, checks its project and appends the diagnostics left
// to the tool's result, which the agent reads.
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const command = ${JSON.stringify([...command, "agents", "check"])}
const directive = new RegExp(${JSON.stringify(directiveRules.directive)})
const typeScriptSource = new RegExp(${JSON.stringify(directiveRules.typeScriptSource)})
const typeScriptDeclaration = new RegExp(${JSON.stringify(directiveRules.typeScriptDeclaration)})
const vibeLang = (directory, file) => {
  if (/\\.vibex?$/.test(file)) return true
  if (!typeScriptSource.test(file) || typeScriptDeclaration.test(file)) return false
  try { return directive.test(readFileSync(resolve(directory, file), "utf8")) } catch { return false }
}
const patchFiles = (patch) =>
  [...patch.matchAll(/^\\*\\*\\* (?:Add File|Update File|Move to): (.+)$/gm)].map((match) => match[1].trim())

export const VibeLang = async ({ directory }) => ({
  "tool.execute.after": async (input, output) => {
    if (!["edit", "write", "multiedit", "apply_patch", "patch"].includes(input.tool)) return
    const args = input.args ?? {}
    const files = [args.filePath, ...(typeof args.patchText === "string" ? patchFiles(args.patchText) : [])]
      .filter((file) => typeof file === "string" && vibeLang(directory, file))
    if (files.length === 0) return
    const report = await new Promise((done) =>
      execFile(command[0], [...command.slice(1), ...files], { cwd: directory, maxBuffer: 1 << 24 }, (_, stdout, stderr) =>
        done(\`\${stdout ?? ""}\${stderr ?? ""}\`.trim())))
    if (report) output.output = \`\${output.output}\\n\\n\${report}\`
  },
})
`
}

// ---- check

// check compiles each file's project and prints the result; it exits
// 1 when a project has errors or its compiler check did not complete.
function check(files, findBinary) {
  if (files.length === 0) {
    console.error("vibelang agents check: name the .vibe or .vibex files to check.")
    return 2
  }
  const available = []
  let unavailable = false
  for (const file of files.map((file) => resolve(file))) {
    try {
      if (!statSync(file).isFile()) throw new Error("not a regular file")
      available.push(file)
    } catch (error) {
      console.error(`vibelang agents check: cannot check ${file}: ${error.message}`)
      unavailable = true
    }
  }
  if (available.length === 0) return 1
  const result = checkFiles(available, findBinary(), process.cwd())
  const text = report(result, process.cwd(), !unavailable)
  if (text) console.log(text)
  return unavailable || failed(result) ? 1 : 0
}

// hook reads a PostToolUse event from Claude Code, Codex, Cursor or VS Code
// on stdin. An error left in an edited file goes to stderr with exit status
// 2, as does a failed project check; anything else to say goes back
// as additionalContext.
function hook(findBinary) {
  let event
  try {
    event = JSON.parse(readFileSync(0, "utf8"))
  } catch {
    return 0
  }
  const cwd = typeof event.cwd === "string" ? event.cwd : process.cwd()
  const files = editedFiles(event, cwd).filter((file) => existsSync(file) && isVibeLangFile(file))
  if (files.length === 0) return 0
  const result = checkFiles(files, findBinary(), cwd)
  if (failed(result)) {
    process.stderr.write(`${report(result, cwd, false)}\n`)
    return 2
  }
  const text = report(result, cwd, false)
  if (text) {
    const hookEventName = typeof event.hook_event_name === "string" ? event.hook_event_name : "PostToolUse"
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: text } })}\n`)
  }
  return 0
}

// editedFiles returns the absolute paths a tool event names: Claude Code's
// tool_input.file_path, Cursor's file_path, a path argument, or the files of
// an apply_patch patch (Codex's tool_input.command).
export function editedFiles(event, cwd) {
  const input = event.tool_input ?? event.toolArgs ?? {}
  const paths = [event.file_path, input.file_path, input.filePath, input.path]
  for (const value of [input.command, input.patch, input.input, typeof input === "string" ? input : undefined]) {
    const text = Array.isArray(value) ? value.join("\n") : value
    if (typeof text !== "string") continue
    for (const match of text.matchAll(/^\*\*\* (?:Add File|Update File|Move to): (.+)$/gm)) paths.push(match[1].trim())
  }
  return [...new Set(paths.filter((path) => typeof path === "string" && path !== "").map((path) => resolve(cwd, path)))]
}

// checkFiles runs `vibelang -p <project> --noEmit` once for each
// project the files belong to and sorts what it prints.
export function checkFiles(files, binary, cwd) {
  const result = { errors: [], warnings: [], projectDiagnostics: [], otherErrors: 0, missing: [], failures: [] }
  const projects = new Map()
  for (const file of files.map((file) => realpathSync(file))) {
    const project = projectOf(file, binary)
    if (!project) {
      result.missing.push(file)
      continue
    }
    projects.set(project, [...(projects.get(project) ?? []), file])
  }
  for (const [project, members] of projects) {
    const directory = realpathSync(dirname(project))
    const run = spawnSync(binary, ["-p", project, "--noEmit", "--pretty", "false"], {
      cwd: directory, encoding: "utf8", maxBuffer: 1 << 26
    })
    const output = `${run.stdout ?? ""}${run.stderr ?? ""}`
    let locatedErrors = 0
    for (const diagnostic of parseDiagnostics(output, directory)) {
      if (!diagnostic.file) {
        result.projectDiagnostics.push(diagnostic)
      } else if (!members.includes(diagnostic.file)) {
        if (diagnostic.severity === "error") {
          result.otherErrors++
          locatedErrors++
        }
      } else if (diagnostic.severity === "error") {
        result.errors.push(diagnostic)
        locatedErrors++
      } else result.warnings.push(diagnostic)
    }
    const completedWithErrors = !run.error && !run.signal && (run.status === 1 || run.status === 2) && (run.stderr ?? "").trim() === "" && locatedErrors > 0
    if ((run.error || run.signal || run.status !== 0) && !completedWithErrors) {
      result.failures.push({ project, status: run.status, signal: run.signal, error: run.error?.message, stderr: run.stderr ?? "" })
    }
  }
  return result
}

// parseDiagnostics reads located and project-wide diagnostic lines, plus
// the indented lines that continue them.
export function parseDiagnostics(output, directory) {
  const diagnostics = []
  const resolveFile = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(directory) ? win32.resolve : resolve
  for (const line of output.split(/\r?\n/)) {
    const match = /^(?:(.+?)\((\d+),(\d+)\): )?(error|warning|suggestion|message) ([A-Z]+\d+): (.*)$/.exec(line)
    if (match) {
      const location = match[1] === undefined ? {} : { file: resolveFile(directory, match[1]), line: Number(match[2]), column: Number(match[3]) }
      diagnostics.push({ ...location, severity: match[4], code: match[5], message: match[6] })
    } else if (line.startsWith("  ") && diagnostics.length > 0) {
      diagnostics.at(-1).message += `\n${line}`
    }
  }
  return diagnostics
}

// projectOf finds the nearest compiler project, in VibeLang configuration
// priority order. Alternate tsconfig projects follow the primary names;
// their file lists select the project that contains the edited file.
function projectOf(file, binary) {
  const primary = ["vibe.config.json", "tsconfig.json", "jsconfig.json"]
  const order = (name) => {
    const index = primary.indexOf(name)
    return index < 0 ? primary.length : index
  }
  for (let directory = dirname(file); ; directory = dirname(directory)) {
    const configs = readdirSync(directory).filter((name) => primary.includes(name) || /^tsconfig(\..+)?\.json$/.test(name))
      .sort((a, b) => order(a) - order(b) || a.localeCompare(b))
    if (configs.length === 1) return join(directory, configs[0])
    for (const config of configs) {
      const listed = spawnSync(binary, ["-p", join(directory, config), "--listFilesOnly"], { encoding: "utf8", maxBuffer: 1 << 26 })
      if ((listed.stdout ?? "").split("\n").some((line) => line.trim() === file)) return join(directory, config)
    }
    if (configs.length > 0) return join(directory, configs[0])
    if (dirname(directory) === directory || existsSync(join(directory, ".git")) || existsSync(join(directory, ".jj"))) return undefined
  }
}

function failed(result) {
  return result.errors.length > 0 || result.otherErrors > 0 || result.failures.length > 0 || result.missing.length > 0
}

function report(result, cwd, clean) {
  const name = (file) => relative(cwd, file) || file
  const lines = result.projectDiagnostics.map((d) => `${d.severity} ${d.code}: ${d.message}`)
  for (const d of [...result.errors, ...result.warnings]) {
    lines.push(`${name(d.file)}(${d.line},${d.column}): ${d.severity} ${d.code}: ${d.message}`)
  }
  for (const failure of result.failures) {
    const reason = [
      failure.error && `cannot run compiler: ${failure.error}`,
      failure.signal && `compiler terminated by ${failure.signal}`,
      failure.status !== null && `compiler exited with status ${failure.status}`
    ].filter(Boolean).join("; ")
    lines.push(`vibelang: check incomplete for ${name(failure.project)}: ${reason}.\n${failure.stderr}`)
  }
  for (const file of result.missing) lines.push(`vibelang: no compiler configuration above ${name(file)}; it was not checked.`)
  if (result.errors.length > 0) {
    lines.push(`vibelang: ${result.errors.length} error${result.errors.length === 1 ? "" : "s"} left in the files you edited. Fix ${result.errors.length === 1 ? "it" : "them"} before you finish.`)
  }
  if (result.otherErrors > 0) {
    lines.push(`vibelang: ${result.otherErrors} error${result.otherErrors === 1 ? "" : "s"} in other files of the project; \`npx vibelang --noEmit\` lists them.`)
  }
  if (lines.length === 0 && clean) lines.push("vibelang: no errors.")
  return lines.join("\n")
}

// ---- files

function read(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : ""
}

function readJson(root, path) {
  const text = read(join(root, path))
  if (text.trim() === "") return {}
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`vibelang agents init: ${path} is not JSON (${error.message}); fix it, then rerun.`)
  }
}

function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`
}
