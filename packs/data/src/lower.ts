// The data pack's lower hook (VIP-16, VIP-28, D307): `data Name<T> { Variant; Variant { fields } }` becomes the
// Effect declarations Data.TaggedEnum describes, as splice edits. It reproduces vibelangmapper.dataDeclaration
// (data.go) and the Go fork's data parser byte for byte: the same text, the same verbatim segments and the same
// diagnostics, renumbered DT (EK in the Go mapper, packs/data/codes.json).
import type ts from "typescript"
import type { LowerContext, PackDiagnostic } from "vibelang-lang-mapper"
import { CodeMissingBody, CodeVariant, parseDecl, type Decl, type Field } from "./scan.ts"

const PRELUDE = "vibelang-ts-mapper/prelude"
const GENERIC_NAMES = ["A", "B", "C", "D"]
const RESERVED_VARIANTS = ["$is", "$match"]
const AMBIENT_MESSAGE = "A data declaration creates runtime constructors and cannot appear in an ambient context. Use native declare const/type declarations for an ambient API."

/** What the file's AST says about names and statement lists (vibelangmapper names.go, the parser's companions). */
interface FileFacts {
  readonly declared: Set<string>
  /** Statement-list container of each data keyword: its written `const Name = Data.taggedEnum<Name>()` count by name. */
  readonly written: (offset: number) => Map<string, number>
  readonly ambient: (offset: number) => boolean
}

function factsOf(ctx: LowerContext): FileFacts {
  const t = ctx.ts, file = ctx.ast, declared = new Set<string>()
  const visit = (node: ts.Node): void => {
    const named = node as ts.Node & { name?: ts.Node }
    if (named.name && t.isIdentifier(named.name) && !t.isShorthandPropertyAssignment(node) && !t.isPropertyAccessExpression(node) &&
      !t.isPropertyAssignment(node) && !t.isPropertySignature(node) && !t.isPropertyDeclaration(node) && !t.isMethodDeclaration(node) &&
      !t.isMethodSignature(node) && !t.isGetAccessor(node) && !t.isSetAccessor(node) && !t.isEnumMember(node) && !t.isJsxAttribute(node)) {
      declared.add(named.name.text)
    }
    t.forEachChild(node, visit)
  }
  visit(file)
  const containerAt = (offset: number): [readonly ts.Statement[], boolean] => {
    let statements: readonly ts.Statement[] = file.statements, ambient = file.isDeclarationFile
    const descend = (node: ts.Node): void => {
      t.forEachChild(node, child => {
        if (offset < child.pos || offset >= child.end) return
        if (t.isModuleDeclaration(child) && t.getModifiers(child)?.some(m => m.kind === t.SyntaxKind.DeclareKeyword)) ambient = true
        if ("statements" in child && Array.isArray((child as { statements?: unknown }).statements)) statements = (child as unknown as { statements: ts.Statement[] }).statements
        descend(child)
      })
    }
    descend(file)
    return [statements, ambient]
  }
  const writtenConstructor = (s: ts.Statement): string | undefined => {
    if (!t.isVariableStatement(s) || !(s.declarationList.flags & t.NodeFlags.Const) || s.declarationList.declarations.length !== 1) return undefined
    if (t.getModifiers(s)?.some(m => m.kind === t.SyntaxKind.DeclareKeyword)) return undefined
    const d = s.declarationList.declarations[0], call = d.initializer
    if (!t.isIdentifier(d.name) || d.exclamationToken || d.type || !call || !t.isCallExpression(call) || call.questionDotToken || call.arguments.length) return undefined
    const arg = call.typeArguments?.length === 1 ? call.typeArguments[0] : undefined
    if (!arg || !t.isTypeReferenceNode(arg) || arg.typeArguments || !t.isIdentifier(arg.typeName) || arg.typeName.text !== d.name.text) return undefined
    const callee = call.expression
    if (!t.isPropertyAccessExpression(callee) || callee.questionDotToken || !t.isIdentifier(callee.expression) || callee.expression.text !== "Data" || callee.name.text !== "taggedEnum") return undefined
    return d.name.text
  }
  return {
    declared,
    written: offset => {
      const counts = new Map<string, number>()
      for (const s of containerAt(offset)[0]) { const name = writtenConstructor(s); if (name) counts.set(name, (counts.get(name) ?? 0) + 1) }
      return counts
    },
    ambient: offset => containerAt(offset)[1],
  }
}

export function lower(ctx: LowerContext): void {
  const offsets = ctx.keywords.get("data")
  if (!offsets?.length) return
  const tokens = ctx.tokens, text = ctx.source
  const diagnostics: PackDiagnostic[] = []
  const decls: Decl[] = []
  let ti = 0
  for (const offset of offsets) {
    while (ti < tokens.length && tokens[ti].start < offset) ti++
    if (decls.length && offset < decls[decls.length - 1].end) continue
    const decl = parseDecl(ctx, tokens, ti, diagnostics)
    if (decl) decls.push(decl)
  }
  if (!decls.length) return
  const facts = factsOf(ctx)
  const data = facts.declared.has("Data") ? ctx.prelude.use(PRELUDE, "Data") : "Data"
  const allocated = new Set<string>()
  const definitionName = (name: string): string => {
    const base = `$${name}$Definition`
    let candidate = base
    for (let i = 2; facts.declared.has(candidate) || allocated.has(candidate); i++) candidate = `${base}$${i}`
    allocated.add(candidate)
    return candidate
  }
  const nongeneric = new Map<string, number>()
  for (const d of decls) if (!d.typeParams?.length) nongeneric.set(d.name.text, (nongeneric.get(d.name.text) ?? 0) + 1)
  const report = (start: number, end: number, code: number, message: string): void => { diagnostics.push({ start, length: end - start, code, message }) }
  const { replace, insert } = ctx.edit

  for (const d of decls) {
    const name = d.name.text, params = d.typeParams ?? []
    if (d.declared) report(d.keyword.start, d.keyword.end, 1607, AMBIENT_MESSAGE)
    replace(d.keyword.start, d.keyword.end, "type")
    params.forEach((p, i) => {
      if (i === GENERIC_NAMES.length) report(p.start, p.end, 2801, `data ${name} has ${params.length} type parameters, and Data.TaggedEnum.WithGenerics passes at most four.`)
      if (p.constraint) report(p.constraint[0], p.constraint[1], 2126, `${p.name} cannot have a constraint: Data.TaggedEnum.WithGenerics passes a data type's type parameters unconstrained.`)
      if (p.default) report(p.default[0], p.default[1], 2803, `${p.name} cannot have a default in a data declaration. Write the default on a type alias, or write this declaration as its Effect TypeScript.`)
    })
    const prefix = (d.exported ? "export " : "") + (d.declared ? "declare " : "")
    const written = !params.length && nongeneric.get(name) === 1 && facts.written(d.keyword.start).get(name) === 1
    let companions = ""
    if (params.length) {
      const def = definitionName(name)
      const args = params.map((_, i) => i < GENERIC_NAMES.length ? `this["${GENERIC_NAMES[i]}"]` : "unknown").join(", ")
      companions += ` ${prefix}interface ${def} extends ${data}.TaggedEnum.WithGenerics<${Math.min(params.length, GENERIC_NAMES.length)}> { readonly taggedEnum: ${name}<${args}>; }`
      companions += d.declared ? ` ${prefix}const ${name}: ${data}.TaggedEnum.GenericConstructor<${def}>;`
        : ` ${prefix}const ${name}: ${data}.TaggedEnum.GenericConstructor<${def}> = ${data}.taggedEnum<${def}>();`
    } else if (!written) {
      companions += d.declared ? ` ${prefix}const ${name}: ${data}.TaggedEnum.Constructor<${name}>;` : ` ${prefix}const ${name} = ${data}.taggedEnum<${name}>();`
    }
    if (d.open < 0) {
      if (!d.declared && !facts.ambient(d.keyword.start)) {
        report(d.end, d.end, CodeMissingBody, "A data declaration needs a variant body. Write data Name { variants }, even when the body is empty.")
      }
      insert(d.end, ` = ${data}.TaggedEnum<{}>;${companions}`)
      continue
    }
    if (text.slice(d.head, d.open).trim() === "") replace(d.head, d.open, ` = ${data}.TaggedEnum<`)
    else insert(d.open, `${/[ \t\n\r]/.test(text[d.open - 1]) ? "= " : " = "}${data}.TaggedEnum<`)
    for (const v of d.variants) {
      const vname = v.name.text
      if (RESERVED_VARIANTS.includes(vname)) {
        report(v.name.start, v.name.end, 1602, `${vname} cannot name a variant: Data.taggedEnum gives every data type its own ${vname}. Rename the variant and its references.`)
      }
      switch (v.payload.kind) {
        case "unit": insert(v.name.end, ": {}"); break
        case "paren":
          report(v.payload.start, v.payload.end, CodeVariant, `${vname} lists its payload in parentheses: a variant's payload is a field list in braces, ${vname} { x: number }.`)
          replace(v.name.end, v.payload.end, ": {}")
          break
        case "fields":
          insert(v.name.end, ":")
          for (const f of v.payload.fields) lowerField(ctx, f, report)
      }
    }
    const closing = d.end <= d.open + 1 || text[d.end - 1] !== "}" ? "}" : ""
    insert(d.end, `${closing}>;${companions}`)
  }
  diagnostics.sort((a, b) => a.start - b.start)
  for (const diagnostic of diagnostics) ctx.report(diagnostic)
}

/** A payload member: implicit readonly (written `mutable` opts out), and vibelangmapper's field checks. */
function lowerField(ctx: LowerContext, f: Field, report: (start: number, end: number, code: number, message: string) => void): void {
  const K = ctx.ts.SyntaxKind
  const property = f.kind === K.PropertySignature
  if (f.mutable) ctx.edit.replace(f.mutable[0], f.mutable[1], "")
  else if ((property || f.kind === K.IndexSignature) && !f.readonly) ctx.edit.insert(f.start, "readonly ")
  if (!property) {
    const line = ctx.source.slice(f.start, f.end).trim().split("\n")[0].replace(/[;, ]+$/, "")
    // An accessor's error range is its name (TypeScript's getErrorRangeForNode).
    const [start, end] = (f.kind === K.GetAccessor || f.kind === K.SetAccessor) && f.name ? [f.name.start, f.name.end] : [f.start, f.end]
    report(start, end, CodeVariant, `${line} is not a field: a variant holds only fields, each written name: Type or name?: Type.`)
  } else if (f.name && !f.typed) report(f.name.start, f.name.end, CodeVariant, `${f.name.text} has no type: write ${f.name.text}: Type.`)
  else if (f.name && f.mutable) report(f.name.start, f.name.end, CodeVariant, `${f.name.text} cannot be mutable: Data.TaggedEnum makes every field of a variant readonly.`)
  else if (f.name?.tag) report(f.name.start, f.name.end, 1601, "_tag cannot name a field: a variant's constructor sets _tag to the variant's name. Rename the field.")
}
