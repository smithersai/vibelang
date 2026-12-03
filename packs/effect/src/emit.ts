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

/** Rewrites one declaration file; exported for tests. */
export function cleanDeclarations(text: string): string {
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
  if (!names.length) return text
  // The prelude's aliases name effect's types.
  body = body.replace(/(?<![\w$.])Effect</g, "Effect.Effect<").replace(/(?<![\w$.])Scope(?![\w$.<])/g, "Scope.Scope")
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
  return imports + body
}

export function emit(ctx: EmitContext): EmitResult | undefined {
  if (ctx.kind !== "dts") return undefined
  const text = cleanDeclarations(ctx.text)
  return text === ctx.text ? undefined : { text }
}
