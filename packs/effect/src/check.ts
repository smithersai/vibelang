// The effect pack's checkFile hook: the type-aware rules that ran inside the Go checker, now over the lowered file
// after the host's type check (plugin-architecture plan, item 5). Each pass reads the virtual AST, asks the host
// for types through queryType, and reports in source coordinates:
//   rewrite.ts  host errors the lowering's helpers draw -> EK0102, EK0202, EK0502
//   throws.ts   throw tracking and foreign @throws contracts -> EK0401, EK0403
//   lint.ts     Effect's imported lint rules (EK38xx) and the Layer 1 static checks with fixes (EK4901-EK4906)
import type { CheckContext, CheckFileResult } from "vibelang-lang-mapper"
import { File } from "./code.ts"
import { lint } from "./lint.ts"
import { rewrite } from "./rewrite.ts"
import { throws } from "./throws.ts"

export async function check(ctx: CheckContext): Promise<CheckFileResult> {
  const f = new File(ctx)
  await Promise.all([rewrite(f), throws(f), lint(f)])
  f.diagnostics.sort((a, b) => a.start - b.start || a.code - b.code)
  return { diagnostics: f.diagnostics, replaceDiagnostics: [...f.replacements].map(([index, replacement]) => ({ index, replacement })) }
}
