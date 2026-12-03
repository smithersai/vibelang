// The effect pack's transformEmit hook: declaration output without the lowering's prelude. The virtual file imports
// its names from the types-only prelude module (`vibelang-ts-mapper/prelude`), whose `Effect<A, E, R>` and `Scope`
// are aliases and whose `$`-helpers are internal. A .d.ts must name effect's own modules (`Effect.Effect<A, E, R>`,
// `import { Effect } from "effect"`) and the runtime's public types, and carry no `~vibelang/…` marker members.
import type { EmitContext, EmitResult } from "vibelang-lang-mapper"

const PRELUDE = /^import\s+(type\s+)?\{([^}]*)\}\s+from\s+(["'])[^"']*\/prelude\3;?[ \t]*\n?/gm
/** Capitalized prelude names that are the runtime's, not effect's root modules. */
const RUNTIME = new Set(["TaggedError", "Resume", "Experimental"])
const EFFECT_FUNCTIONS = new Set(["all", "die", "exit", "forEach", "interrupt", "yieldNow", "log", "logDebug", "logError", "logInfo", "logWarning", "race", "repeat", "retry", "sleep", "timeout", "withSpan"])

const word = (name: string): RegExp => new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$")}(?![\\w$])`)

const EFFECTFUL = /^(Effect\.Effect|Stream\.Stream|Layer\.Layer|import\("effect\/(Effect|Stream|Layer)"\)\.\w+)</

/** The return type text after a signature's parameter list, from `(` at open. */
function returnType(line: string, open: number): string | undefined {
  let depth = 0
  for (let i = open; i < line.length; i++) {
    if (line[i] === "(") depth++
    else if (line[i] === ")" && --depth === 0) return /^\s*(?:=>|:)\s*(.*)$/.exec(line.slice(i + 1))?.[1]
  }
  return undefined
}

/**
 * VIP-4: a synchronous VibeLang function never throws, so its declaration says so for TypeScript callers:
 * `/** @throws {never} *\/` above each function, arrow const and method the file declares that returns no Effect,
 * Stream or Layer. A const that only aliases another callable carries no contract of its own.
 */
function neverThrows(text: string, virtualText: string): string {
  const lines = text.split("\n")
  const out: string[] = []
  let inClass = false
  for (const [i, line] of lines.entries()) {
    if (/^(export )?declare (abstract )?class /.test(line)) inClass = true
    else if (/^\S/.test(line)) inClass = false
    const fn = /^(export )?declare function ([\w$]+)\s*(<[^(]*>)?\(/.exec(line)
    const arrow = /^(export )?declare const ([\w$]+): (<[^(]*>)?\(/.exec(line)
    const method = inClass ? /^(\s+)(?:static )?([\w$]+)\??(<[^(]*>)?\(/.exec(line) : null
    const hit = fn ?? arrow ?? method
    const name = hit?.[2]
    const documented = i > 0 && /@throws|\*\/\s*$/.test(lines[i - 1])
    if (hit && name && name !== "constructor" && !documented) {
      const ret = returnType(line, line.indexOf("(", hit[0].length - 1))
      const declared = fn || method ? new RegExp(`(function|^|\\s)${name.replace(/\$/g, "\\$")}\\s*(<[^(]*>)?\\(`, "m").test(virtualText)
        : new RegExp(`const ${name.replace(/\$/g, "\\$")}(\\s*:[^=]*)?\\s*=\\s*(async\\s*)?(<[^(]*>)?\\(`).test(virtualText)
      if (ret !== undefined && !EFFECTFUL.test(ret) && !/^Promise</.test(ret) && declared) out.push(`${method?.[1] ?? ""}/** @throws {never} */`)
    }
    out.push(line)
  }
  return out.join("\n")
}

/** Declarations name a .vibe module by the .ts it compiles to, and carry no resolution-mode import attributes. */
const specifiers = (text: string): string =>
  text.replace(/(["'])(\.{1,2}\/[^"'\n]*?)\.vibe(x?)\1/g, (_m, q: string, path: string, x: string) => `${q}${path}.ts${x}${q}`)
    .replace(/import\(("[^"]+"), \{ with: \{ "resolution-mode": "(?:import|require)" \} \}\)/g, "import($1)")

/** Rewrites one declaration file; exported for tests. */
export function cleanDeclarations(text: string, virtualText = ""): string {
  const names: { name: string; typeOnly: boolean }[] = []
  let body = text.replace(PRELUDE, (_all, typeOnly: string | undefined, list: string) => {
    for (const raw of list.split(",")) {
      const spec = raw.trim()
      if (!spec) continue
      const m = /^(type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(spec)
      if (m) names.push({ name: m[3] ?? m[2], typeOnly: !!typeOnly || !!m[1] })
    }
    return ""
  })
  if (!names.length) return specifiers(neverThrows(text, virtualText))
  // The prelude's aliases name effect's types; written signatures print minimal; an error with no fields has no `<{}>`.
  body = body.replace(/(?<![\w$.])Effect</g, "Effect.Effect<").replace(/(?<![\w$.])Scope(?![\w$.<])/g, "Scope.Scope")
  body = body.replace(/(extends [\w$]+_base)<\{\}> \{/g, "$1 {")
  body = body.replace(/^[ \t]*readonly "~vibelang\/[^"]*"\??:[^;\n]*;?[ \t]*\n/gm, "")
  const groups = new Map<string, { names: string[]; typeOnly: boolean }>()
  const add = (module: string, name: string, typeOnly: boolean): void => {
    const g = groups.get(module) ?? { names: [], typeOnly: true }
    if (!g.names.includes(name)) g.names.push(name)
    g.typeOnly &&= typeOnly
    groups.set(module, g)
  }
  for (const { name, typeOnly } of names) {
    if (!word(name).test(body) && !(name === "Scope" && /Scope\.Scope/.test(body))) continue
    if (name.startsWith("$") || RUNTIME.has(name) || /^[a-z]/.test(name) && !EFFECT_FUNCTIONS.has(name)) add("vibelang-runtime", name, typeOnly)
    else if (EFFECT_FUNCTIONS.has(name)) add("effect/Effect", name, typeOnly)
    else add("effect", name, typeOnly)
  }
  const imports = [...groups].map(([module, g]) => `import ${g.typeOnly ? "type " : ""}{ ${g.names.join(", ")} } from "${module}";\n`).join("")
  return specifiers(neverThrows(imports + body, virtualText))
}

export function emit(ctx: EmitContext): EmitResult | undefined {
  if (ctx.kind !== "dts") return undefined
  const text = cleanDeclarations(ctx.text, ctx.virtualText)
  return text === ctx.text ? undefined : { text }
}
