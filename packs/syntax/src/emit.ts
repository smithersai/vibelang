// The syntax pack's transformEmit hook (docs/plugins/syntax/module-declarations.md):
// Preserves canonical injective inline-module specifiers (`./<basename>.<encoded>.js` / `.jsx`)
// in emitted JS and declaration outputs.
import type { EmitContext, EmitResult } from "vibelang-lang-mapper"
export { decodeIdentifier, encodeModuleName, moduleFileSuffix, moduleSpecifier } from "./module.ts"

/**
 * In `.vibex` files under `"jsx": "preserve"`, inline module bodies emit `.jsx` rather than `.js`;
 * rewrite `./<name>.vibex.<encoded>.js` specifiers in emitted `.jsx` accordingly.
 */
export function rewriteInlineModuleEmit(text: string, outputFileName: string, kind: "js" | "dts"): string {
  if (kind !== "js" || !outputFileName.endsWith(".jsx")) return text
  return text.replace(/(["'])(\.\/[^"'\n]*\.vibex\.[a-z0-9_-]+)\.js\1/g, (_m, q: string, stem: string) => `${q}${stem}.jsx${q}`)
}

export function emit(ctx: EmitContext): EmitResult | undefined {
  const text = rewriteInlineModuleEmit(ctx.text, ctx.outputFileName, ctx.kind)
  return text === ctx.text ? undefined : { text }
}
