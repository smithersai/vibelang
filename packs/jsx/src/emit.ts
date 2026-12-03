// The jsx pack's transformEmit hook (VIP-39, docs/plugins/jsx/vibex.md):
// Rewrites relative `.vibex` module specifiers in public declaration outputs to `.tsx` (matching `.tsx`
// twins, preserving compatibility sidecars `.d.vibex.ts`), and leaves `.jsx` / `.js` output untouched.
import type { EmitContext, EmitResult } from "vibelang-lang-mapper"

/** Rewrites relative `.vibex` specifiers in public `.d.ts` files to `.tsx` (leaving `.d.vibex.ts` sidecars alone). */
export function cleanVibexDeclarations(text: string, outputFileName = ""): string {
  if (/\.d\.vibex\.ts$/i.test(outputFileName)) return text
  return text.replace(/(["'])(\.{1,2}\/[^"'\n]*?)\.vibex\1/g, (_m, q: string, path: string) => `${q}${path}.tsx${q}`)
}

export function emit(ctx: EmitContext): EmitResult | undefined {
  if (ctx.kind !== "dts") return undefined
  const text = cleanVibexDeclarations(ctx.text, ctx.outputFileName)
  return text === ctx.text ? undefined : { text }
}
