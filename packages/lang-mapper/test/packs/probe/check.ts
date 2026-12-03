import type { CheckContext, CheckFileResult } from "vibelang-lang-mapper"

export async function check(ctx: CheckContext): Promise<CheckFileResult> {
  const at = ctx.originalText.indexOf("twice ")
  const diagnostics: NonNullable<CheckFileResult["diagnostics"]>[number][] = []
  if (at >= 0) {
    const name = at + "twice ".length
    const type = await ctx.queryType({ kind: "typeAtOffset", offset: name })
    diagnostics.push({ start: name, length: 1, code: 9001, rule: "TwiceType",
      messageText: `twice: type ${type.found ? type.typeString : "unknown"} (${ctx.projectFileNames.length} project files)`,
      fixes: [{ description: "Spell it const", edits: [{ start: at, length: 5, newText: "const" }] }] })
  }
  const replaceDiagnostics = ctx.diagnostics.filter(d => d.code === 2322).map(d => ({ index: d.index,
    replacement: { start: d.start, length: d.length, code: 9002, rule: "TwiceReplaced", messageText: `checkFile replaced TS2322: ${d.messageText}` } }))
  return { diagnostics, replaceDiagnostics }
}
