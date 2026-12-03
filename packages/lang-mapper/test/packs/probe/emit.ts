import type { EmitContext, EmitResult } from "vibelang-lang-mapper"

export function emit(ctx: EmitContext): EmitResult | undefined {
  if (ctx.kind !== "dts") return undefined
  return { text: `// transformEmit: ${ctx.outputFileName.split("/").at(-1)}\n${ctx.text}` }
}
