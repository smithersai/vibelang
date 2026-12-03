// The contentMapper protocol: initialize, openProject, transform, closeProject (stock TypeScript 7) plus
// checkFile and transformEmit with the reverse queryType request (tsgo-contentmappers-ext.patch).
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { checkFile, transformEmit, type WireCheckDiagnostic } from "./check.ts"
import type { EmitOptions } from "./exec.ts"
import { codesOf, DEFAULT_COMPOSITION, Engine, hooksOf, loadComposition, loadPacks, type Output, type ProjectedDiagnostic, type Projection } from "vibelang-lang-dag"
import { codecFor, encodeSegments, type CheckDiagnostic, type OffsetCodec, type QueryTypeRequest, type QueryTypeResult } from "vibelang-lang-lower"
import { Connection, RpcError } from "./rpc.ts"

/** Option-diagnostic codes, under the diagnostic source. */
export const CodeInvalidOption = 9903
export const CodeCompositionFailed = 9904

const VERSION = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version
const OPTIONS = new Set(["composition", "rules"])

interface Project {
  engine?: Engine
  failure?: string
  options: EmitOptions
  /** Last transformed content and projection per file, for checkFile and transformEmit. */
  readonly files: Map<string, { content: string; projection: Projection; deferred: ProjectedDiagnostic[] }>
}

interface Params {
  readonly projectHandle?: string
  readonly fileName?: string
  readonly content?: string
  readonly configFileName?: string
  readonly options?: unknown
  readonly compilerOptions?: EmitOptions
  readonly positionEncodings?: readonly string[]
  readonly diagnostics?: readonly CheckDiagnostic[]
  readonly projectFileNames?: readonly string[]
  readonly outputFileName?: string
  readonly kind?: "js" | "dts"
  readonly text?: string
  readonly sourceMap?: string
}

const hashFiles = (files: readonly string[]): string => {
  const hash = createHash("sha256").update(`vibelang-lang-mapper@${VERSION}\0`)
  for (const file of files) hash.update(file).update("\0").update(existsSync(file) ? readFileSync(file) : "").update("\0")
  return hash.digest("hex").slice(0, 32)
}

export class Server {
  private encoding: "utf-8" | "utf-16" = "utf-8"
  private readonly projects = new Map<string, Project>()
  private readonly diagnosticSource: string
  connection?: Connection

  constructor(diagnosticSource = "EK") { this.diagnosticSource = diagnosticSource }

  handle = async (method: string, raw: unknown): Promise<unknown> => {
    const params = (raw ?? {}) as Params
    switch (method) {
      case "initialize": return this.initialize(params)
      case "openProject": return this.openProject(params)
      case "closeProject": this.projects.delete(params.projectHandle ?? ""); return null
      case "transform": return this.transform(params)
      case "checkFile": return this.checkFile(params)
      case "transformEmit": return this.transformEmit(params)
      default: throw new RpcError(-32601, `vibelang-lang-mapper: unknown method ${JSON.stringify(method)}`)
    }
  }

  private initialize(params: Params): unknown {
    const offered = params.positionEncodings ?? []
    if (offered.includes("utf-16")) this.encoding = "utf-16"
    else if (offered.includes("utf-8")) this.encoding = "utf-8"
    else throw new RpcError(-32602, `vibelang-lang-mapper: the host offers neither utf-8 nor utf-16 positions (${offered.join(", ")})`)
    return { positionEncoding: this.encoding, diagnosticSource: this.diagnosticSource }
  }

  private async openProject(params: Params): Promise<unknown> {
    const optionsObj = params.compilerOptions && typeof params.compilerOptions === "object" ? params.compilerOptions : {}
    const project: Project = { files: new Map(), options: optionsObj }
    this.projects.set(params.projectHandle ?? "", project)
    const base = params.configFileName ? dirname(params.configFileName) : process.cwd()
    const optionDiagnostics: { path: unknown[]; messageText: string; code: number }[] = []
    const options = params.options
    const watched = new Set<string>()
    for (let dir = base; ; dir = dirname(dir)) {
      watched.add(join(dir, "package.json"))
      if (dirname(dir) === dir) break
    }
    const given = options as Record<string, unknown> | undefined
    if (options !== undefined && (!options || typeof options !== "object" || Array.isArray(options)) || given?.composition !== undefined && typeof given.composition !== "string") {
      project.failure = "vibelang-lang-mapper options.composition is the path of the composition's .lang file or compiled JSON (default: VibeLang, packs/vibelang/vibelang.lang)."
      optionDiagnostics.push({ path: given?.composition === undefined ? [] : ["composition"], messageText: project.failure, code: CodeInvalidOption })
    } else {
      const record = given ?? {}
      for (const key of Object.keys(record).sort()) {
        if (!OPTIONS.has(key)) optionDiagnostics.push({ path: [key], messageText: `Unknown vibelang-lang-mapper option ${JSON.stringify(key)}; remove it.`, code: CodeInvalidOption })
      }
      const rules = record.rules && typeof record.rules === "object" ? record.rules as Record<string, string> : {}
      for (const [rule, severity] of Object.entries(rules)) {
        if (!["error", "warning", "suggestion", "off"].includes(severity)) {
          optionDiagnostics.push({ path: ["rules", rule], messageText: `Severity of ${rule} must be "error", "warning", "suggestion" or "off".`, code: CodeInvalidOption })
        }
      }
      const path = typeof record.composition === "string" ? resolve(base, record.composition) : DEFAULT_COMPOSITION
      try {
        const { composition, files } = loadComposition(path)
        const packs = await loadPacks(composition)
        project.engine = new Engine(composition, packs, rules)
        for (const file of files) watched.add(file)
        for (const language of Object.values(composition.languages)) for (const hook of Object.values(hooksOf(language))) if (hook) watched.add(hook)
      } catch (error) {
        project.failure = `The composition ${path} could not be loaded: ${error instanceof Error ? error.message : String(error)}`
        optionDiagnostics.push({ path: ["composition"], messageText: project.failure, code: CodeCompositionFailed })
        watched.add(path)
      }
    }
    const watchedFiles = [...watched]
    return { configIdentity: hashFiles(watchedFiles), watchedFiles, ...optionDiagnostics.length ? { optionDiagnostics } : {} }
  }

  private project(params: Params): Project {
    const project = this.projects.get(params.projectHandle ?? "")
    if (!project) throw new RpcError(-32602, `vibelang-lang-mapper: unknown project ${JSON.stringify(params.projectHandle)}`)
    return project
  }

  /** The diagnostic message, prefixed with the pack's own code when its prefix is not the process's source. */
  private message = (engine: Engine | undefined, pack: string, code: number, message: string): string => {
    const codes = codesOf(engine?.composition.languages[pack])
    return codes && codes !== this.diagnosticSource ? `${codes}${String(code).padStart(4, "0")}: ${message}` : message
  }

  private wire(output: Output, original: OffsetCodec): Record<string, unknown> {
    const virtual = codecFor(output.text, this.encoding)
    const result: Record<string, unknown> = {
      text: output.text, extension: output.extension,
      mappings: encodeSegments(output.segments, (v, o) => [virtual.toWire(v), original.toWire(o)]),
    }
    if (output.directives.length) {
      const sorted = [...output.directives].sort((a, b) => a.virtualStart - b.virtualStart)
      const merged: number[][] = []
      for (const d of sorted) {
        const [vs, ve, os, oe] = [virtual.toWire(d.virtualStart), virtual.toWire(d.virtualEnd), original.toWire(d.originalStart), original.toWire(d.originalEnd)]
        const last = merged.at(-1)
        if (last && vs <= last[3]) { last[3] = Math.max(last[3], ve); continue }
        merged.push([os, oe - os, vs, ve, 0])
      }
      result.diagnosticDirectives = { unusedExpectDirectiveDiagnostics: [], directives: merged }
    }
    return result
  }

  private transform(params: Params): unknown {
    const project = this.project(params)
    const fileName = params.fileName ?? "", content = params.content ?? ""
    const original = codecFor(content, this.encoding)
    const projection = project.engine?.project(fileName, content)
    if (!projection) {
      const failure = project.failure ? [{ messageText: project.failure, start: 0, length: 0, code: CodeCompositionFailed }] : []
      const ext = /\.[cm]?tsx$|\.jsx$/.test(fileName) ? ".tsx" : ".ts"
      return { text: content, extension: ext, mappings: content ? [[0, original.toWire(content.length), 0, original.toWire(content.length), 0]] : [],
        ...failure.length ? { diagnostics: failure } : {} }
    }
    const deferred = projection.diagnostics.filter(d => d.category !== "error" || d.fixes?.length)
    project.files.set(fileName, { content, projection, deferred })
    const result = this.wire(projection, original)
    const errors = projection.diagnostics.filter(d => !deferred.includes(d))
    if (errors.length) {
      result.diagnostics = errors.map(d => ({ messageText: this.message(project.engine, d.pack, d.code, d.message),
        start: original.toWire(d.start), length: original.toWire(d.start + d.length) - original.toWire(d.start), code: d.code }))
    }
    if (projection.supplemental.length) result.supplemental = projection.supplemental.map(s => this.wire(s, original))
    return result
  }

  private cached(project: Project, fileName: string): { content: string; projection: Projection; deferred: ProjectedDiagnostic[] } | undefined {
    const hit = project.files.get(fileName)
    if (hit || !project.engine || !existsSync(fileName)) return hit
    const content = readFileSync(fileName, "utf8")
    const projection = project.engine.project(fileName, content)
    return projection && { content, projection, deferred: projection.diagnostics.filter(d => d.category !== "error" || d.fixes?.length) }
  }

  private async checkFile(params: Params): Promise<unknown> {
    const project = this.project(params)
    const fileName = params.fileName ?? ""
    const file = this.cached(project, fileName)
    if (!file || !project.engine) return {}
    const codec = codecFor(file.content, this.encoding)
    const inbound = (start: number, length: number): [number, number] => {
      const from = codec.fromWire(start)
      return [from, codec.fromWire(start + length) - from]
    }
    const virtualCodec = codecFor(file.projection.text, this.encoding)
    const diagnostics = (params.diagnostics ?? []).map(d => {
      const [start, length] = inbound(d.start, d.length)
      if (d.virtualStart === undefined) return { ...d, start, length }
      const virtualStart = virtualCodec.fromWire(d.virtualStart)
      return { ...d, start, length, virtualStart, virtualLength: virtualCodec.fromWire(d.virtualStart + (d.virtualLength ?? 0)) - virtualStart }
    })
    const queryType = async (request: QueryTypeRequest): Promise<QueryTypeResult> => {
      const originalOffset = request.originalOffset ?? true
      // Original offsets are in the source's encoding on the wire, virtual offsets in the virtual text's.
      const convert = (offset: number | undefined): number | undefined => offset === undefined ? offset : (originalOffset ? codec : virtualCodec).toWire(offset)
      const result = await this.connection?.request("queryType", { fileName, projectHandle: params.projectHandle,
        kind: request.kind, offset: convert(request.offset), ...originalOffset ? { originalOffset } : {},
        ...request.targetOffset !== undefined ? { targetOffset: convert(request.targetOffset) } : {},
        ...request.targetTypeName ? { targetTypeName: request.targetTypeName } : {} })
      return (result ?? { found: false }) as QueryTypeResult
    }
    const result = await checkFile({ engine: project.engine, projection: file.projection, fileName, originalText: file.content,
      projectFileNames: params.projectFileNames ?? [], diagnostics, deferred: file.deferred, queryType,
      message: (pack, code, message) => this.message(project.engine, pack, code, message) })
    const outbound = <T extends WireCheckDiagnostic | null>(d: T): T => d && {
      ...d, start: codec.toWire(d.start), length: codec.toWire(d.start + d.length) - codec.toWire(d.start),
      ...d.fixes ? { fixes: d.fixes.map(fix => ({ ...fix, edits: fix.edits.map(edit => edit.fileName && edit.fileName !== fileName ? edit
        : { ...edit, start: codec.toWire(edit.start), length: codec.toWire(edit.start + edit.length) - codec.toWire(edit.start) }) })) } : {},
    }
    return {
      ...result.diagnostics ? { diagnostics: result.diagnostics.map(outbound) } : {},
      ...result.replaceDiagnostics ? { replaceDiagnostics: result.replaceDiagnostics.map(r => ({ index: r.index, replacement: outbound(r.replacement) })) } : {},
    }
  }

  private async transformEmit(params: Params): Promise<unknown> {
    const project = this.project(params)
    const file = this.cached(project, params.fileName ?? "")
    if (!file || !project.engine) return null
    return (await transformEmit({ engine: project.engine, projection: file.projection, fileName: params.fileName ?? "",
      outputFileName: params.outputFileName ?? "", kind: params.kind ?? "js", text: params.text ?? "",
      originalText: file.content, options: project.options,
      ...params.sourceMap ? { sourceMap: params.sourceMap } : {} })) ?? null
  }
}

/** Serves the protocol on stdin/stdout until stdin closes. */
export function serve(diagnosticSource?: string): Promise<void> {
  const server = new Server(diagnosticSource)
  const connection = new Connection(process.stdin, process.stdout, server.handle)
  server.connection = connection
  return connection.closed
}
