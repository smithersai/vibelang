// vibelang-lang-agent/mcp (10.8, feature 7): Effect's McpServer; one JSON text per tool; untrusted source, so noFiles.
import { spawn } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { basename, dirname, join, relative, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { Cause, Effect, Exit, Layer, Logger, Schema as S } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { formatDiagnostic, parse } from "vibelang-lang"
import CODES from "vibelang-lang/codes.json" with { type: "json" }
import { check, checkVirtual, driverPath, driverSource, kitContext, loweredPath, main, runCommand, sourceFiles } from "vibelang-lang-cli"
import { countTokens } from "vibelang-lang-cli/tokens"
import { declaredOntology } from "vibelang-lang-ontology"
import { generateSkill } from "vibelang-lang-skill"
import { contextSlice } from "../context/index.mjs"
import T from "./text.json" with { type: "json" }

export const TOOL_NAMES = Object.keys(T.params)
const say = (text, v) => text.replace(/%(\w+)/g, (_, k) => v[k])
const fail = (text, v = {}) => { throw new Error(say(text, v)) }
const slash = (p) => p.split(sep).join("/")
const safeName = (L, file) => basename(String(file ?? "input")).replace(/[^\w.-]/g, "_").replace(/$/, (_, i, s) => (s.endsWith(L.extension) ? "" : L.extension))
const checkOne = (loaded, name, source, { extensions }) => checkVirtual(loaded, { [name]: source }, { noFiles: true, extensions })

export const rankAttempts = (rows) => [...rows].sort((a, b) => b.ok - a.ok || a.errors - b.errors || a.ruleViolations - b.ruleViolations || a.tokens - b.tokens || a.index - b.index).map((r) => r.index)

const IMPL = {
  async check(loaded, { source, file }, x) {
    const { ok, diagnostics, declarations, undecided } = await checkOne(loaded, safeName(loaded.language, file), source, x)
    return { ok, diagnostics, declarations: declarations.map(({ lowered, ...d }) => d), undecided }
  },
  async attempts(loaded, { candidates }, x) {
    const codes = new Set(loaded.language.rules.map((r) => r.code)), rows = []
    for (const [index, source] of candidates.entries()) {
      const r = await checkOne(loaded, `attempt-${index}${loaded.language.extension}`, source, x), byCode = {}, n = (f) => r.diagnostics.filter(f).length
      for (const d of r.diagnostics) byCode[d.code] = (byCode[d.code] ?? 0) + 1
      rows.push({ index, ok: r.ok, errors: n((d) => d.category === "error"), warnings: n((d) => d.category === "warning"), ruleViolations: n((d) => codes.has(d.code)), undecided: r.undecided, byCode, tokens: countTokens(source), lowered: Object.values(r.lowered)[0]?.code ?? "" })
    }
    return { ranking: rankAttempts(rows), candidates: rows }
  },
  async explain(loaded, { code }) {
    const out = [], err = [], key = code.toUpperCase(), entry = CODES[key], rule = loaded.language.rules.find((r) => r.code === key)
    if (await main(["explain", key], { cwd: loaded.root, stdout: (t) => out.push(t), stderr: (t) => err.push(t) }, { definition: loaded.definitionPath, extensions: [] })) fail(err.join("").trim())
    return { code: key, kind: entry ? "kit" : rule ? "rule" : "compiler", entry, rule, text: out.join("") }
  },
  // With the object types and actions declared in source (9.7).
  definition(loaded, { name }) {
    const L = loaded.language, programs = sourceFiles(loaded).map((f) => parse(L, readFileSync(f, "utf8"), { file: slash(relative(loaded.root, f)), hooks: loaded.hooks }))
    const { objects, actions } = declaredOntology(L, programs), g = {
      form: L.forms.map((f) => [f.id, { ...f.definition, keywords: f.keywords, type: f.type, emit: f.emit, extern: f.extern }]),
      enum: Object.entries(L.enums), object: objects.map((o) => [o.type, o]), action: actions.map((a) => [a.name, a]),
      rule: [...L.rules, ...actions.flatMap((a) => (a.declared && a.rules) || [])].map((r) => [r.id, r]),
    }
    const ids = (k) => g[k].map(([id]) => id)
    if (name === undefined) return { name: L.name, extension: L.extension, ...Object.fromEntries(Object.keys(g).map((k) => [`${k}s`, ids(k)])) }
    for (const kind in g) for (const [id, v] of g[kind]) if (id === name || v.code === name) return { kind, name: id, definition: v }
    fail(T.noItem, { item: name })
  },
  context: (loaded, { focus, budget }) => contextSlice(loaded, { focus, ...(budget === undefined ? {} : { budget }) }),
  async grammar(loaded, { profile, scopeSource }) {
    const { larkGrammar } = await import("vibelang-lang-grammar").catch(() => fail(T.needsGrammar)), scope = {}
    for (const d of parse(loaded.language, scopeSource ?? "").declarations) (scope[d.type] ??= []).push(d.name)
    const g = larkGrammar(loaded.language, { ...(profile && { profile }), ...(scopeSource !== undefined && { scope }) })
    return { lark: g.text, manifest: g.manifest }
  },
  // The language's own bin, as build and `skill` render it, so the text equals generated/skills/<name>/SKILL.md.
  skill: (loaded, _, { context: c }) => generateSkill(loaded, { commands: c.commands, bin: loaded.language.definition.cli?.bin ?? c.bin }).then(({ examples, ...skill }) => skill),
  run,
}

function recording({ root, language: { extension: ext } }, source, fixture) {
  const at = (name) => ({ fixture: join(root, "test/replay", `${name}.replay.json`), flags: join(root, "test/replay", `${name}.flags.json`) }), dir = join(root, "examples")
  if (fixture !== undefined) {
    const p = at(basename(fixture).replace(/\.replay\.json$/, ""))
    return existsSync(p.fixture) ? p : fail(T.noRecording, { file: basename(p.fixture) })
  }
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(ext) && readFileSync(join(dir, n), "utf8") === source).sort() : []
  return names.map((n) => at(n.slice(0, -ext.length))).find((p) => existsSync(p.fixture))
}

let runs = 0
async function run(loaded, { source, flags = {}, fixture }, { extensions, live }) {
  const L = loaded.language, spec = L.definition.run ?? fail(T.noRun, { name: L.name })
  const known = [...Object.keys(spec.options ?? {}), ...Object.values(spec.provideOptions ?? {}).map((o) => o.flag)], bad = Object.keys(flags).filter((k) => !known.includes(k))
  if (bad.length) fail(T.badFlags, { flags: bad.join(", "), name: L.name, known: known.join(", ") })
  // One level below the root, as examples/ is, so relative imports resolve alike.
  const base = join(loaded.root, ".vibelang", `mcp-${process.pid}-${++runs}`), file = base + L.extension, driver = driverPath(loaded, file)
  const config = `${base}.tsconfig.json`, empty = `${base}.replay.json`
  let provide, used
  try {
    mkdirSync(dirname(file), { recursive: true })
    if (!live) {
      const replay = await import("vibelang-lang-dev/ext/replay").catch(() => 0), test = async () => (await import(pathToFileURL(createRequire(join(loaded.root, "package.json")).resolve("vibelang-runtime/experimental")).href)).Test
      if (!replay || typeof (await test().catch(() => 0))?.replayService !== "function") fail(T.needsReplay)
      const found = recording(loaded, source, fixture)
      used = found?.fixture ?? empty
      if (found && existsSync(found.flags)) flags = { ...JSON.parse(readFileSync(found.flags, "utf8")), ...flags }
      if (!found) writeFileSync(used, T.emptyRecording)
      provide = replay.replayProvide(loaded, { fixture: used, record: false, file, flags })
    }
    writeFileSync(file, source)
    const r = await check(loaded, { files: [file], noFiles: true, extensions, names: { [file]: safeName(L) } })
    if (!r.ok) return { code: 1, stdout: "", stderr: `${r.diagnostics.map((d) => formatDiagnostic(d)).join("\n")}\n`, diagnostics: r.diagnostics }
    mkdirSync(dirname(driver), { recursive: true })
    writeFileSync(driver, driverSource(loaded, { file, flags, ...(provide && { provide }) }))
    const own = existsSync(join(loaded.root, "tsconfig.json"))
    writeFileSync(config, JSON.stringify({
      ...(own && { extends: "../tsconfig.json" }), include: [], files: [driver, ...Object.keys(r.lowered).map(loweredPath)].map((f) => slash(relative(dirname(base), f))),
      compilerOptions: { ...(!own && T.noCompilerOptions), noEmit: true, allowArbitraryExtensions: true, allowImportingTsExtensions: true, rootDir: ".." },
    }))
    const [node, ...args] = runCommand(loaded, driver), out = { stdout: "", stderr: "" }
    const child = spawn(node, args, { cwd: loaded.root, env: { ...process.env, VIBELANG_PROJECT: config }, stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 })
    for (const k in out) child[k].on("data", (d) => (out[k] += d))
    const code = await new Promise((done) => child.on("close", (c) => done(c ?? 1)))
    return { code, ...out, effects: live ? "live" : "replayed", ...(!live && { fixture: used === empty ? null : slash(relative(loaded.root, used)) }) }
  } finally {
    for (const dir of [dirname(base), dirname(driver)].filter(existsSync)) for (const f of readdirSync(dir)) if (f.startsWith(`${basename(base)}.`)) rmSync(join(dir, f), { force: true })
  }
}

const TYPES = { string: S.String, int: S.Int, strings: S.Array(S.String), flags: S.Record(S.String, S.Union([S.String, S.Finite, S.Boolean])) }
function tool(name, L) {
  const fields = Object.entries(T.params[name]).map(([k, v]) => [k, v.endsWith("?") ? S.optionalKey(TYPES[v.slice(0, -1)]) : TYPES[v]])
  const t = Tool.make(name, { description: say(T.tools[name], { name: L.name }), ...(fields.length && { parameters: S.Struct(Object.fromEntries(fields)) }), success: S.String, failure: S.Struct({ error: S.String }) })
  return name === "run" ? t : t.annotate(Tool.Readonly, true).annotate(Tool.Destructive, false).annotate(Tool.OpenWorld, false)
}

// One call at a time: checks share <root>/.vibelang/.
let queue = Promise.resolve()
const serial = (f) => (queue = queue.then(f, f))

export async function serveMcp(loaded, options = {}) {
  const L = loaded.language, context = options.context ?? (await kitContext(loaded)), x = { context, extensions: context.extensions, live: !!options.live }
  const names = TOOL_NAMES.filter((n) => n !== "run" || options.run), kit = Toolkit.make(...names.map((n) => tool(n, L)))
  const handlers = kit.toLayer(Object.fromEntries(names.map((n) => [n, (params) => Effect.tryPromise({
    try: () => serial(async () => JSON.stringify(await IMPL[n](loaded, params, x))),
    catch: (e) => ({ error: e?.message ?? String(e) }),
  })])))
  const info = {
    name: L.name, version: String(loaded.manifest?.version ?? "0.0.0"), instructions: say(T.instructions, { name: L.name, ext: L.extension }),
    protocols: T.protocols.map((v) => McpProtocol[v]),
    registrations: McpServer.toolkit(kit).pipe(Layer.provide(handlers)),
  }
  let server, abort
  if (options.http !== undefined) {
    const [{ HttpRouter }, Http, { createServer }] = await Promise.all([import("effect/http"), import("@effect/platform-node/NodeHttpServer"), import("node:http")])
    server = HttpRouter.serve(McpServer.layerHttp({ ...info, path: "/mcp" }), { disableListenLog: true, disableLogger: true }).pipe(Layer.provide(Http.layer(createServer, { port: options.http, host: "127.0.0.1" })))
    abort = new AbortController()
    for (const s of ["SIGINT", "SIGTERM"]) process.once(s, () => abort.abort())
    process.stderr.write(say(T.listening, { name: L.name, port: options.http }))
  } else server = McpServer.layerStdio(info).pipe(Layer.provide((await import("@effect/platform-node/NodeStdio")).layer))
  // stdout is the protocol, so logs go to stderr. Stdio ends with stdin, HTTP on a signal.
  const exit = await Effect.runPromiseExit(Layer.launch(server).pipe(Effect.provideService(Logger.LogToStderr, true)), abort && { signal: abort.signal })
  if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) throw Cause.squash(exit.cause)
}
