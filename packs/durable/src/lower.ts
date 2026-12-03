// The durable pack's lower hook (VIP-55 / VIP-60, vibelangmapper/durable.go). A `task` or `workflow` declaration
// becomes the constant the runtime's helpers build, written in the effect language the pack targets:
//
//   task FetchIssues {                              const FetchIssues = $task<(repo: string) => Effect.Effect<Issues, string, never>>()(
//     static readonly retryPolicy = { … }             "FetchIssues", { retryPolicy: { … } },
//     effect call(repo: string): Issues!string {      { payload: { repo: Schema.String }, success: Issues, error: Schema.String },
//       …                                             effect function call(repo: string) { … })
//     }
//   }
//
// The name, option names and values, `effect`, `call`, parameters and body stay in place, mapped verbatim; the
// effect pack lowers the `effect function` and its body in the next stage. A workflow keeps its return type, as
// `(A | $Handoff)!E!any`, rewrites W.to(…) in its own body to `$handoff<[…]>("W", …)`, and lists what it reaches.
// Diagnostics: DUR5501 (EK5501) where the declaration is not one `effect call` and `static readonly` options.
import type { LowerContext, ts } from "vibelang-lang-mapper"
import { readDecl, type Decl, type Kind } from "./decl.ts"
import { reached, selfHandoffs } from "./reach.ts"
import { boundarySchema, type SchemaContext } from "./schema.ts"

export const CodeDurableCall = 5501
const shape = (kind: Kind): string => `A ${kind} holds one \`effect call(…)\` method and \`static readonly\` options, nothing else.`
const SIGNATURE = "A task's `effect call` writes a type for each parameter and its `A!E` return type: they are its durable boundary."
const LIBRARY = /\b(?:class|interface|type|const|let|var|function|enum|schema|brand|data|import)\s+(?:\{[^}]*\b)?(Date|URL|RegExp|Uint8Array|Error|ReadonlySet|ReadonlyMap)\b/g

interface FileFacts { readonly namespaces: Set<string>; readonly tasks: Set<string>; readonly workflows: Set<string>; readonly declared: Set<string> }

export function lower(ctx: LowerContext): void {
  const t = ctx.ts, K = t.SyntaxKind, tokens = ctx.tokens
  const index = new Map(tokens.map((token, i) => [token.start, i]))
  const decls: Decl[] = []
  for (const kind of ["task", "workflow"] as const) {
    for (const at of ctx.keywords.get(kind) ?? []) {
      const i = index.get(at), name = i === undefined ? undefined : tokens[i + 1]
      if (i === undefined || !name || name.kind !== K.Identifier && !(name.kind > K.LastReservedWord && name.kind <= K.LastKeyword) ||
        ["as", "satisfies", "is"].includes(name.text)) continue
      const decl = readDecl(ctx, index, i, kind)
      if (decl) decls.push(decl)
    }
  }
  if (!decls.length) return
  decls.sort((a, b) => a.word.start - b.word.start)
  const facts: FileFacts = { namespaces: new Set(), tasks: new Set(), workflows: new Set(), declared: new Set() }
  for (const d of decls) (d.kind === "task" ? facts.tasks : facts.workflows).add(d.name.text)
  for (let i = 0; i + 3 < tokens.length; i++) {
    if (tokens[i].kind === K.ImportKeyword && tokens[i + 1].kind === K.AsteriskToken && tokens[i + 2].kind === K.AsKeyword) facts.namespaces.add(tokens[i + 3].text)
  }
  for (const match of ctx.source.matchAll(LIBRARY)) facts.declared.add(match[1])
  for (const d of decls) lowerDecl(ctx, d, facts)
}

const module = (ctx: LowerContext): string => typeof ctx.options.prelude === "string" ? ctx.options.prelude : "vibelang-ts-mapper/prelude"

function lowerDecl(ctx: LowerContext, d: Decl, facts: FileFacts): void {
  const t = ctx.ts, source = ctx.source, call = d.call
  const helper = (name: string, type = false): string => ctx.prelude.use(module(ctx), name, type ? { type } : undefined)
  const text = (node: ts.Node): string => source.slice(d.start(node), d.at(node.end))
  for (const e of d.errors) {
    ctx.report({ start: e.start, length: e.end - e.start, code: CodeDurableCall, message: e.signature ? SIGNATURE : shape(d.kind) })
  }
  const schema: SchemaContext = { t, text, declared: facts.declared, helper }
  const slots = call?.returnType?.slots.map(s => source.slice(s.start, s.end).trim())
  const typeOf = (slot: string): ts.TypeNode | undefined => {
    const parsed = t.createSourceFile("slot.ts", `type _ = ${slot};`, t.ScriptTarget.Latest, true)
    const alias = parsed.statements[0]
    return alias && t.isTypeAliasDeclaration(alias) ? alias.type : undefined
  }
  const slotSchema = (slot: string | undefined): string => {
    const node = slot ? typeOf(slot) : undefined
    return node ? boundarySchema({ ...schema, text: n => n.getText() }, node) : "Schema.Never"
  }

  ctx.edit.replace(d.word.start, d.word.end, "const")
  let head = ""
  if (d.kind === "task") {
    head = helper("$task")
    if (call && slots) {
      const params = call.fn.parameters.map(p => `${p.dotDotDotToken ? "..." : ""}${text(p.name)}${p.questionToken || p.initializer ? "?" : ""}${p.type ? `: ${text(p.type)}` : ""}`)
      head += `<(${params.join(", ")}) => Effect.Effect<${slots[0]}, ${slots[1] || "never"}, ${slots[2] || "never"}>>`
    }
    head += "()("
  } else head = helper("$workflow") + "("
  ctx.edit.replace(d.name.end, d.open + 1, ` = ${head}${JSON.stringify(d.name.text)}, {`)

  const params = call ? call.fn.parameters.filter(p => t.isIdentifier(p.name))
    .map(p => `${(p.name as ts.Identifier).text}: ${p.type ? boundarySchema(schema, p.type) : "Schema.Unknown"}`) : []
  let schemas = `{ payload: ${params.length ? `{ ${params.join(", ")} }` : "{}"}`
  if (slots) schemas += `, success: ${slotSchema(slots[0])}, error: ${slotSchema(slots[1])}`
  schemas += " }"

  const before = d.options.filter(o => !call?.body || o.start < call.start), after = d.options.filter(o => !before.includes(o))
  let cursor = d.open + 1
  before.forEach((o, i) => {
    ctx.edit.replace(cursor, o.name.start, i > 0 ? ", " : " ")
    ctx.edit.replace(o.name.end, o.init.start, ": ")
    cursor = o.init.end
  })
  const closeOptions = d.options.length ? " }, " : "}, "
  if (!call?.body) { ctx.edit.replace(cursor, d.close + 1, `${closeOptions}${schemas})`); return }
  after.forEach((o, j) => ctx.edit.insert(cursor, [before.length + j > 0 ? ", " : " ", { from: o.name.start, to: o.name.end }, ": ", { from: o.init.start, to: o.init.end }]))
  ctx.edit.replace(cursor, call.start, `${closeOptions}${schemas}, `)
  ctx.edit.insert(call.name.start, "function ")
  if (d.kind === "task" && call.returnType) ctx.edit.replace(call.params.end, call.body.start, " ")
  if (d.kind === "workflow" && call.returnType) handoffType(ctx, call.returnType, helper("$Handoff", true))
  const body = call.block
  if (d.kind === "workflow") {
    for (const to of body ? selfHandoffs(t, body.block, d.name.text) : []) {
      if (!body) break
      const callee = to.expression, open = source.indexOf("(", body.at(callee.end))
      const types = call.fn.parameters.map(p => p.type ? text(p.type) : "any")
      ctx.edit.replace(body.start(callee), open + 1, `${helper("$handoff")}<[${types.join(", ")}]>(${JSON.stringify(d.name.text)}${to.arguments.length ? ", " : ""}`)
    }
    const r = body ? reached(t, body.block, d.name.text, call.fn.parameters, facts.namespaces, facts.tasks, facts.workflows) : { tasks: [], others: [] }
    ctx.edit.replace(call.body.end, d.close + 1, `, () => [${r.tasks.join(", ")}], (): ReadonlyArray<unknown> => [${r.others.join(", ")}])`)
  } else ctx.edit.replace(call.body.end, d.close + 1, ")")
}

/** A workflow's `A!E` becomes `(A | $Handoff)!E!any`: a round may end with W.to(…), and R is not checked. */
function handoffType(ctx: LowerContext, type: NonNullable<NonNullable<Decl["call"]>["returnType"]>, handoff: string): void {
  const [a, e, r] = type.slots
  ctx.edit.insert(a.start, "(")
  ctx.edit.insert(a.end, ` | ${handoff})`)
  if (!e) { ctx.edit.insert(type.end, "!never!any"); return }
  if (e.start === e.end) ctx.edit.insert(e.start, "never")
  if (!r) ctx.edit.insert(type.end, "!any")
  else if (r.start === r.end) ctx.edit.insert(r.start, "any")
}
