# Alpha launch copy

The public launch is on hold. This directory preserves copy for the 0.0.x compiler. Its feature and performance claims describe that release.


The copy for the Vibe alpha release. The launch post is a docs page, [docs/user/src/blog/vibe-alpha.md](../../user/src/blog/vibe-alpha.md), so the site publishes it at `https://vibelang.sh/blog/vibe-alpha`. Each file in this directory is published as written, by hand: the site build does not read it. `docs/tools/launch-claims.test.ts` runs the programs behind the claims and holds the wording to them.

| File | What it is |
| --- | --- |
| [blog/vibe-alpha.md](../../user/src/blog/vibe-alpha.md) | Launch post, at most 600 words of prose beside its code sample |
| [x-thread.md](x-thread.md) | Eight posts for X |
| [hn.md](hn.md) | Hacker News title and first comment |
| [github-release.md](github-release.md) | Body of the GitHub release |
| [one-pager.md](one-pager.md) | Investor one-pager |

## Where the numbers come from

Every number in these files is in this table, with the file or the command in this repository that produces it. `docs/tools/launch-claims.test.ts` recounts the first three rows and the skill's size on each run, and fails a launch file that quotes a figure this table doesn't hold.

| Number | Source |
| --- | --- |
| 4,255 acceptance cases, 1,769 of them negative | `ls -d typescript/vibelang/cases/*/ \| wc -l`, and `.fail` directories counted by `docs/tools/launch-claims.test.ts`; see the [trust page](../../user/src/trust.md#acceptance-cases) for how the harness classifies failing cases. |
| 954 fuzz targets | `grep -rh '^func Fuzz' typescript/tsc/internal/vibelangfuzz \| wc -l` |
| 76 VIP documents | `ls docs/design/vips/0*.md \| wc -l` |
| 974 guide code samples on 139 pages: 886 compile, 88 are fragments, 0 fail | The `Totals` line of `bun docs/tools/check-snippets.ts --root docs/user`, run 2026-12-01. The run takes about a minute, so the test does not repeat it: rerun it before publishing. The 139 are the pages that hold a checked sample, not every guide page. A fragment names something the page doesn't define, so the checker doesn't count it as compiled. |
| Skill: 5,148 tokens | [Token counts](../../user/src/vibelang-features/117-token-counts.md), written by `bun docs/tools/token-counts.ts --write` |
| 6.7% fewer tokens across 47 cheat-sheet pairs, longer in 20 | The first line under "Effect TypeScript beside VibeLang" on the same page |

The counts are sizes, not results: they say how many cases and targets exist, not that a given run passed. Link the trust page for results.

## When publishing

- The code samples start with `// experimental: builtins`. The snippet checker reads that line to turn on the opt-in. It is a comment, so a pasted sample compiles with or without it, once `tsconfig.json` has `"vibe": { "experimental": ["builtins"] }`.
- All five launch files link `https://vibelang.sh/trust`, the X thread in post 8. The trust page is published on `vibelang.sh` from `docs/user/src/trust.md`.
- Crash recovery is claimed for `Experimental.Durable.layerSql` on a SQLite file. The evidence is `packages/runtime/tests/experimental-durable-sql.test.ts`: on that SQLite-backed layer a child process ends itself with SIGKILL inside a step, and the next process finishes the run.
- Durable runs execute on Vibe's journaled engine, `Experimental.Durable`. No file says otherwise.
