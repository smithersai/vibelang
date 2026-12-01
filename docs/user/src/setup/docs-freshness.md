# Docs freshness

Every pull request runs one command that fails when these docs drift from the compiler, the packages or the language proposals. This page states exactly what that command checks and what it does not.

## The command

From the repository root, after building the compiler and runtime as [the docs tools README](https://github.com/smithersai/vibelang/blob/main/docs/tools/README.md) describes:

```sh
cd .smithers && bun run docs:check
```

The build graph runs the same command as `smthrs ci //:docs-check`, and the pull request check runs that target beside `//:e2e`, so a change that fails it does not merge. It takes about three minutes with a warm compiler, most of it compiling code blocks.

## What fails the check

| Drift | Check |
| --- | --- |
| A `vibe` or `ts` code block in these docs, the [specification](../../../design/src/000-intro.md) or the agent skill (`SKILL.md`) no longer compiles, or reports a diagnostic it does not declare | `docs/tools/check-snippets.ts` over `docs/user`, `docs/design/src` and `packages/compiler/skills/vibelang` |
| An accepted VIP that no page here cites, outside the release notes | `docs-freshness.mjs`, `vip-pages`; it also regenerates the [VIP-to-page table](https://github.com/smithersai/vibelang/blob/main/docs/design/generated/vip-user-pages.md) and fails when it is stale |
| A VIP missing from the [VIP index](https://vibelang.sh/vips), or listed with a status its own file does not record | `vip-pages`'s sibling, `vip-index` |
| An `EK` code the compiler declares with no row in Appendix B, the [diagnostic code map](../vibelang-features/diagnostic-code-map.md) or the [imported lint codes](../vibelang-features/imported-lint-diagnostics.md) | `diagnostic-codes` |
| A page that still prints a retired `EK` code, one only the code map's renumbering tables name | `retired-codes` |
| A command the `vibelang` executable accepts, or a key of the `vibe` and `vibelang` configuration objects, that no page shows | `cli-config` |
| A page that no longer matches the site, or a site page with no source | `docs/tools/check-site-sources.mjs` regenerates the site's pages and sidebars and compares them byte for byte |
| A page path in `SKILL.md` that no longer exists, or a `https://vibelang.sh/` link to a missing page | `skill-paths` and `site-urls` |
| An accepted VIP that the release notes, or a pending entry in `docs/user/changes`, never name | `release-notes` |
| A README `create vibelang` command with a flag the starter rejects, a `run` script its template lacks, or a path the `vibelang` package does not publish; Node versions that differ from the package's `engines` | `readme-install` |
| A broken relative link in the README, the contributor and maintainer guides, the specification, the VIPs or these docs | `relative-links` |
| A quoted VibeLang version (`VibeLang 0.0.N`, `vibelang@0.0.N`) that is not the compiler's own, or a stale count: accepted VIPs in a numbered range, Effect lint rules | `versions` and `counts` |

The `docs-freshness.mjs` checks live in `docs/tools/docs-freshness.mjs`. Each one, and the site and snippet checks, has a test that plants its drift and expects the failure: `docs/tools/docs-freshness.test.mjs` and `docs/tools/docs-freshness-generated.test.mjs`. `docs:check` also keeps its earlier checks: generated files, lint code tables, release-note structure, the token counts quoted in the agent files, and tracked-path hygiene.

A drift that a known change will fix may be listed in `docs/tools/docs-freshness-baseline.json` with the reason or owner. An entry that no longer occurs fails the check, so the list only shrinks.

## What is not checked

- Prose that describes a form is not compared with the compiler. Only code blocks compile, and only diagnostic codes are matched against the compiler's table.
- The inline forms in `SKILL.md`'s tables are not compiled; its fenced blocks are.
- Code blocks compile but do not run by default; `check-snippets.ts --run` also compares declared output.
- Install commands are not run against the npm registry. `//:e2e` installs the starter from the checkout on every pull request instead.
- Anchors after `#` in relative links, and links outside the repository other than `https://vibelang.sh/`, are not followed.
- The release notes must name each accepted VIP, but individual fixes are not matched to commits.
- Only the counts listed above are recomputed; other numbers in prose are not.
- TypeScript's own compiler options are TypeScript's documentation, not these docs.
