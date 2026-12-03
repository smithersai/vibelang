// The jsx pack's lower hook (VIP-39, docs/plugins/jsx/vibex.md):
// `.vibex` is VibeLang lowered to a virtual `.tsx` file (`ScriptKindTSX` / `LanguageVariantJSX`).
// Every JSX production stays verbatim and verbatim-mapped; VibeLang forms inside `{...}` containers
// and type positions lower through the composed packs; `<` in expression position takes TypeScript's
// `.tsx` reading, and JX3901/JX3902 remain reserved (no custom JSX diagnostics are emitted).
import type { LowerContext } from "vibelang-lang-mapper"

/** Whether the active file projects as TSX (`.vibex` or `// @vibe` `.tsx`). */
export const isJsxVirtual = (ctx: LowerContext): boolean => ctx.file.virtualExtension === ".tsx"

export function lower(_ctx: LowerContext): void {
  // JSX syntax passes through verbatim to TypeScript's TSX parser/checker/emitter.
}
