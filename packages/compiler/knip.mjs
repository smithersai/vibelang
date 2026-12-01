// vibelang/knip: a Knip compiler for .vibe and .vibex files.
//
//   // knip.config.ts
//   import vibelang from "vibelang/knip"
//   export default { compilers: { vibe: vibelang, vibex: vibelang } }
//
// Knip reads what a compiler returns as a TypeScript module, for its imports
// and exports. This one returns a .vibe module's surface: each import and
// re-export as the file writes it, which is TypeScript syntax; a stub for
// each exported declaration under its name (an `error` is a class, a
// `schema` a constant, as in the compiler's ESTree), after the JSDoc written
// before it, whose tags Knip reads; each dynamic import of a
// literal path; each member a namespace import reads (`Users.find`), so Knip
// sees which of that module's exports are used; and vibelang-runtime, which
// the module's JavaScript imports. Bodies are left out: no
// TypeScript parser reads VibeLang's own forms. The compiler's ESTree
// (`vibelang --estree`) finds them, as for vibelang/eslint.
import { readFileSync, statSync } from "node:fs"
import { basename, dirname, resolve } from "node:path"
import { parseESTree } from "./eslint.mjs"

function isForwardingDeclarationText(text, specifier) {
  const quoted = `"${specifier}"`
  return text === `export * from ${quoted};\n` ||
    text === `export * from ${quoted};\nexport { default } from ${quoted};\n` ||
    text === `import vibe = require(${quoted});\nexport = vibe;\n`
}

// A VibeLang forwarding declaration (VIP-27): x.d.ts holding only the re-export
// of its native sidecar that the compiler writes, in one of its three forms.
// Any other x.d.ts is hand-written and keeps TypeScript's precedence in Knip.
function isNativeDeclaration(filePath, specifier) {
  try {
    return isForwardingDeclarationText(readFileSync(filePath, "utf8"), specifier)
  } catch {
    return false
  }
}

function isGeneratedForwardingDeclaration(text, filePath) {
  if (!filePath.endsWith(".d.ts") || /\.d\.[^./\\]+\.ts$/.test(filePath)) return false
  const stem = filePath.slice(0, -".d.ts".length)
  return [".vibe", ".vibex"].some((ext) =>
    statSync(stem + ext, { throwIfNoEntry: false })?.isFile() &&
    isForwardingDeclarationText(text, "./" + basename(stem) + ext))
}

// Knip's .js/.jsx aliases stop at built-in TypeScript extensions. Preserve
// their precedence (including hand-written .d.ts files) and redirect the
// analysis copy only when a native .vibe/.vibex source owns the stem.
function resolveNativeTypeSpecifier(specifier, filePath) {
  if (typeof specifier !== "string") return undefined
  const match = /^(\.{1,2}\/.*)\.(js|jsx)$/.exec(specifier)
  if (!match) return undefined
  const [, stem, ext] = match
  const dir = dirname(filePath)
  const exists = (suffix) => statSync(resolve(dir, stem + suffix), { throwIfNoEntry: false })?.isFile()
  if (ext === "jsx") {
    if ([".jsx", ".tsx"].some(exists)) return undefined
    return exists(".vibex") ? stem + ".vibex" : undefined
  }
  if ([".js", ".ts", ".tsx"].some(exists)) return undefined
  const nativeExt = [".vibe", ".vibex"].find(exists)
  if (!nativeExt) return undefined
  const dtsPath = resolve(dir, stem + ".d.ts")
  if (statSync(dtsPath, { throwIfNoEntry: false })?.isFile() &&
    !isNativeDeclaration(dtsPath, "./" + basename(stem) + nativeExt)) {
    return undefined
  }
  return stem + nativeExt
}

function isTypeOnlyModuleDeclaration(node) {
  if (!node?.source) return false
  if (node.type === "ImportDeclaration") {
    return node.importKind === "type" ||
      (Array.isArray(node.specifiers) && node.specifiers.length > 0 &&
        node.specifiers.every((specifier) => specifier.importKind === "type"))
  }
  if (node.type === "ExportAllDeclaration") {
    return node.exportKind === "type"
  }
  if (node.type === "ExportNamedDeclaration" && !node.declaration) {
    return node.exportKind === "type" ||
      (Array.isArray(node.specifiers) && node.specifiers.length > 0 &&
        node.specifiers.every((specifier) => specifier.exportKind === "type"))
  }
  return false
}

function rewriteTypeSpecifier(text, node, filePath) {
  const original = text.slice(...node.range)
  if (!isTypeOnlyModuleDeclaration(node)) return original
  const rewritten = resolveNativeTypeSpecifier(node.source?.value, filePath)
  if (!rewritten) return original
  return text.slice(node.range[0], node.source.range[0]) + JSON.stringify(rewritten) +
    text.slice(node.source.range[1], node.range[1])
}

/**
 * Returns the TypeScript module Knip reads for a .vibe file.
 *
 * @param {string} text The file's text.
 * @param {string} [path] Its path, for the compiler's messages.
 */
export function compile(text, path = "file.vibe") {
  const program = parseESTree(text, path)
  const source = (node) => text.slice(node.range[0], node.range[1])
  const lines = ['import "vibelang-runtime"']
  const namespaces = new Set()
  const imported = new Set()
  const imports = (body) => {
    for (const node of body) {
      if (node.type === "ImportDeclaration") {
        // An import from a module block (VIP-40) names a declaration of this file. TypeScript
        // has no such statement, and the block's own imports are read with its body below.
        if (node.source?.type !== "Identifier") lines.push(rewriteTypeSpecifier(text, node, path))
        for (const specifier of node.specifiers) {
          imported.add(specifier.local.name)
          if (specifier.type === "ImportNamespaceSpecifier") namespaces.add(specifier.local.name)
        }
      } else if (node.type === "VibeModuleDeclaration" && node.body) {
        // A module declaration's body is TypeScript with imports of its own (D283).
        imports(Array.isArray(node.body) ? node.body : node.body.body ?? [])
      }
    }
  }
  imports(program.body)
  // The JSDoc comments written before an export, between it and the statement
  // before it, as TypeScript attaches them: Knip reads their tags, such as
  // `/** @public */`, which keeps an export no other module imports. A comment
  // on the line where the statement before ends is that statement's.
  const comments = program.comments ?? []
  const docs = (node, after) => {
    const first = comments.find((c) =>
      c.type === "Block" && c.value.startsWith("*") &&
      c.range[0] >= after && c.range[1] <= node.range[0])
    if (!first) return ""
    const leading = text.slice(after, first.range[0])
    // A non-exported placeholder keeps a trailing comment trailing for
    // TypeScript while leaving Knip's own public-tag lookup unchanged.
    const previous = after > 0 && !/[\r\n\u2028\u2029]/.test(leading) ? "0;" + leading : ""
    return previous + text.slice(first.range[0], node.range[0])
  }
  program.body.forEach((node, i) => {
    const doc = docs(node, i ? program.body[i - 1].range[1] : 0)
    if (node.type === "ExportAllDeclaration" || (node.type === "ExportNamedDeclaration" && !node.declaration)) lines.push(doc + rewriteTypeSpecifier(text, node, path))
    // TypeScript gives a statement's JSDoc to its first declaration only.
    else if (node.type === "ExportNamedDeclaration") lines.push(...stubs(node.declaration, typeReads(node.declaration)).map((stub, i) => (i ? "" : doc) + stub))
    else if (node.type === "ExportDefaultDeclaration") {
      let value = node.declaration
      while (value?.type === "ParenthesizedExpression") value = value.expression
      // Keep aliases so Knip can associate default and named exports.
      lines.push(doc + (value?.type === "Identifier" ? source(node) : "export default 0"))
    }
  })
  const reads = new Set()
  // Knip reads this output as TypeScript, so preserve tag uses as value
  // expressions instead of making it parse VibeLang function bodies.
  const tag = (name) => name?.type === "JSXIdentifier" ? name.name
    : name?.type === "JSXMemberExpression" ? `${tag(name.object)}.${tag(name.property)}` : undefined
  visit(program, (node) => {
    if (node.type === "JSXOpeningElement") {
      const name = tag(node.name)
      const root = name?.split(".")[0]
      if (name && imported.has(root) && (name.includes(".") || !/^[a-z]/.test(name))) reads.add(name)
    } else if (node.type === "ImportExpression" && node.source?.type === "Literal" && typeof node.source.value === "string") reads.add(`import(${JSON.stringify(node.source.value)})`)
    else if (node.type === "MemberExpression" && node.object?.type === "Identifier" && namespaces.has(node.object.name)) {
      if (!node.computed && node.property?.type === "Identifier") reads.add(`${node.object.name}.${node.property.name}`)
      else if (node.computed) {
        // Keep static bracket keys in the form Knip reads in TypeScript.
        // An unknown key can read any export; a nonliteral key keeps Knip's
        // conservative namespace read without copying VibeLang syntax.
        const property = node.property
        if (property?.type === "Literal" && typeof property.value === "string") reads.add(`${node.object.name}[${JSON.stringify(property.value)}]`)
        else if (property?.type === "TemplateLiteral" && property.expressions.length === 0) reads.add(source(node))
        else reads.add(`${node.object.name}[void 0]`)
      }
    }
    else if ((node.type === "TSQualifiedName") && node.left?.type === "Identifier" && namespaces.has(node.left.name) && node.right?.type === "Identifier") reads.add(`${node.left.name}.${node.right.name}`)
  })
  for (const read of reads) lines.push(`${read}`)
  return lines.join("\n") + "\n"
}

// The stub export of a declaration: its names, without its body, and the
// types its signature reads (reads), which Knip counts as uses of the exports
// they name.
function stubs(declaration, reads) {
  const name = declaration.id?.name
  const types = reads.length ? `[${reads.join(", ")}]` : ""
  const value = types ? `0 as unknown as ${types}` : "0"
  switch (declaration.type) {
    case "VariableDeclaration": {
      // Knip applies a variable statement's tags to all its exported names.
      // Keep its bindings together so the JSDoc keeps that statement scope.
      const bindings = declaration.declarations.flatMap((d) => names(d.id))
      return bindings.length ? [`export const ${bindings.map((n) => `${n} = ${value}`).join(", ")}`] : []
    }
    case "FunctionDeclaration":
    case "TSDeclareFunction": return name ? [`export function ${name}(${types ? `..._: ${types}` : ""}) {}`] : []
    case "ClassDeclaration": return name ? [`export class ${name} {${types ? ` _?: ${types} ` : ""}}`] : []
    case "TSTypeAliasDeclaration": return [`export type ${name} = ${types || "unknown"}`]
    case "TSInterfaceDeclaration": return [`export interface ${name} {${types ? ` _?: ${types} ` : ""}}`]
    case "TSEnumDeclaration": return [`export enum ${name} {}`]
    case "TSModuleDeclaration": return declaration.id?.type === "Identifier" ? [`export namespace ${name} {}`] : []
    default: return name ? [`export const ${name} = ${value}`] : []
  }
}

// The types an exported declaration's signature reads, outside its function
// bodies: each name a type reference or a typeof query starts with, except
// the declaration's own type parameters. Knip counts such a read as a use of
// the export it names, and a read in a body as none, as for TypeScript:
// `export function read(input: typeof sample)` uses the export sample.
function typeReads(declaration) {
  const found = new Set()
  const parameters = new Set()
  const functions = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"])
  const root = (name) => {
    while (name?.type === "TSQualifiedName") name = name.left
    return name?.type === "Identifier" ? name.name : undefined
  }
  const walk = (node) => {
    if (Array.isArray(node)) {
      for (const item of node) if (item !== null && typeof item === "object") walk(item)
      return
    }
    if (node.type === "TSTypeParameter") parameters.add(typeof node.name === "string" ? node.name : node.name?.name)
    if (node.type === "TSTypeReference" && root(node.typeName)) found.add(root(node.typeName))
    if (node.type === "TSTypeQuery" && root(node.exprName)) found.add(`typeof ${root(node.exprName)}`)
    for (const [key, value] of Object.entries(node)) {
      if (key === "range" || key === "loc" || value === null || typeof value !== "object") continue
      if (key === "body" && functions.has(node.type)) continue
      walk(value)
    }
  }
  walk(declaration)
  return [...found].filter((read) => !parameters.has(read))
}

// The names a binding pattern declares.
function names(pattern) {
  if (!pattern) return []
  switch (pattern.type) {
    case "Identifier": return [pattern.name]
    case "ObjectPattern": return pattern.properties.flatMap((p) => names(p.type === "RestElement" ? p : p.value))
    case "ArrayPattern": return pattern.elements.flatMap(names)
    case "RestElement": return names(pattern.argument)
    case "AssignmentPattern": return names(pattern.left)
    default: return []
  }
}

function visit(node, see) {
  if (Array.isArray(node)) {
    for (const item of node) if (item !== null && typeof item === "object") visit(item, see)
    return
  }
  if (typeof node.type === "string") see(node)
  for (const [key, value] of Object.entries(node)) {
    if (key !== "range" && key !== "loc" && value !== null && typeof value === "object") visit(value, see)
  }
}

/**
 * Returns a TypeScript module for Knip with type-only relative .js/.jsx
 * imports and re-exports redirected to adjacent .vibe/.vibex sources when
 * no real JS/TS or hand-written .d.ts target exists.
 *
 * @param {string} text The file's text.
 * @param {string} [path] Its path, for resolving relative specifiers.
 */
export function compileTypeScript(text, path = "file.ts") {
  if (/\.d\.vibex?\.ts$/i.test(path) || isGeneratedForwardingDeclaration(text, path)) return ""
  if (/\.d\.(?:[^./\\]+\.)?[cm]?ts$/i.test(path) || !/\.(?:js|jsx)["']/.test(text)) return text
  const program = parseESTree(text, path)
  const replacements = []
  for (const node of program.body) {
    if (!isTypeOnlyModuleDeclaration(node)) continue
    const rewritten = resolveNativeTypeSpecifier(node.source?.value, path)
    if (rewritten) replacements.push([node.source.range[0], node.source.range[1], JSON.stringify(rewritten)])
  }
  if (replacements.length === 0) return text
  let out = text
  for (const [start, end, replacement] of replacements.sort((a, b) => b[0] - a[0])) {
    out = out.slice(0, start) + replacement + out.slice(end)
  }
  return out
}

/**
 * Ready-made Knip compilers map covering .vibe/.vibex modules and TypeScript
 * barrels that re-export or import types from .vibe/.vibex via .js/.jsx specifiers.
 */
export const compilers = {
  vibe: compile,
  vibex: compile,
  ts: compileTypeScript,
  tsx: compileTypeScript,
  mts: compileTypeScript,
  cts: compileTypeScript
}

export default compile
