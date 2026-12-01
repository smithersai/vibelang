import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

// The inventory of user documentation: one row per accepted VIP, with the
// page under docs/user/src that teaches it and a pattern that the page must
// hold, so a row cannot name a page that does not document the feature. A
// VIP that the index accepts and this table omits fails the first test.
const repo = join(import.meta.dir, "../..")
const features = "vibelang-features/"
export const inventory: Record<number, ReadonlyArray<readonly [page: string, holds: RegExp]>> = {
  1: [["getting-started/005-creating-effects.md", /effect function/], ["vibelang-features/115-cheat-sheet.md", /async function/]],
  2: [["code-style/068-do.md", /effect \{/], ["code-style/068-do.md", /do \{/]],
  3: [["getting-started/003-the-effect-type.md", /`A!E!R`|\w!\w+!\w+/]],
  4: [["error-management/014-expected-errors.md", /\bthrow new /]],
  5: [["getting-started/009-running-effects.md", /\btry \w/], ["vibelang-features/114-vibelang-for-effect-users.md", /\bawait\b/]],
  6: [["getting-started/008-importing-effect.md", /global/i]],
  7: [[`${features}116-match-and-is.md`, /\bmatch \(/]],
  9: [["requirements-management/025-services.md", /^service [A-Z]/m]],
  12: [["requirements-management/027-layers.md", /^\s*provide \w/m]],
  13: [["error-management/014-expected-errors.md", /^error [A-Z]/m]],
  14: [["getting-started/008-importing-effect.md", /without an import|in scope/i]],
  15: [["schema/086-getting-started.md", /^schema [A-Z]/m]],
  16: [["data-types/073-data.md", /^data [A-Z]/m]],
  17: [["concurrency/047-fibers.md", /\bfork \w/]],
  18: [["concurrency/007-basic-concurrency.md", /try\.all/], ["concurrency/007-basic-concurrency.md", /try\.race/]],
  19: [["concurrency/007-basic-concurrency.md", /for concurrent/]],
  20: [["stream/053-introduction.md", /for try/]],
  21: [[`${features}112-producers.md`, /effect function\*/]],
  22: [["concurrency/047-fibers.md", /uninterruptible/]],
  23: [["getting-started/011-building-pipelines.md", /\|>/]],
  26: [["getting-started/009-running-effects.md", /runPromise/]],
  27: [[`${features}115-cheat-sheet.md`, /@throws/]],
  28: [["data-types/073-data.md", /^data [A-Z]\w*</m]],
  29: [["error-management/024-yieldable-errors.md", /schema error/]],
  30: [["setup/vibelang-cli.md", /vibe\.config\.json/]],
  31: [[`${features}114-vibelang-for-effect-users.md`, /compiles to the Effect TypeScript you would write by hand/]],
  32: [["getting-started/004-installation.md", /tested on `4\.1\.6`/]],
  33: [["platform/platform-globals.md", /Experimental\./]],
  34: [["setup/vibelang-cli.md", /vibelang (check|fmt|run|test|lint)/]],
  38: [[`${features}imported-lint-diagnostics.md`, /lint/i]],
  39: [[`${features}133-vibex.md`, /\.vibex/]],
  40: [[`${features}132-module-declarations.md`, /^module \w/m]],
  41: [["error-management/014-expected-errors.md", /throw expression/i]],
  42: [[`${features}127-vibe-in-ts-files.md`, /\/\/ @vibe/]],
  43: [[`${features}121-proofs.md`, /vibelang prove/]],
  44: [[`${features}122-durable-workflows.md`, /^## Durable values$/m]],
  53: [["setup/alpha.md", /\*\*Vibe\*\* naming and `vibe` \/ `vibe-format` CLI commands/]],
  55: [[`${features}122-durable-workflows.md`, /^export workflow \w/m], [`${features}119-tasks-and-workflows.md`, /EK5506/]],
  56: [[`${features}122-durable-workflows.md`, /Experimental\.Human\.confirm/]],
  57: [[`${features}126-schema-services-and-workers.md`, /schema service/]],
  58: [[`${features}123-building-agents.md`, /Experimental\.Capability/]],
  59: [[`${features}123-building-agents.md`, /vibelang eval/]],
  60: [[`${features}122-durable-workflows.md`, /Experimental\.Durable\.layerSql/], [`${features}118-experimental-platform-apis.md`, /Experimental\.Durable/]],
  61: [[`${features}122-durable-workflows.md`, /Experimental\.Trigger\.cron/], [`${features}122-durable-workflows.md`, /Experimental\.WorkQueue\.make/]],
  62: [[`${features}123-building-agents.md`, /Experimental\.Model\./]],
  63: [[`${features}123-building-agents.md`, /Experimental\.Agent\.run/]],
  64: [[`${features}123-building-agents.md`, /Experimental\.Tools\./]],
  65: [[`${features}123-building-agents.md`, /Experimental\.McpClient\./]],
  66: [[`${features}123-building-agents.md`, /Experimental\.Memory\./]],
  67: [[`${features}129-sandboxes.md`, /Experimental\.Sandbox\./]],
  68: [[`${features}123-building-agents.md`, /Experimental\.Secrets\./]],
  69: [[`${features}123-building-agents.md`, /Experimental\.Eval\./], [`${features}123-building-agents.md`, /Experimental\.Scorer\./]],
  70: [[`${features}120-fuzzing.md`, /Experimental\.Fuzz\./]],
  71: [[`${features}130-testing-agentic-programs.md`, /Experimental\.Test\./]],
  72: [[`${features}128-observability.md`, /Experimental\.Otlp\./]],
  73: [[`${features}131-patterns-and-package-vibe.md`, /PACKAGE\.vibe/], [`${features}131-patterns-and-package-vibe.md`, /Experimental\.Patterns\./]],
  74: [[`${features}124-schema-data.md`, /^export schema data \w/m]],
  75: [[`${features}125-tagged-catch.md`, /catch \{\s*\n?\s*when/]],
  76: [["setup/effect-ui.md", /TSRX Typed JSX/], ["setup/effect-ui.md", /`@for \.\.\. @empty`/]],
  77: [[`${features}134-schema-brand-where.md`, /^export schema \w+ = brand string$/m], [`${features}134-schema-brand-where.md`, / where 1\.\.65535$/m]],
  78: [[`${features}135-api-declarations.md`, /^export api \w+ \{$/m]],
  79: [[`${features}136-defer.md`, /^\s+defer \(exit\) \{$/m]],
  80: [[`${features}typed-sql.md`, /^export schema database \w+/m]],
  81: [[`${features}native-ffi.md`, /^export foreign "c" from /m], [`${features}native-ffi.md`, /with \{ type: "ffi" \}/]],
  82: [[`${features}machine-mode.md`, /vibe convert --to=machine/]]
}

const accepted = () =>
  [...readFileSync(join(repo, "docs/design/vips/README.md"), "utf8").matchAll(/^\| \[(\d+)\]\([^)]+\) \| .* \| accepted /gm)].map(row => Number(row[1]))

test("every VIP that the index accepts has a row, and no row names a VIP that it does not accept", () => {
  expect(accepted().length).toBeGreaterThan(50)
  expect(Object.keys(inventory).map(Number)).toEqual(accepted())
})

test("each row's page exists and holds the feature that the VIP defines", () => {
  const missing: string[] = []
  for (const [vip, rows] of Object.entries(inventory)) {
    for (const [page, holds] of rows) {
      const file = join(repo, "docs/user/src", page)
      if (!existsSync(file)) missing.push(`VIP-${vip}: ${page} does not exist`)
      else if (!holds.test(readFileSync(file, "utf8"))) missing.push(`VIP-${vip}: ${page} does not hold ${holds}`)
    }
  }
  expect(missing).toEqual([])
})
