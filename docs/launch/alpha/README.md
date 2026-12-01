# Alpha launch copy

The copy for the Vibe alpha launch. Each file is published as written, by hand: the site build does not read this directory. `docs/tools/launch-claims.test.ts` runs the programs behind the claims and holds the wording to them.

| File | What it is |
| --- | --- |
| [announcement.md](announcement.md) | Launch post, about 600 words |
| [x-thread.md](x-thread.md) | Eight posts for X |
| [hn.md](hn.md) | Hacker News title and first comment |
| [github-release.md](github-release.md) | Body of the GitHub release |
| [one-pager.md](one-pager.md) | Investor one-pager |

## Where the numbers come from

Every number in these files was read from the repository with the command beside it.

| Number | Source |
| --- | --- |
| 4,220 acceptance cases, 1,716 of them negative | `ls -d typescript/vibelang/cases/*/tsconfig.json \| wc -l`, and `kinds.failing` in the output of `node docs/tools/trust-counts.mjs cases`: the cases whose source starts with `// expect: <codes>`. The `.fail` directory suffix is not the definition; see the [trust page](../../user/src/trust.md#acceptance-cases). |
| 921 fuzz targets | `grep -rh '^func Fuzz' typescript/tsc/internal/vibelangfuzz \| wc -l` |
| 74 VIP documents | `ls docs/design/vips/0*.md \| wc -l` |
| 151 guide pages | `find docs/user/src -name '*.md' \| wc -l`. It counts every page, with or without a code sample. |
| 974 guide code samples on 139 pages: 886 compile, 88 are fragments, 0 fail | The `Totals` line of `bun docs/tools/check-snippets.ts --root docs/user`, run 2026-12-01. A fragment names something the page doesn't define, so the checker doesn't count it as compiled. |
| Skill: 4,713 tokens | [Token counts](../../user/src/vibelang-features/117-token-counts.md), written by `bun docs/tools/token-counts.ts --write` |
| 6.7% fewer tokens across 47 cheat-sheet pairs, longer in 20 | The same page |
| 6,183, 4,688 and 4,019 tokens across 30 reference tasks | `docs/user/benchmarks/agent-syntax/results.json`, measured 2026-11-28, read with `jj file show -r alpha/syntax-ui@origin docs/user/benchmarks/agent-syntax/results.json`. The file is on the machine syntax branches (VIP-82), not on this one. Only the one-pager quotes it. |

The counts are sizes, not results: they say how many cases and targets exist, not that a given run passed. Link the trust page for results.

## When publishing

- The code samples start with `// experimental: builtins`. The snippet checker reads that line to turn on the opt-in. It is a comment, so a pasted sample compiles with or without it, once `tsconfig.json` has `"vibe": { "experimental": ["builtins"] }`.
- Four files link `https://vibelang.sh/trust`. The trust page comes from the `trust-page` branch: publish after the deployed site serves it. The home page links `/trust` too, so the site build fails its dead-link check until that page is in the tree.
- Crash recovery is claimed for `Experimental.Durable.layerSql` on a SQLite file. `packages/runtime/tests/experimental-durable-sql.test.ts` kills a process mid-run and resumes it there.
- Durable runs execute on Vibe's journaled engine, `Experimental.Durable`. No file says otherwise.
