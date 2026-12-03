// Effect types and contracts (declarations.go effectType, project.go contractOf): `A!E!R` is
// `Effect.Effect<A, E, R>`; a function's return annotation decides whether its body is plain or an Effect.
import type { ts } from "vibelang-lang-mapper"
import { isBangPlaceholder, type BangType } from "./bang.ts"
import { effectQualifiedModules } from "./names.ts"
import { helperRef } from "./plan.ts"
import type { Projector } from "./projector.ts"
import { binding, moduleSpecifier, typeBinding, unwrapType } from "./resolver.ts"
import { skipTrivia } from "./source.ts"

export type ContractKind = "none" | "effect" | "infer" | "plain"

/** The `A!E!R` type a placeholder stands for. */
export function bangOf(p: Projector, node: ts.Node | undefined): BangType | undefined {
  if (!isBangPlaceholder(p.t, node)) return undefined
  return p.bangTypes.get(p.tokenStart(node))
}

export const isEffectType = (p: Projector, node: ts.Node | undefined): boolean => bangOf(p, node) !== undefined

/** The type arguments of an Effect type: an `A!E!R`'s slots (undefined for never), or a reference's arguments. */
export function effectSlots(p: Projector, node: ts.TypeNode): readonly (ts.TypeNode | undefined)[] {
  const bang = bangOf(p, node)
  if (bang) return [bang.result, bang.slots[0].node, bang.slots[1].node]
  return p.t.isTypeReferenceNode(node) ? node.typeArguments ?? [] : []
}

/** contractOf: what a function's return annotation makes of its body. */
export function contractOf(p: Projector, returnType: ts.TypeNode | undefined): ContractKind {
  if (!returnType) return "none"
  if (isEffectType(p, returnType) || isWrittenEffectReference(p, returnType)) {
    return effectSlots(p, returnType).some(slot => slot && p.t.isInferTypeNode(slot)) ? "infer" : "effect"
  }
  return "plain"
}

/** Effect<...> or Effect.Effect<...> written as a reference to the prelude's (or effect's) Effect type. */
export function isWrittenEffectReference(p: Projector, node: ts.Node): boolean {
  const t = p.t
  if (!t.isTypeReferenceNode(node)) return false
  const name = node.typeName
  if (t.isIdentifier(name)) {
    if (name.text !== "Effect") return false
    const decl = typeBinding(t, name, name.text)
    if (!decl) return true
    if (t.isImportSpecifier(decl)) {
      const imported = decl.propertyName ? decl.propertyName.text : name.text
      if (moduleSpecifier(t, decl) === "effect" && imported === "Effect") return true
    }
    if (t.isNamespaceImport(decl) && moduleSpecifier(t, decl) === "effect/Effect") return true
    return isEffectTypeNode(p, node, 0)
  }
  return name.right.text === "Effect" && t.isIdentifier(name.left) && name.left.text === "Effect" && isEffectTypeNode(p, node, 0)
}

/** Whether a written type names Effect's Effect type (Resolver.isEffectTypeNode, without the forms table's aliases). */
export function isEffectTypeNode(p: Projector, node: ts.TypeNode | undefined, depth: number): boolean {
  const t = p.t
  const type = unwrapType(t, node)
  if (!type || !t.isTypeReferenceNode(type)) return false
  if (isEffectType(p, type)) return true
  let name: ts.EntityName = type.typeName
  const parts: string[] = []
  while (t.isQualifiedName(name)) { parts.unshift(name.right.text); name = name.left }
  const root = name.text
  let decl = binding(t, name, root)
  if (!parts.length) {
    const local = typeBinding(t, name, root)
    if (local) {
      if (t.isTypeAliasDeclaration(local)) return root === "Effect" && depth < 4 && isEffectTypeNode(p, local.type, depth + 1)
      if (t.isInterfaceDeclaration(local) || t.isTypeParameterDeclaration(local) || t.isClassDeclaration(local) ||
        t.isEnumDeclaration(local) || t.isModuleDeclaration(local)) return false
      decl = local
    }
  }
  const canonical = (key: string): boolean => key === "effect/Effect#Effect" || key === "effect#Effect.Effect" || key === "prelude#Effect.Effect"
  if (!decl) return parts.length ? canonical("prelude#" + root + "." + parts.join(".")) : root === "Effect"
  if (t.isImportSpecifier(decl)) {
    const imported = decl.propertyName ? decl.propertyName.text : root
    return canonical(moduleSpecifier(t, decl) + "#" + imported + (parts.length ? "." + parts.join(".") : ""))
  }
  if (t.isNamespaceImport(decl) && parts.length) return canonical(moduleSpecifier(t, decl) + "#" + parts.join("."))
  return false
}

/**
 * effectType: `A!E!R` becomes `Effect.Effect<A, E, R>`; each ! a comma, an empty or omitted slot never, an infer
 * channel $Infer. With slotsOnly it writes the three slots alone, for $contract's type arguments.
 */
export function effectType(p: Projector, node: ts.TypeNode, slotsOnly: boolean): void {
  const t = p.t
  const bang = bangOf(p, node)
  if (slotsOnly && !bang) {
    const slots = (node as ts.TypeReferenceNode).typeArguments ?? []
    p.plan.replace(p.tokenStart(node), p.tokenStart(slots[0]), "")
    for (const slot of slots) {
      if (t.isInferTypeNode(slot)) p.plan.replace(p.tokenStart(slot), slot.end, helperRef("$Infer"))
      else p.visit(slot, {})
    }
    p.plan.replace(slots[slots.length - 1].end, node.end, ", never".repeat(Math.max(0, 3 - slots.length)))
    return
  }
  if (!bang) return
  const result = bang.result
  if (!slotsOnly) p.plan.insert(p.tokenStart(result), p.names.prelude("Effect") + ".Effect<")
  p.visit(result, {})
  let previousEnd = result.end
  for (const slot of bang.slots) {
    const at = skipTrivia(p.text, previousEnd)
    const hasBang = at < p.text.length && p.text[at] === "!"
    if (slot.node && hasBang) {
      p.plan.replace(at, at + 1, ", ")
      if (t.isInferTypeNode(slot.node)) p.plan.replace(p.tokenStart(slot.node), slot.node.end, helperRef("$Infer"))
      else p.visit(slot.node, {})
      previousEnd = slot.node.end
    } else if (!slot.node && hasBang && slot.bang === at) {
      p.plan.replace(at, at + 1, ", never")
      previousEnd = at + 1
    } else if (!slot.node) {
      p.plan.insert(previousEnd, ", never")
    } else {
      p.unprojected(slot.node)
      previousEnd = slot.node.end
    }
  }
  if (!slotsOnly) p.plan.insert(bang.end, ">")
}

/** Whether node is `Effect.<module>` (VIP-14) through the implicit prelude Effect. */
function isEffectQualifiedModule(p: Projector, node: ts.Node): ts.Identifier | undefined {
  const t = p.t
  let left: ts.Node, right: ts.Node
  if (t.isPropertyAccessExpression(node)) {
    if (node.questionDotToken) return undefined
    left = node.expression; right = node.name
  } else if (t.isQualifiedName(node)) {
    left = node.left; right = node.right
  } else return undefined
  if (t.isIdentifier(left) && left.text === "Effect" && !p.isSynthesizedNode(left) &&
    t.isIdentifier(right) && !p.isSynthesizedNode(right) && effectQualifiedModules.has(right.text) &&
    !p.names.declared.has("Effect") && !p.names.topLevel.has("Effect")) return right
  return undefined
}

/** The walk's type forms: Effect types, the prelude's Effect type behind an effect import, Effect.<module>. */
export function typeForms(p: Projector, node: ts.Node): boolean {
  const t = p.t
  if (isEffectType(p, node)) { effectType(p, node as ts.TypeNode, false); return true }
  if (t.isTypeReferenceNode(node) && t.isIdentifier(node.typeName) && p.names.shadowsPreludeType(node.typeName.text)) {
    const name = node.typeName
    p.plan.replace(p.tokenStart(name), name.end, p.names.prelude(name.text))
    p.visitList(node.typeArguments, {})
    return true
  }
  const mod = isEffectQualifiedModule(p, node)
  if (mod) {
    p.plan.replace(p.tokenStart(node), node.end, p.names.qualifiedModule(mod.text))
    return true
  }
  return false
}
