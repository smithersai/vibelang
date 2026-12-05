# Daily Gardening Prompt — `smithersai/vibelang`

Run a thorough, maintainer-grade daily gardening pass on `smithersai/vibelang`. Act as an owner of the repository: verify every claim against live code and tests, land small high-signal improvements cleanly on `main` via isolated `jj` workspaces (never touch default `@` or invoke `git` directly), and clearly flag blockers that need human judgment.

## 1. Dead Code, Stray Artifacts & Loose Ends
- Audit `packages/`, `typescript/tsc/internal/vibelang*`, `scripts/`, and `.smithers/` for dead scripts, unused fixtures, stray cache directories (like `/test-tmp/`), and orphaned test helpers.
- Ensure every test file under `packages/compiler/test/` and `packages/runtime/tests/` is registered in `packages/test-inventory.json` (preserving existing compiler shard `index % 4` partitions by appending new entries at the end!) and wired into `PACKAGE.ts` / `packages/PACKAGE.ts` so `scripts/package-test-inventory.test.mjs` and `scripts/test-runners.test.mjs` stay 100% green.
- Ensure all Go files under `typescript/tsc/internal/vibelang*` pass `gofmt -l`.

## 2. Unblocked Open Issues & Pull Requests
- Review open PRs and close superseded branches with exact landing commit SHAs; never approve or merge on behalf of a human maintainer unless unblocked and clean per repo policy.
- Track active work items:
  - **PR #716 (`feat/effect-static-checks`)**: Keep open until `effect_checks.go` is split `<= 500` lines for Uphill and `--fix` is removed per pre-1.0 policy.
  - **Issue #692 (`$matchCache` performance)**: Monitor runtime fast-path benchmarks; flag compiler-level elision decisions for closed `data` / `schema data` types.
  - **Issue #5 (`vibelang-typescript` drop-in shim)** and **#464 / #466 / #471 / #476**: Advance small unblocked slices and track remaining architectural blockers.

## 3. Strict Docs, README, Wiki & Skill Parity
- Run `node docs/tools/docs-freshness.mjs --check`, `bun docs/tools/check-smithers-content.ts`, `node --test docs/tools/repo-content.test.mjs`, and `bun .smithers/scripts/wiki.ts --check` (0 broken wikilinks).
- Verify `packages/runtime/README.md`'s Public exports table matches the root module's value exports (`packages/runtime/tests/package.test.ts` + `docs/tools/bugbash4-docs.test.mjs`).
- Keep `packages/compiler/skills/vibelang/SKILL.md` under Uphill's `18 kB` ceiling (`skill-bytes`) and in sync with `docs/tools/skill-forms.ts` (including VIP-83 `brand` declarations when trimming prose).
- Sync `docs/wiki/` Obsidian notes (VIP counts, compiler acceptance counts, Go fuzz target counts, open roadmap issues) and `docs/tools/release-note-ledger.json` whenever user-facing APIs change.

## 4. Tests, Property Verification & Fuzzing
- Add high-value Go compiler regression cases, `fast-check` differential property tests in `packages/runtime`, and minimized fuzz seeds for any bug fixed.
- Keep `scripts/package-declaration.test.mjs`, `scripts/root-test-shards.test.mjs`, `bun .smithers/scripts/project-factory.ts --check`, and all 6 Uphill categories (`footprint`, `style`, `correctness`, `testing`, `documentation`, `factory`) passing with zero regressions.

## 5. Graduated Deterministic Smithers Cloud Crons
The following recurring checks have already graduated into deterministic Smithers Cloud workflows in `.smithers/workflows/` (registered in `.smithers/factory.json`):
- **`gardening`** (`5 8 * * *` America/Los_Angeles + manual): Daily gardening verification (prompt check, factory projection & wiki integrity, test-inventory/runner/freshness/gofmt gates, and Uphill Lighthouse audit).
- **`nightly-fuzz`** (`0 2 * * *` America/Los_Angeles + manual): Implements `#471` / `#476` — runs Go compiler fuzz seed corpus, bounded fuzz campaign, and race checks on Smithers Cloud.
- **`docs-lint`** (`50 5 * * *` America/Los_Angeles + manual): Runs `package-test-inventory`, `test-runners`, `package-declaration`, `docs-freshness --check`, `gofmt`, `wiki --check`, and Uphill audit.
- **`uphill`** (`0 6 * * *` America/Los_Angeles + manual): Daily Lighthouse backpressure audit report.

## 6. Report & Flag Blockers
End every gardening run with:
1. Exact pushed commit SHAs and verification results.
2. PRs/issues triaged or closed with evidence.
3. Major issues, architectural decisions, or secret/infra blockers clearly flagged for Will.
