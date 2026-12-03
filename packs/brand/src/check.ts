// The brand pack's checkFile hook (VIP-83): what the lowering cannot see from one file. BR8305, two `global brand`
// declarations of one name in the project; BR8301, `x is Name` on an imported nominal brand (its type is a bare
// Brand.Constructor); BR8306, a composed brand over an imported operand that is not a brand, in place of the host's
// error on the lowering's `Operand.brand`.
import { readFileSync } from "node:fs"
import type ts from "typescript"
import type { CheckContext, CheckFileDiagnostic, CheckFileResult } from "vibelang-lang-mapper"

const GLOBAL = /^[ \t]*(?:export[ \t]+)?global[ \t]+brand[ \t]+([A-Za-z_$][\w$]*)/gm

function globals(text: string): Map<string, number> {
  const found = new Map<string, number>()
  for (const m of text.matchAll(GLOBAL)) found.set(m[1], m.index + m[0].length - m[1].length)
  return found
}

export async function check(ctx: CheckContext): Promise<CheckFileResult | undefined> {
  const diagnostics: CheckFileDiagnostic[] = []
  const own = globals(ctx.originalText)
  for (const other of own.size ? ctx.projectFileNames : []) {
    if (other === ctx.fileName || !/\.(vibe|vibex|ts|tsx)$/.test(other)) continue
    let text = ""
    try { text = readFileSync(other, "utf8") } catch { continue }
    for (const name of globals(text).keys()) {
      const at = own.get(name)
      if (at === undefined) continue
      own.delete(name)
      diagnostics.push({ start: at, length: name.length, code: 8305,
        messageText: `Duplicate \`global brand\` \`${name}\`: another module in this program already declares a global brand with that name.` })
    }
  }
  const t = ctx.ts, file = ctx.virtual.ast
  const composed: { call: ts.CallExpression; name: string }[] = [], tests: ts.Identifier[] = []
  const visit = (n: ts.Node): void => {
    if (t.isCallExpression(n)) {
      const callee = n.expression.getText(file)
      const parent = n.parent
      if (callee === "Brand.all" && t.isVariableDeclaration(parent) && t.isIdentifier(parent.name)) composed.push({ call: n, name: parent.name.text.replace(/^__|_\d+$/g, "") })
      if (/^\$is(_\d+)?$/.test(callee) && n.arguments.length === 2 && t.isIdentifier(n.arguments[0])) tests.push(n.arguments[0])
    }
    t.forEachChild(n, visit)
  }
  if (/Brand\.all|\$is/.test(ctx.virtual.text)) visit(file)
  for (const matcher of tests) {
    const type = await ctx.queryType({ kind: "typeAtOffset", offset: matcher.getStart(file), originalOffset: false })
    if (!type.found || !/^(Brand\.)?Constructor</.test(type.typeString ?? "") || /\breadonly _tag:/.test(type.typeString ?? "")) continue
    const { start, end } = ctx.virtual.toOriginal(matcher.getStart(file), matcher.end)
    diagnostics.push({ start, length: end - start, code: 8301,
      messageText: `Nominal brand \`${matcher.text}\` has no runtime predicate and cannot be narrowed with \`is\`. Construct explicitly with \`${matcher.text}(x)\`.` })
  }
  const replaceDiagnostics = ctx.diagnostics.flatMap(d => {
    const owner = composed.find(c => d.virtualStart !== undefined && d.virtualStart >= c.call.arguments.pos && d.virtualStart < c.call.arguments.end)
    return owner ? [{ index: d.index, replacement: { start: d.start, length: d.length, code: 8306, messageText: `Composed brand \`${owner.name}\` requires brands over a common base type.` } }] : []
  })
  return { diagnostics, replaceDiagnostics }
}
