// The forms resolver (vibelangmapper forms_resolve.go), from scope alone: how a callee is named (a table key, a
// function or service member this file declares, another file's export), the signatures it has, and the class of
// forms an argument position accepts, read from the forms table or from the types this file writes.
import type { ts } from "vibelang-lang-mapper"
import type { Projector } from "../projector.ts"
import { bangOf } from "../types.ts"
import { binding as lexicalBinding, typeBinding } from "../resolver.ts"
import {
  accepts, classAtPath, ClassEffectFn, ClassPlainFn, ClassProgram, formsTable, paramOf,
  type Class, type MethodReceiver, type Param, type PathStep, type Signature, type Table,
} from "./table.ts"
import { classMember, isServiceClass } from "./services.ts"

export type CalleeKind = "none" | "table" | "local" | "service" | "otherfile"
export interface Callee {
  kind: CalleeKind
  key: string
  canonical: string
  signatures: readonly Signature[]
}
const NONE: Callee = { kind: "none", key: "", canonical: "", signatures: [] }

/** Parentheses skipped (ast.SkipParentheses). */
export function skipParens(t: typeof ts, e: ts.Node): ts.Node {
  while (t.isParenthesizedExpression(e)) e = e.expression
  return e
}

/** a.b.c split into the identifier a and [b, c] (formsNameChain). */
export function nameChain(t: typeof ts, expr: ts.Node): { root: ts.Identifier; chain: string[] } | undefined {
  const chain: string[] = []
  let e = skipParens(t, expr)
  while (t.isPropertyAccessExpression(e)) {
    if (!t.isIdentifier(e.name)) return undefined
    chain.unshift(e.name.text)
    e = skipParens(t, e.expression)
  }
  return t.isIdentifier(e) ? { root: e, chain } : undefined
}

/** formsPropertyName: an identifier, string or numeric name. */
export function propertyName(t: typeof ts, member: ts.Node): string | undefined {
  const name = (member as ts.NamedDeclaration).name
  return name && (t.isIdentifier(name) || t.isStringLiteral(name) || t.isNumericLiteral(name)) ? name.text : undefined
}

export const isBoundary = (t: typeof ts, n: ts.Node): boolean => t.isFunctionLike(n) || t.isClassLike(n) || t.isClassStaticBlockDeclaration(n)

/** formsUnwrapType: parentheses and type operators dropped. */
export function unwrapType(t: typeof ts, node: ts.Node | undefined): ts.TypeNode | undefined {
  while (node) {
    if (t.isParenthesizedTypeNode(node) || t.isTypeOperatorNode(node)) node = node.type
    else return node as ts.TypeNode
  }
  return undefined
}

/** formsElementType: the element of an array, readonly array or iterable type. */
export function elementType(t: typeof ts, node: ts.Node | undefined): ts.TypeNode | undefined {
  const type = unwrapType(t, node)
  if (!type) return undefined
  if (t.isArrayTypeNode(type)) return type.elementType
  if (t.isTypeReferenceNode(type) && t.isIdentifier(type.typeName) && type.typeArguments?.length === 1 &&
    ["Array", "ReadonlyArray", "Iterable", "NonEmptyArray", "NonEmptyReadonlyArray"].includes(type.typeName.text)) return type.typeArguments[0]
  return undefined
}

/** The module specifier of the import that holds decl, or "". */
export function moduleOf(t: typeof ts, decl: ts.Node): string {
  for (let n: ts.Node | undefined = decl; n; n = n.parent) {
    if (t.isImportDeclaration(n)) return t.isStringLiteral(n.moduleSpecifier) ? n.moduleSpecifier.text : ""
  }
  return ""
}

/** formsCandidates: the signatures that take argc arguments, the one requiring the most first, then in order. */
export function candidates(sigs: readonly Signature[], argc: number): Signature[] {
  const out = sigs.filter(s => accepts(s, argc))
  for (let i = 1; i < out.length; i++) for (let j = i; j > 0 && out[j].min > out[j - 1].min; j--) [out[j], out[j - 1]] = [out[j - 1], out[j]]
  return out
}

/** formsDropSelf: D152 methods, without their self parameter. */
export function dropSelf(sigs: readonly Signature[]): Signature[] {
  return sigs.filter(s => !(s.max === 0 || s.rest && s.max === 1)).map(s => ({
    min: Math.max(s.min - 1, 0), max: s.max - 1, rest: s.rest, params: s.params.length > 1 ? s.params.slice(1) : [],
    dataFirst: false, dataLast: s.dataLast, self: false, result: "", runs: "",
  }))
}

export type Fit = "none" | "loose" | "ok"

export class Resolver {
  readonly p: Projector
  readonly t: typeof ts
  private tableValue: Table | undefined

  constructor(p: Projector) { this.p = p; this.t = p.t }

  get table(): Table { return this.tableValue ??= formsTable() }

  binding(id: ts.Node, name: string): ts.Node | undefined { return lexicalBinding(this.t, id, name) }

  /** The A!E!R contract a placeholder type stands for (the parser's reparsed qualified name with three arguments). */
  isContract(node: ts.Node | undefined): boolean { return bangOf(this.p, node) !== undefined }

  /** Callee: the call's callee as scope names it. */
  callee(call: ts.CallExpression): Callee {
    const named = nameChain(this.t, call.expression)
    if (!named) return NONE
    if (!named.chain.length && (named.root.text === "sync" || named.root.text === "callback") && !this.binding(named.root, named.root.text)) {
      const key = "vibelang-runtime#" + named.root.text
      return { kind: "table", key, canonical: key, signatures: [] }
    }
    return this.calleeOf(named.root, named.chain, 0)
  }

  calleeOf(root: ts.Identifier, chain: readonly string[], depth: number): Callee {
    const t = this.t, name = root.text
    const decl = this.binding(root, name)
    const tableKey = (prefix: string): Callee => {
      let key = prefix
      if (chain.length) key += (prefix.endsWith("#") ? "" : ".") + chain.join(".")
      return { kind: "table", key, canonical: this.table.canonical(key), signatures: [] }
    }
    const local = (key: string, signatures: Signature[]): Callee => ({ kind: "local", key, canonical: "", signatures })
    if (!decl) {
      if (["Control", "handle", "resume", "resumeWith", "abandon"].includes(name)) return NONE
      return tableKey("prelude#" + name)
    }
    const other = (spec: string): Callee | undefined => spec === "" || spec.startsWith(".") ? { kind: "otherfile", key: spec, canonical: "", signatures: [] } : undefined
    if (t.isImportSpecifier(decl)) {
      const spec = moduleOf(t, decl)
      return other(spec) ?? tableKey(spec + "#" + (decl.propertyName ? decl.propertyName.text : name))
    }
    if (t.isNamespaceImport(decl)) {
      const spec = moduleOf(t, decl)
      return other(spec) ?? (chain.length ? tableKey(spec + "#") : NONE)
    }
    if (t.isImportClause(decl)) {
      const spec = moduleOf(t, decl)
      return other(spec) ?? tableKey(spec + "#default")
    }
    if (t.isFunctionDeclaration(decl)) return chain.length ? NONE : local(name, this.functionSignatures(decl))
    if (t.isParameter(decl)) {
      const fnType = this.writtenFunctionType(decl.type)
      return fnType && !chain.length ? local(name, [this.writtenSignature(fnType.parameters, fnType.type)]) : NONE
    }
    if (t.isVariableDeclaration(decl)) {
      const init = decl.initializer && skipParens(t, decl.initializer)
      if (decl.type && !chain.length && t.isFunctionTypeNode(decl.type)) return local(name, [this.writtenSignature(decl.type.parameters, decl.type.type)])
      if (!init) return NONE
      if (t.isArrowFunction(init) || t.isFunctionExpression(init)) return chain.length ? NONE : local(name, [this.writtenSignature(init.parameters, init.type)])
      if (t.isNewExpression(init) && chain.length === 1) {
        const ctor = skipParens(t, init.expression)
        if (t.isIdentifier(ctor)) {
          const cls = this.binding(ctor, ctor.text)
          if (cls && t.isClassDeclaration(cls)) {
            const m = classMember(this, cls, chain[0])
            if (m && t.isMethodDeclaration(m)) return local(name + "." + chain[0], [this.writtenSignature(m.parameters, m.type)])
          }
        }
      }
      if (depth < 4 && decl.parent && t.isVariableDeclarationList(decl.parent) && decl.parent.flags & t.NodeFlags.Const) {
        const next = nameChain(t, init)
        if (next) return this.calleeOf(next.root, [...next.chain, ...chain], depth + 1)
      }
      return NONE
    }
    if (t.isClassDeclaration(decl) && chain.length === 1 && isServiceClass(this, decl)) {
      const m = classMember(this, decl, chain[0])
      const service = (s: Signature): Callee => ({ kind: "service", key: name + "." + chain[0], canonical: "", signatures: [s] })
      if (m && (t.isMethodDeclaration(m) || t.isMethodSignature(m))) return service(this.writtenSignature(m.parameters, m.type))
      if (m && (t.isPropertyDeclaration(m) || t.isPropertySignature(m)) && m.type && t.isFunctionTypeNode(m.type)) {
        return service(this.writtenSignature(m.type.parameters, m.type.type))
      }
    }
    return NONE
  }

  /** returnsEffect: a table function whose candidates all return an Effect, a service member, or a local Effect function. */
  returnsEffect(call: ts.CallExpression): boolean {
    const t = this.t
    const c = this.callee(call)
    if (c.kind === "table") {
      const found = this.table.lookup(c.key)
      const cands = candidates(found?.sigs ?? [], call.arguments.length)
      return !!found && cands.length > 0 && cands.every(s => s.result === "effect/Effect")
    }
    if (c.kind === "service") return true
    if (c.kind !== "local") return false
    const named = nameChain(t, call.expression)
    if (!named) return false
    const d = this.binding(named.root, named.root.text)
    if (d && t.isParameter(d)) {
      const fnType = this.writtenFunctionType(d.type)
      if (fnType) return this.isEffectTypeNode(fnType.type, 0)
    }
    if (!d || !t.isFunctionDeclaration(d)) return false
    return !d.type || this.isEffectTypeNode(d.type, 0)
  }

  /** The written signatures of a function this file declares: its overloads, else the implementation. */
  functionSignatures(decl: ts.FunctionDeclaration): Signature[] {
    const t = this.t, name = decl.name!.text
    const scope = decl.parent
    const statements: readonly ts.Node[] = t.isSourceFile(scope) || t.isBlock(scope) ? scope.statements : [decl]
    const overloads: Signature[] = [], impls: Signature[] = []
    for (const s of statements) {
      if (!t.isFunctionDeclaration(s) || s.name?.text !== name) continue
      ;(s.body ? impls : overloads).push(this.writtenSignature(s.parameters, s.type))
    }
    return overloads.length ? overloads : impls
  }

  writtenSignature(params: readonly ts.ParameterDeclaration[], returnType: ts.TypeNode | undefined): Signature {
    const t = this.t
    let min = 0, rest = false, required = true
    const out: Param[] = []
    for (const p of params) {
      if (p.dotDotDotToken) { rest = true; required = false }
      if (p.questionToken || p.initializer) required = false
      if (required) min++
      out.push(this.paramOfType(p.type, rest))
    }
    const dataFirst = params.length > 0 && this.isEffectTypeNode(params[0].type, 0)
    const dataLast = !!returnType && t.isFunctionTypeNode(returnType) && returnType.parameters.length > 0 && this.isEffectTypeNode(returnType.parameters[0].type, 0)
    return { min, max: params.length, rest, params: out, dataFirst, dataLast, self: false, result: "", runs: "" }
  }

  paramOfType(type: ts.TypeNode | undefined, rest: boolean): Param {
    const t = this.t
    if (!type) return { top: 0, elem: 0, anyProp: 0 }
    if (rest) type = elementType(t, type) ?? type
    let elem = 0, anyProp = 0
    const props = new Map<string, Class>()
    const element = elementType(t, unwrapType(t, type))
    if (element) elem = this.classOfType(element, 0)
    const lit = this.typeLiteral(type, 0)
    for (const m of lit?.members ?? []) {
      const name = propertyName(t, m)
      if (t.isPropertySignature(m)) {
        const c = this.classOfType(m.type, 0)
        if (name !== undefined && c) props.set(name, c)
      } else if (t.isMethodSignature(m)) {
        if (name !== undefined) props.set(name, this.callbackClass(m.type))
      } else if (t.isIndexSignatureDeclaration(m)) anyProp = this.classOfType(m.type, 0)
    }
    return { top: this.classOfType(type, 0), elem, props: props.size ? props : undefined, anyProp }
  }

  /** A written object type: a type literal, or a local alias or interface that is one. */
  typeLiteral(type: ts.Node | undefined, depth: number): ts.TypeLiteralNode | ts.InterfaceDeclaration | undefined {
    const t = this.t
    const u = unwrapType(t, type)
    if (!u || depth > 4) return undefined
    if (t.isTypeLiteralNode(u)) return u
    if (t.isTypeReferenceNode(u)) {
      const d = this.localType(u)
      if (d) return t.isInterfaceDeclaration(d) ? d : this.typeLiteral(d.type, depth + 1)
    }
    return undefined
  }

  /** A lexical, non-generic type alias or interface. */
  localType(ref: ts.TypeReferenceNode): ts.TypeAliasDeclaration | ts.InterfaceDeclaration | undefined {
    const t = this.t
    if (!t.isIdentifier(ref.typeName)) return undefined
    const d = typeBinding(t, ref.typeName, ref.typeName.text)
    return d && (t.isTypeAliasDeclaration(d) || t.isInterfaceDeclaration(d)) && !d.typeParameters?.length ? d : undefined
  }

  classOfType(type: ts.Node | undefined, depth: number): Class {
    const t = this.t
    const u = unwrapType(t, type)
    if (!u || depth > 4) return 0
    if (t.isUnionTypeNode(u)) return u.types.reduce((c, m) => c | this.classOfType(m, depth + 1), 0)
    if (t.isFunctionTypeNode(u)) return this.callbackClass(u.type)
    if (t.isTypeReferenceNode(u)) {
      if (this.isEffectTypeNode(u, depth)) return ClassProgram
      const d = this.localType(u)
      if (d && t.isTypeAliasDeclaration(d)) return this.classOfType(d.type, depth + 1)
    }
    return 0
  }

  /** A callback type: an Effect function (D12, D68), plain under a plain owner contract (D67), either with a union. */
  callbackClass(ret: ts.TypeNode | undefined): Class {
    const t = this.t
    for (let owner: ts.Node | undefined = ret; owner; owner = owner.parent) {
      if (t.isFunctionLike(owner) && (owner as ts.FunctionLikeDeclaration).body) {
        const annotation = owner.type
        if (annotation && !this.isEffectTypeNode(annotation, 0) && !this.isEffectTypeNode(ret, 0)) return ClassPlainFn
        break
      }
    }
    const u = unwrapType(t, ret)
    if (u && t.isUnionTypeNode(u) && u.types.some(m => this.isEffectTypeNode(m, 0))) return ClassEffectFn | ClassPlainFn
    return ClassEffectFn
  }

  /** A service member's class by its written result (D128). */
  memberClass(ret: ts.TypeNode | undefined): Class {
    const t = this.t
    const u = unwrapType(t, ret)
    if (!u || this.isEffectTypeNode(u, 0)) return ClassEffectFn
    if (t.isUnionTypeNode(u) && u.types.some(m => this.isEffectTypeNode(m, 0))) return ClassEffectFn | ClassPlainFn
    return ClassPlainFn
  }

  /** Effect's Effect: a contract, Effect.Effect<…> through effect, effect/Effect or the prelude, or the prelude's Effect. */
  isEffectTypeNode(type: ts.Node | undefined, depth: number): boolean {
    const t = this.t
    const u = unwrapType(t, type)
    if (!u || !t.isTypeReferenceNode(u)) return false
    if (this.isContract(u)) return true
    let name: ts.EntityName = u.typeName
    const parts: string[] = []
    while (t.isQualifiedName(name)) { parts.unshift(name.right.text); name = name.left }
    const root = name.text
    let decl = this.binding(name, root)
    if (!parts.length) {
      const local = typeBinding(t, name, root)
      if (local) {
        if (t.isTypeAliasDeclaration(local)) return root === "Effect" && depth < 4 && this.isEffectTypeNode(local.type, depth + 1)
        if (t.isInterfaceDeclaration(local) || t.isTypeParameterDeclaration(local) || t.isClassDeclaration(local) ||
          t.isEnumDeclaration(local) || t.isModuleDeclaration(local)) return false
        decl = local
      }
    }
    if (!decl) return parts.length ? this.canonicalIsEffect("prelude#" + root + "." + parts.join(".")) : root === "Effect"
    if (t.isImportSpecifier(decl)) {
      const imported = decl.propertyName ? decl.propertyName.text : root
      return this.canonicalIsEffect(moduleOf(t, decl) + "#" + imported + (parts.length ? "." + parts.join(".") : ""))
    }
    if (t.isNamespaceImport(decl) && parts.length) return this.canonicalIsEffect(moduleOf(t, decl) + "#" + parts.join("."))
    return false
  }

  canonicalIsEffect(key: string): boolean {
    if (key === "effect/Effect#Effect" || key === "effect#Effect.Effect" || key === "prelude#Effect.Effect") return true
    return this.table.canonical(key) === "effect/Effect#Effect"
  }

  /** A written function type, through local aliases. */
  writtenFunctionType(type: ts.TypeNode | undefined): ts.FunctionTypeNode | undefined {
    const t = this.t
    let u = unwrapType(t, type)
    for (let depth = 0; depth < 4 && u && t.isTypeReferenceNode(u); depth++) {
      const d = this.localType(u)
      if (!d || !t.isTypeAliasDeclaration(d)) break
      u = unwrapType(t, d.type)
    }
    return u && t.isFunctionTypeNode(u) ? u : undefined
  }

  signaturesOf(c: Callee): readonly Signature[] {
    if (c.kind === "table") return this.table.lookup(c.key)?.sigs ?? []
    return c.kind === "local" || c.kind === "service" ? c.signatures : []
  }

  /** formsShapeFit: the first candidate the written arguments do not rule out. */
  shapeFit(cands: readonly Signature[], args: readonly ts.Expression[]): { chosen?: Signature; fit: Fit; ambiguous: (arg: number, steps: readonly PathStep[]) => boolean } {
    if (!cands.length) return { fit: "none", ambiguous: () => false }
    let fits: readonly Signature[] = []
    for (const strict of [true, false]) {
      fits = cands.filter(s => this.argumentsFit(s, args, strict))
      if (fits.length) break
    }
    let fit: Fit = "ok"
    if (!fits.length) { fits = cands; fit = "loose" }
    const chosen = fits[0]
    return { chosen, fit, ambiguous: (arg, steps) => {
      const want = classAtPath(paramOf(chosen, arg), steps)
      return fits.slice(1).some(s => classAtPath(paramOf(s, arg), steps) !== want)
    } }
  }

  private argumentsFit(s: Signature, args: readonly ts.Expression[], strict: boolean): boolean {
    const t = this.t, K = t.SyntaxKind
    return args.every((arg, i) => {
      const top = paramOf(s, i).top
      const x = skipParens(t, arg)
      switch (x.kind) {
        case K.ArrowFunction: case K.FunctionExpression: return !(strict && top === 0)
        case K.StringLiteral: case K.NumericLiteral: case K.TemplateExpression: case K.NoSubstitutionTemplateLiteral:
        case K.ObjectLiteralExpression: case K.ArrayLiteralExpression:
          return !(top !== 0 && (top & ClassProgram) === 0)
      }
      return true
    })
  }

  /** The receivers whose method name x.name(…) may reach, and the module scope names for x. */
  receiversOf(call: ts.CallExpression, name: string): { receivers: readonly MethodReceiver[]; module: string } {
    const t = this.t
    const all = this.table.methodReceivers(name)
    const e = skipParens(t, call.expression)
    if (!t.isPropertyAccessExpression(e)) return { receivers: all, module: "" }
    const module = this.receiverModule(e.expression, 0)
    const mine = module ? all.filter(m => m.receiver === module) : []
    return mine.length ? { receivers: mine, module } : { receivers: all, module: "" }
  }

  /** The module of the method result name of receiver called with argc arguments, when the table records it. */
  methodResult(receiver: string, name: string, argc: number): string {
    for (const m of this.table.methodReceivers(name)) {
      if (m.receiver !== receiver) continue
      let result = ""
      for (const s of candidates(m.self ? dropSelf(m.sigs) : m.sigs, argc)) {
        if (s.result === "" || result !== "" && s.result !== result) return ""
        result = s.result
      }
      return result
    }
    return ""
  }

  /** The module of the data type x in x.name(…) has, from syntax, or "". */
  receiverModule(expr: ts.Node, depth: number): string {
    const t = this.t
    expr = skipParens(t, expr)
    if (depth > 3) return ""
    if (t.isArrayLiteralExpression(expr)) return "lib/Array"
    if (t.isNewExpression(expr)) {
      const ctor = skipParens(t, expr.expression)
      return t.isIdentifier(ctor) && !this.binding(ctor, ctor.text) && LIB_RECEIVERS.has(ctor.text) ? "lib/" + ctor.text : ""
    }
    if (t.isCallExpression(expr)) {
      const e = skipParens(t, expr.expression)
      if (t.isPropertyAccessExpression(e)) {
        const root = skipParens(t, e.expression)
        if (t.isIdentifier(root) && !this.binding(root, root.text)) {
          const key = root.text + "." + e.name.text
          if (key === "Array.from" || key === "Array.of") return "lib/Array"
          if (/^Promise\.(all|resolve|reject|race|allSettled|any)$/.test(key)) return "lib/Promise"
        }
        const receiver = this.receiverModule(e.expression, depth + 1)
        if (receiver) return this.methodResult(receiver, e.name.text, expr.arguments.length)
      }
      const c = this.callee(expr)
      if (c.kind !== "table") return ""
      const found = this.table.lookup(c.key)
      if (!found) return ""
      const runs = inFunction(t, expr)
      let module = ""
      for (const s of candidates(found.sigs, expr.arguments.length)) {
        const result = runs && s.result === "effect/Effect" ? s.runs : s.result
        if (result === "" || module !== "" && result !== module) return ""
        module = result
      }
      return module
    }
    const named = nameChain(t, expr)
    if (!named) return ""
    if (named.chain.length) {
      const c = this.calleeOf(named.root, named.chain, 0)
      return c.kind === "table" ? this.table.valueModule(c.key) : ""
    }
    const d = this.binding(named.root, named.root.text)
    if (!d) return this.table.valueModule("prelude#" + named.root.text)
    if (t.isParameter(d) || t.isVariableDeclaration(d)) {
      if (d.type) return this.typeModuleOf(d.type)
      if (t.isVariableDeclaration(d) && d.initializer) return this.receiverModule(d.initializer, depth + 1)
    } else if (t.isImportSpecifier(d)) {
      const c = this.calleeOf(named.root, [], 0)
      if (c.kind === "table") return this.table.valueModule(c.key)
    }
    return ""
  }

  /** The module a written type names as its own data type: Stream.Stream<A>, number[], ReadonlyArray<number>. */
  typeModuleOf(type: ts.TypeNode): string {
    const t = this.t
    if (t.isTypeOperatorNode(type)) {
      const inner = unwrapType(t, type)
      if (inner && t.isArrayTypeNode(inner)) return "lib/ReadonlyArray"
    }
    const u = unwrapType(t, type)
    if (u && t.isArrayTypeNode(u)) return "lib/Array"
    if (!u || !t.isTypeReferenceNode(u)) return ""
    const name = u.typeName
    if (t.isIdentifier(name)) return LIB_RECEIVERS.has(name.text) && !this.binding(name, name.text) ? "lib/" + name.text : ""
    if (!t.isIdentifier(name.left)) return ""
    const c = this.calleeOf(name.left, [name.right.text], 0)
    if (c.kind !== "table") return ""
    const hash = c.canonical.indexOf("#")
    if (hash < 0) return ""
    const module = c.canonical.slice(0, hash)
    return module.slice(module.lastIndexOf("/") + 1) === c.canonical.slice(hash + 1) ? module : ""
  }
}

const LIB_RECEIVERS = new Set(["Array", "ReadonlyArray", "Map", "ReadonlyMap", "Set", "ReadonlySet", "Promise"])

/** formsInFunction: node is inside a function body. */
export function inFunction(t: typeof ts, node: ts.Node): boolean {
  for (let n = node.parent; n; n = n.parent) if (t.isFunctionLike(n)) return true
  return false
}
