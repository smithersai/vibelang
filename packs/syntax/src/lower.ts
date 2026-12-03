// The syntax pack's lower hook (docs/plugins/syntax):
//   - Inline `module name { ... }` declarations (VIP-40, SX4001-SX4009)
//   - Hack pipe operator `|>` with `%` topic binding (VIP-23, SX2301)
import type { LowerContext } from "vibelang-lang-mapper"
import { lowerModules } from "./module.ts"
import { lowerPipes } from "./pipe.ts"

export function lower(ctx: LowerContext): void {
  const excluded = lowerModules(ctx)
  lowerPipes(ctx, excluded)
}
