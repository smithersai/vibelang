// The effect pack's transformEmit hook: declaration output without the lowering's prelude. The virtual file imports
// its names from the types-only prelude module (`vibelang-ts-mapper/prelude`), whose `Effect<A, E, R>` and `Scope`
// are aliases and whose `$`-helpers are internal. A .d.ts must name effect's own modules (`Effect.Effect<A, E, R>`,
// `import { Effect } from "effect"`) and the runtime's public types, carry no `~vibelang/…` marker members, and mark
// non-effectful VibeLang callables with `/** @throws {never} */`.
import type { EmitContext, EmitResult } from "vibelang-lang-mapper"

const PRELUDE = /^import\s+(type\s+)?\{([^}]*)\}\s+from\s+(["'])[^"']*\/prelude\3;?[ \t]*\n?/gm
/** Capitalized prelude names that are the runtime's, not effect's root modules. */
const RUNTIME = new Set(["TaggedError", "Resume", "Experimental"])
const EFFECT_FUNCTIONS = new Set(["all", "die", "exit", "forEach", "interrupt", "yieldNow", "log", "logDebug", "logError", "logInfo", "logWarning", "race", "repeat", "retry", "sleep", "timeout", "withSpan"])
/** Effect modules whose bare names collide with JavaScript globals and must print as `import("effect/X")`. */
const COLLISION_MODULES = new Set(["Array", "BigInt", "Boolean", "Date", "Error", "Function", "Map", "Number", "Object", "Promise", "Record", "RegExp", "Set", "String", "Symbol"])

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const word = (name: string): RegExp => new RegExp(`(?<![\\w$.])${escapeRe(name)}(?![\\w$])`)

/** Strips comments, `import("...").Name` type references, and string literals so identifier checks don't match prose or import specifiers. */
function stripCommentsAndStrings(code: string): string {
  return code
    .replace(/import\(\s*["'][^"']*["']\s*\)(?:\s*\.\s*[\w$]+)*/g, " ")
    .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, " ")
}

/** Whether `ret` is a wholly effectful type (not an array `Effect<...>[]` or union with plain). */
function isEffectfulReturnType(ret: string, errorClasses: ReadonlySet<string>): boolean {
  const t = ret.trim()
  const m = /^(?:Effect\.Effect|Stream\.Stream|Layer\.Layer|Exit\.Exit|import\("effect\/(?:Effect|Stream|Layer|Exit)"\)\.\w+)</.exec(t)
  if (m) {
    // Walk matching `<...>` to ensure nothing trails after `>` (like `[]` or `| undefined`).
    let depth = 0
    for (let i = m[0].length - 1; i < t.length; i++) {
      const ch = t[i]
      if (ch === "<") depth++
      else if (ch === ">" && t[i - 1] !== "=") {
        depth--
        if (depth === 0) return i === t.length - 1
      }
    }
    // Multi-line return type (e.g. `Effect.Effect<{` on first line): treat as effectful unless `[]` at end.
    return true
  }
  const head = /^([\w$]+)(?:<[^>]*>)?$/.exec(t)?.[1]
  return !!head && errorClasses.has(head)
}

/** The return type text after a signature's parameter list starting at `(` at `open` in `text`. */
function returnTypeAt(text: string, open: number): string | undefined {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    const ch = text[i]
    if (ch === "(") depth++
    else if (ch === ")" && --depth === 0) {
      const m = /^\s*(?:=>|:)\s*([^\n;]+)/.exec(text.slice(i + 1))
      return m?.[1]?.trim()
    }
  }
  return undefined
}

/** Collects names of YieldableError classes declared in `text` (their instances are assignable to Effect). */
function yieldableErrorClasses(text: string): Set<string> {
  const bases = new Set<string>()
  for (const m of text.matchAll(/^(?:export )?declare const ([\w$]+_base):[^\n]*YieldableError/gm)) bases.add(m[1])
  const classes = new Set<string>()
  for (const m of text.matchAll(/^(?:export )?declare (?:abstract )?class ([\w$]+)(?:<[^>]*>)? extends ([\w$]+)/gm)) {
    if (bases.has(m[2])) classes.add(m[1])
  }
  return classes
}

/**
 * Joins `@throws {never}` into the JSDoc block ending at `out[out.length - 1]`, or pushes a standalone
 * `/** @throws {never} *\/` when no JSDoc precedes the declaration.
 */
function attachThrowsNever(out: string[], indent: string): void {
  if (out.length > 0 && /\*\/\s*$/.test(out[out.length - 1])) {
    let start = out.length - 1
    while (start >= 0 && !/^\s*\/\*\*/.test(out[start])) {
      if (/^\s*\/\*(?!\*)/.test(out[start])) { start = -1; break }
      start--
    }
    if (start >= 0) {
      const block = out.slice(start).join("\n")
      if (/@throws\b/.test(block)) return
      const blockIndent = /^([ \t]*)/.exec(out[start])?.[1] ?? indent
      if (start === out.length - 1) {
        const inner = out[start].trim().replace(/^\/\*\*/, "").replace(/\*\/$/, "").trim()
        out.splice(start, 1, `${blockIndent}/**`, `${blockIndent} * ${inner}`, `${blockIndent} * @throws {never}`, `${blockIndent} */`)
      } else {
        const closeLine = out[out.length - 1]
        if (/^\s*\*\/\s*$/.test(closeLine)) {
          out.splice(out.length - 1, 0, `${blockIndent} * @throws {never}`)
        } else {
          out[out.length - 1] = closeLine.replace(/\*\/\s*$/, "").trimEnd()
          out.push(`${blockIndent} * @throws {never}`, `${blockIndent} */`)
        }
      }
      return
    }
  }
  out.push(`${indent}/** @throws {never} */`)
}

/**
 * VIP-4: a synchronous (or async) VibeLang function never throws synchronously, so its declaration says so for
 * TypeScript callers: `/** @throws {never} *\/` above each function, arrow const, class method, and object-literal
 * method/arrow the file declares that returns no Effect, Stream, Layer, or YieldableError.
 */
function neverThrows(text: string, virtualText: string): string {
  const errorClasses = yieldableErrorClasses(text)
  const lines = text.split("\n")
  const starts: number[] = []
  let pos = 0
  for (const line of lines) { starts.push(pos); pos += line.length + 1 }

  const out: string[] = []
  let braceDepth = 0
  let inClass = false
  let classDepth = 0
  let inObjectConst = false
  let objectDepth = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^(export )?declare (abstract )?class /.test(line)) { inClass = true; classDepth = braceDepth }
    else if (braceDepth === 0 && /^(export )?declare (?:const|function) [\w$]+/.test(line) && /\{\s*$/.test(line)) { inObjectConst = true; objectDepth = 0 }

    const fn = /^(export )?declare function ([\w$]+)\s*(<[^(]*>)?\(/.exec(line)
    const arrow = /^(export )?declare const ([\w$]+): (<[^(]*>)?\(/.exec(line)
    const method = inClass && braceDepth === classDepth + 1
      ? /^([ \t]+)(?:(?:public|private|protected|static|readonly|override|abstract|async)\s+)*([\w$]+)\??(<[^(]*>)?\(/.exec(line)
      : null
    const objArrow = !inClass && inObjectConst && braceDepth > objectDepth
      ? /^([ \t]+)(?:readonly\s+)?([\w$]+)\??:\s*(<[^(]*>)?\(/.exec(line)
      : null
    const objMethod = !inClass && inObjectConst && braceDepth > objectDepth && !objArrow
      ? /^([ \t]+)([\w$]+)\??(<[^(]*>)?\(/.exec(line)
      : null
    const hit = fn ?? arrow ?? method ?? objArrow ?? objMethod
    const name = hit?.[2]
    if (hit && name && name !== "constructor" && !/^\s*(?:get|set)\s+/.test(line)) {
      const openInLine = line.indexOf("(", hit[0].length - 1)
      const ret = openInLine >= 0 ? returnTypeAt(text, starts[i] + openInLine) : undefined
      const esc = escapeRe(name)
      const declared = fn || method || objMethod
        ? new RegExp(`(?:function|^|\\s)${esc}\\s*(?:<[^(]*>)?\\(`, "m").test(virtualText)
        : objArrow
          ? new RegExp(`(?:^|[,{\\s])${esc}\\s*:\\s*(?:async\\s*)?(?:<[^(]*>)?\\(`, "m").test(virtualText)
          : new RegExp(`const ${esc}(\\s*:[^=]*)?\\s*=\\s*(?:async\\s*)?(?:<[^(]*>)?\\(`).test(virtualText)
      const indent = (method ?? objArrow ?? objMethod)?.[1] ?? ""
      if (ret !== undefined && !isEffectfulReturnType(ret, errorClasses) && declared) attachThrowsNever(out, indent)
    }
    out.push(line)

    for (const ch of line) {
      if (ch === "{") braceDepth++
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1)
    }
    if (inClass && braceDepth <= classDepth) inClass = false
    if (inObjectConst && braceDepth <= objectDepth) inObjectConst = false
  }
  return out.join("\n")
}

/** Declarations name a .vibe module by the .ts it compiles to, and carry no resolution-mode import attributes. */
const specifiers = (text: string): string =>
  text.replace(/(["'])(\.{1,2}\/[^"'\n]*?)\.vibe(x?)\1/g, (_m, q: string, path: string, x: string) => `${q}${path}.ts${x}${q}`)
    .replace(/import\(("[^"]+"), \{ with: \{ "resolution-mode": "(?:import|require)" \} \}\)/g, "import($1)")

/** Replaces `Scope` -> `Scope.Scope` only outside import statements and string literals. */
function qualifyBareScope(body: string): string {
  return body.split("\n").map(line => {
    if (/^\s*import\b/.test(line)) return line
    return line.replace(/("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(?<![\w$.])Scope(?![\w$.<])/g, (m, str: string | undefined) => str ?? "Scope.Scope")
  }).join("\n")
}

/** Extracts a leading file-overview JSDoc comment (followed by a blank line) from `virtualText` after the prelude line. */
function extractFileHeader(virtualText: string): string | undefined {
  const afterPrelude = virtualText.replace(/^import\s+[^\n]*\/prelude["'];[^\n]*\n/, "")
  const m = /^(\/\*\*[\s\S]*?\*\/)[ \t]*\n[ \t]*\n/.exec(afterPrelude)
  return m?.[1]
}

const moduleOrder = (mod: string): number => mod === "effect" ? 0 : mod.startsWith("effect/") ? 1 : 2

/** Merges `newNames` into an existing `import { ... } from "<mod>"` line in `body`, preserving quotes and order. */
function mergeOrCollectImports(body: string, groups: Map<string, { items: { imported: string; local: string }[]; typeOnly: boolean }>): { headerImports: string; body: string } {
  let out = body
  const remaining: string[] = []
  const sorted = [...groups].sort((a, b) => moduleOrder(a[0]) - moduleOrder(b[0]) || a[0].localeCompare(b[0]))
  for (const [mod, g] of sorted) {
    const existingRe = new RegExp(`^import\\s+(type\\s+)?\\{([^}]*)\\}\\s+from\\s+(["'])${escapeRe(mod)}\\3;?[ \\t]*$`, "m")
    const match = existingRe.exec(out)
    if (match && (!match[1] || g.typeOnly)) {
      const existingSpecs = match[2].split(",").map(s => s.trim()).filter(Boolean)
      const existingLocals = new Set(existingSpecs.map(s => s.split(/\s+as\s+/).pop()!.replace(/^type\s+/, "").trim()))
      for (const item of g.items) {
        if (existingLocals.has(item.local)) continue
        const spec = item.imported === item.local ? item.local : `${item.imported} as ${item.local}`
        const idx = existingSpecs.findIndex(e => e.split(/\s+as\s+/).pop()!.replace(/^type\s+/, "").trim() > item.local)
        if (idx < 0) existingSpecs.push(spec)
        else existingSpecs.splice(idx, 0, spec)
        existingLocals.add(item.local)
      }
      const quote = match[3]
      const typeKw = match[1] ? "type " : ""
      out = out.slice(0, match.index) + `import ${typeKw}{ ${existingSpecs.join(", ")} } from ${quote}${mod}${quote};` + out.slice(match.index + match[0].length)
    } else {
      const specs = g.items.map(i => i.imported === i.local ? i.local : `${i.imported} as ${i.local}`).sort()
      remaining.push(`import ${g.typeOnly ? "type " : ""}{ ${specs.join(", ")} } from "${mod}";\n`)
    }
  }
  return { headerImports: remaining.join(""), body: out }
}

/** Parses `import { ... } from ".../prelude"` specifiers from a single line or block. */
function parsePreludeLine(text: string): { imported: string; local: string; typeOnly: boolean }[] {
  const specs: { imported: string; local: string; typeOnly: boolean }[] = []
  for (const m of text.matchAll(PRELUDE)) {
    const typeOnly = !!m[1]
    for (const raw of m[2].split(",")) {
      const s = raw.trim()
      if (!s) continue
      const hit = /^(type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(s)
      if (hit) specs.push({ imported: hit[2], local: hit[3] ?? hit[2], typeOnly: typeOnly || !!hit[1] })
    }
  }
  return specs
}

/** Rewrites one declaration file; exported for tests. */
export function cleanDeclarations(text: string, virtualText = ""): string {
  // 1. Strip resolution-mode import attributes and rewrite `.vibe` -> `.ts` FIRST so downstream checks see clean types.
  let body = specifiers(text)

  const preludeSpecs = parsePreludeLine(body)
  body = body.replace(PRELUDE, "")

  // Inspect virtualText's prelude and stripped code (no comments/strings) to know what Effect forms & modules were written.
  const virtualPrelude = parsePreludeLine(virtualText)
  const virtualAfterPrelude = virtualText.replace(/^import\s+[^\n]*\/prelude["'];[^\n]*\n/, "")
  const virtualCode = stripCommentsAndStrings(virtualAfterPrelude)
  const hasMarkedEffect = /\$(?:gen|produce|fail|run)\b/.test(virtualCode)
  const preludeHadEffect = preludeSpecs.some(p => p.imported === "Effect") || virtualPrelude.some(p => p.imported === "Effect")

  // 2. Clean prelude aliases and marker members.
  if (preludeSpecs.length || virtualPrelude.length) {
    body = body.replace(/(?<![\w$.])Effect</g, "Effect.Effect<")
    body = qualifyBareScope(body)
    body = body.replace(/(extends [\w$]+_base)<\{\}> \{/g, "$1 {")
    body = body.replace(/^[ \t]*readonly "~vibelang\/[^"]*"\??:[^;\n]*;?[ \t]*\n/gm, "")
  }

  // 3. Rewrite collision-module hygiene aliases (`Array_1`, `Record_1`, `String_1`) to `import("effect/X")`
  //    and non-collision hygiene aliases (`Schema_1`, `Data_1`, `Effect_1`) back to their clean name when unshadowed.
  const keptSpecs: { imported: string; local: string; typeOnly: boolean }[] = []
  const seenLocals = new Set<string>()
  const pushSpec = (s: { imported: string; local: string; typeOnly: boolean }): void => {
    if (!seenLocals.has(s.local)) { seenLocals.add(s.local); keptSpecs.push(s) }
  }
  for (const spec of preludeSpecs) {
    const base = spec.imported.replace(/_\d+$/, "")
    const isHygiene = spec.local !== base && new RegExp(`^${escapeRe(base)}_\\d+$`).test(spec.local)
    if (COLLISION_MODULES.has(base)) {
      if (word(spec.local).test(body)) {
        body = body.replace(new RegExp(`\\btypeof\\s+${escapeRe(spec.local)}\\b`, "g"), `typeof import("effect/${base}")`)
        body = body.replace(new RegExp(`(?<![\\w$.])${escapeRe(spec.local)}\\.`, "g"), `import("effect/${base}").`)
      }
      continue
    }
    if (isHygiene) {
      const alreadyImported = new RegExp(`^import\\s+(?:type\\s+)?(?:\\*\\s+as\\s+${escapeRe(base)}|\\{[^}]*\\b${escapeRe(base)}\\b[^}]*\\})\\s+from\\b`, "m").test(body)
      const bareInBody = new RegExp(`(?<![\\w$.])${escapeRe(base)}(?![\\w$.])`).test(body)
      if (alreadyImported) {
        body = body.replace(new RegExp(`(?<![\\w$.])${escapeRe(spec.local)}\\.`, "g"), `${base}.`)
        continue
      }
      if (!bareInBody) {
        body = body.replace(new RegExp(`(?<![\\w$.])${escapeRe(spec.local)}(?![\\w$])`, "g"), base)
        pushSpec({ imported: base, local: base, typeOnly: spec.typeOnly })
        continue
      }
      pushSpec({ imported: base, local: spec.local, typeOnly: spec.typeOnly })
      continue
    }
    pushSpec(spec)
  }

  // Also ensure any prelude module from `virtualText` (e.g. `Path`, `Clock`, `Chunk`) that appears as `Mod.Member`
  // in `body` (when `tsgo` omitted it from the .d.ts prelude import) is imported from `"effect"`.
  for (const spec of virtualPrelude) {
    const base = spec.imported.replace(/_\d+$/, "")
    if (base.startsWith("$") || COLLISION_MODULES.has(base) || RUNTIME.has(base) || EFFECT_FUNCTIONS.has(base)) continue
    if (!/^[A-Z]/.test(base) || seenLocals.has(base)) continue
    if (new RegExp(`(?<![\\w$.])${escapeRe(base)}\\.`).test(body) &&
      !new RegExp(`^(?:export\\s+)?(?:declare\\s+)?(?:interface|type|class|const|let|var|function|namespace)\\s+${escapeRe(base)}\\b`, "m").test(body)) {
      pushSpec({ imported: base, local: base, typeOnly: false })
    }
  }

  // 4. Rewrite `import("effect/Effect").Effect<` -> `Effect.Effect<` when the file uses marked effect forms
  //    (or wrote `Effect.` in source) and does not shadow `Effect`.
  const effectShadowed = /^(?:export\s+)?(?:declare\s+)?(?:interface|type|class|const|let|var|function|namespace)\s+Effect\b/m.test(body)
  if (!effectShadowed && (hasMarkedEffect || preludeHadEffect) && body.includes('import("effect/Effect").Effect<')) {
    body = body.replace(/import\("effect\/Effect"\)\.Effect</g, "Effect.Effect<")
    pushSpec({ imported: "Effect", local: "Effect", typeOnly: false })
  }
  // Rewrite `import("effect/M").M<` -> `M.M<` when `M` is explicitly written in `virtualCode` (outside comments/strings)
  // or `M === "Fiber"` in a retained constructor type (`new (fiber: import("effect/Fiber").Fiber<...>)`).
  for (const m of body.matchAll(/import\("effect\/([A-Z][\w$]*)"\)\.\1</g)) {
    const modName = m[1]
    if (modName === "Effect" || COLLISION_MODULES.has(modName)) continue
    const explicitlyUsed = new RegExp(`\\b${modName}\\b`).test(virtualCode) ||
      (modName === "Fiber" && /:\s*new\s*\([^)]*import\("effect\/Fiber"\)\.Fiber</.test(body))
    if (explicitlyUsed && !new RegExp(`^(?:export\\s+)?(?:declare\\s+)?(?:interface|type|class|const|let|var|function|namespace)\\s+${modName}\\b`, "m").test(body)) {
      body = body.replace(new RegExp(`import\\("effect/${modName}"\\)\\.${modName}<`, "g"), `${modName}.${modName}<`)
      pushSpec({ imported: modName, local: modName, typeOnly: false })
    }
  }

  // 5. Group remaining prelude imports by target package and merge into existing imports.
  const groups = new Map<string, { items: { imported: string; local: string }[]; typeOnly: boolean }>()
  const add = (module: string, imported: string, local: string, typeOnly: boolean): void => {
    const g = groups.get(module) ?? { items: [], typeOnly: true }
    if (!g.items.some(i => i.local === local)) g.items.push({ imported, local })
    g.typeOnly &&= typeOnly
    groups.set(module, g)
  }
  for (const { imported, local, typeOnly } of keptSpecs) {
    if (!word(local).test(body) && !(local === "Scope" && /Scope\.Scope/.test(body))) continue
    // Don't re-import a name already imported in `body` via namespace/default import.
    if (new RegExp(`^import\\s+(?:type\\s+)?\\*\\s+as\\s+${escapeRe(local)}\\s+from\\b`, "m").test(body)) continue
    if (imported.startsWith("$") || RUNTIME.has(imported) || /^[a-z]/.test(imported) && !EFFECT_FUNCTIONS.has(imported)) add("vibelang-runtime", imported, local, typeOnly)
    else if (EFFECT_FUNCTIONS.has(imported)) add("effect/Effect", imported, local, typeOnly)
    else add("effect", imported, local, typeOnly)
  }

  // 6. Preserve a leading file-overview JSDoc comment above inserted imports.
  const fileHeader = extractFileHeader(virtualText)
  let prefixHeader = ""
  if (fileHeader) {
    if (body.startsWith(fileHeader + "\n")) {
      body = body.slice(fileHeader.length + 1)
      prefixHeader = fileHeader + "\n"
    } else if (!body.includes(fileHeader)) {
      prefixHeader = fileHeader + "\n"
    }
  }

  const merged = mergeOrCollectImports(body, groups)
  return neverThrows(prefixHeader + merged.headerImports + merged.body, virtualText)
}

export function emit(ctx: EmitContext): EmitResult | undefined {
  if (ctx.kind !== "dts") return undefined
  const text = cleanDeclarations(ctx.text, ctx.virtualText)
  return text === ctx.text ? undefined : { text }
}
