// The service pack's lower hook (VIP-9, D40, D45, D281): `service` declarations as splice edits, reproducing
// vibelangmapper's serviceDeclaration, interleavedServiceDeclaration, serviceShapeDeclaration and
// serviceKeywordClass byte for byte (text and verbatim segments). Member contracts (`A!E!R`), static initializers
// and the prelude import line are the effect pack's: they pass through to its stage. `provide` blocks lower to
// Effect regions ($gen, completions), which the effect pack's region lowering owns; this hook leaves them as written.
import type { LowerContext } from "vibelang-lang-mapper"
import { declares, lowerLayer } from "./layer.ts"
import { parseDecl, schemaServices, tokenAt, type Decl, type Member } from "./parse.ts"

/** The module the effect pack's prelude line imports helpers from (vibelang-ts-mapper/prelude). */
const PRELUDE = "vibelang-ts-mapper/prelude"

// Codes are the number after the pack's prefix. EK9001, the mapper-wide unprojected form, is the effect pack's: the
// hook reports it with `owner`.
export const CodeUnprojectedForm = 9001
const EFFECT = "effect"
const UNPROJECTED = "The TypeScript 7 mapper does not lower this VibeLang form yet; TypeScript sees its source text unchanged."

const quote = (s: string): string => JSON.stringify(s)

/** The runtime key: `static readonly key = "..."`, else `<module key>#Name` (serviceKey). */
function keyOf(ctx: LowerContext, d: Decl): string {
  const written = d.members.find(m => m.isStatic && m.staticReadonly === "key" && m.stringValue !== undefined)
  return written?.stringValue ?? `${ctx.file.moduleKey}#${d.name}`
}

const hasDefaultValue = (d: Decl): boolean => d.members.some(m => m.isStatic && m.staticReadonly === "defaultValue")

/** isServiceClass for the `service` keyword: no type parameters, and every instance member abstract. */
const isServiceClass = (d: Decl): boolean => !d.typeParameters && d.complete && d.members.every(m => m.isStatic || m.semicolon || m.abstractable)

function hasInterleavedMembers(d: Decl): boolean {
  let seenStatic = false
  for (const m of d.members) {
    if (m.isStatic) seenStatic = true
    else if (seenStatic && !m.semicolon) return true
  }
  return false
}

export function lower(ctx: LowerContext): void {
  const layers = ctx.keywords.get("layer") ?? []
  // A schema service is the service its `service` declares, headed by its `schema` (VIP-57).
  const schemas = new Map(schemaServices(ctx).map(s => [ctx.tokens[s.service].start, s.schema]))
  const starts = [...new Set([...ctx.keywords.get("service") ?? [], ...schemas.keys()])].sort((a, b) => a - b)
  if (!starts.length && !layers.length) return
  const tokens = ctx.tokens
  const module = typeof ctx.options.prelude === "string" ? ctx.options.prelude : PRELUDE
  /** A projection helper ($service), under an alias no word of the file spells. */
  const helper = (name: string): string => ctx.prelude.use(module, name)
  /** A prelude name in synthesized text: itself, or an alias when the file declares it (names.prelude). */
  const prelude = (name: string): string => declares(ctx, name) ? ctx.prelude.use(module, name) : name
  for (const start of layers) lowerLayer(ctx, tokenAt(tokens, start), prelude)
  const { replace, insert } = ctx.edit
  const unprojected = (start: number, end: number): void => {
    ctx.report({ start, length: Math.max(0, end - start), code: CodeUnprojectedForm, message: UNPROJECTED, owner: EFFECT })
  }
  const base = (d: Decl, key: string): string => `${helper(hasDefaultValue(d) ? "$reference" : "$service")}<${d.name}>(${quote(key)})`
  const brand = (key: string): string => `readonly "~vibelang/service"?: ${quote(key)}`
  /** abstractMember: a written abstract goes (stage two lowers the contract). */
  const abstractMember = (m: Member): void => { if (m.abstractRange) replace(m.abstractRange[0], m.abstractRange[1], "") }

  const shapeDeclaration = (d: Decl, shape: { start: number; end: number }): void => {
    if (d.typeParameters) return unprojected(d.start, d.end)
    const instance = d.members.find(m => !m.isStatic && !m.semicolon)
    if (instance) return unprojected(instance.start, instance.end)
    const key = keyOf(ctx, d)
    const reference = hasDefaultValue(d)
    replace(d.headStart, d.namePos, "interface")
    replace(d.nameEnd, shape.start, ` { ${brand(key)} } ${[...d.kept, `abstract class ${d.name} extends `].join(" ")}`)
    insert(shape.start, reference ? `${helper("$reference")}<` : `${helper("$service")}<${d.name}, `)
    insert(shape.end, `>(${quote(key)})`)
    if (d.open === undefined) insert(shape.end, " {}")
  }

  const interleavedDeclaration = (d: Decl): void => {
    const first = d.members.findIndex(m => m.isStatic)
    const key = keyOf(ctx, d)
    replace(d.headStart, d.namePos, "interface")
    let moved = ""
    d.members.forEach((m, i) => {
      if (m.isStatic || m.semicolon) return
      if (i < first) return abstractMember(m)
      let text = ctx.source.slice(m.start, m.end)
      if (m.abstractRange) text = text.slice(0, m.abstractRange[0] - m.start) + text.slice(m.abstractRange[1] - m.start)
      moved += text.replace(/[;, \r\n]+$/, "") + "; "
      replace(m.start, m.end, "")
    })
    const at = d.members[first].start
    insert(at, moved)
    insert(at, `${brand(key)} } ${d.exported ? "export " : ""}abstract class ${d.name} extends `)
    insert(at, base(d, key))
    insert(at, " { ")
  }

  const serviceDeclaration = (d: Decl): void => {
    replace(d.headStart, d.namePos, "interface")
    if (d.close === undefined) return unprojected(d.start, d.end)
    const key = keyOf(ctx, d)
    const statics = d.members.filter(m => m.isStatic)
    const instances = d.members.filter(m => !m.isStatic && !m.semicolon)
    instances.forEach(abstractMember)
    const last = instances.at(-1)
    const separator = !last || /[;,]/.test(ctx.source[last.end - 1]) ? " " : "; "
    const at = last ? last.end : statics.length ? statics[0].start : d.close
    insert(at, `${separator}${brand(key)} } ${[...d.kept, `abstract class ${d.name} extends `].join(" ")}`)
    insert(at, base(d, key))
    insert(at, " {")
    if (!statics.length) replace(at, d.close, "")
  }

  const keywordClass = (d: Decl): void => {
    replace(d.headStart, d.namePos, "abstract class")
  }

  let reach = 0
  for (const start of starts) {
    if (start < reach) continue
    const k = tokenAt(tokens, start), schema = schemas.get(start)
    // VIP-39 #35: a JSX expression container (`<p>{service S {}}</p>`) expects an expression, not a declaration.
    if (ctx.file.virtualExtension === ".tsx" && k > 1 && tokens[k - 1].text === "{" &&
      (tokens[k - 2].text === ">" || tokens[k - 2].text === "}" || tokens[k - 2].text === "=")) continue
    const d = k < 0 ? undefined : parseDecl(ctx, k, schema)
    if (!d) continue
    reach = d.end
    // The fork writes the schema service's Rpc group, a class this mapper does not project, over its `schema`.
    if (schema !== undefined) {
      const word = tokens[schema]
      ctx.report({ start: word.start, length: word.end - word.start, code: CodeUnprojectedForm, message: UNPROJECTED, owner: EFFECT })
    }
    if (d.shape) shapeDeclaration(d, d.shape)
    else if (isServiceClass(d) && hasInterleavedMembers(d)) interleavedDeclaration(d)
    else if (isServiceClass(d)) serviceDeclaration(d)
    else keywordClass(d)
  }
}
