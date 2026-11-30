---
title: Automated Releases, Docs Deploy, and Trust Boundaries
tags: [process, release, docs, security, trust]
---

# Automated Releases, Docs Deploy, and Trust Boundaries

VibeLang uses a two-branch stacked trunk model (`vibe` and `main`) wired so that every green landing from Smithers Cloud onto GitHub `main` triggers releases and documentation publishing automatically without sacrificing security.

## Merge to Release Pipeline

```
  Smithers Cloud (changes: "land", mirror: "push")
              │
              ▼  Maintainer lands green commit on `main`
  GitHub `main` push event (.github/workflows/release.yml, decided by scripts/release/plan.mjs)
              │
              ├── npm did not answer with the latest version?
              │     └── Stop the run: nothing is published or deployed
              │
              ├── packages/compiler/package.json version ahead of npm latest (semver order)?
              │     ├── Build 6 native platform binaries (macOS, Linux, Windows arm64/x64)
              │     ├── Assemble 12 npm tarballs + VS Code VSIX (packed-hygiene verified)
              │     ├── Rehearse install against local registry (npm, Bun, pnpm, isolated)
              │     ├── Publish to npm with GitHub OIDC Sigstore provenance
              │     ├── Wait for npm CDN propagation (--prefer-online)
              │     ├── Deploy https://vibelang.sh (Cloudflare)
              │     ├── Verify live npm packages and live site
              │     ├── Record docs/tools/release-publication-snapshot.json
              │     └── Create GitHub Release v<version> & close Release issue
              │
              └── Any other push to `main`, whatever files it changed?
                    ├── Check out `main`'s tip, not the commit that triggered the run
                    ├── Stop if that tip carries a version npm does not serve
                    ├── Redeploy https://vibelang.sh and verify live pages
                    ├── Record docs/tools/release-publication-snapshot.json if a publish left it pending
                    └── Never create a GitHub Release or tag, and never close an issue
```

Rules the planner enforces, each covered by `scripts/release/plan.test.mjs`:

- **Publishing follows the version alone.** A run publishes only when its candidate is ahead of npm latest. A re-run of an older commit carries a version behind npm latest and publishes nothing, even if that version was never published.
- **Every push to `main` that does not publish deploys the site.** No path list and no commit range decide it.
- **Every manual dispatch on `main` deploys the site**, with or without `force_site_deploy`. Runs share one queue (`release-main`), where a new run replaces a pending one, so a dispatch may have replaced a pending push run and must deliver its pages. The input is kept so existing callers keep working.
- **The site always comes from `main`'s tip.** A late or re-run older run deploys the newest `main`, never a historical commit. A dispatch from any other branch or tag does not deploy the site.
- **A failed npm lookup stops the run.** No release is inferred and nothing deploys.
- **Only a publish creates a GitHub Release or closes a Release issue.** Both steps live in the `release` job alone. The `deploy-site` job makes no `gh` call, so a docs push, a dispatch, or a re-run of an older commit cannot tag `v<version>` at the commit that triggered it. If a publish fails after npm accepted the packages, a maintainer creates the missing GitHub Release by hand.

Not changed, and needing a maintainer decision to change: a dispatch from a branch other than `main` whose version is ahead of npm latest still enters the `release` job, which publishes and deploys from the triggering commit.

## Untrusted Execution vs. Trusted Sandboxes

We actively encourage external contributors and non-maintainers to run tests, compiler cases, Uphill Lighthouse audits, and local workflows freely. Trust boundaries ensure honest experimentation is effortless while preventing cache poisoning or gate bypass:

| Boundary | Non-Maintainer / External PR | Maintainer / Controlled Sandbox (`main`) |
| --- | --- | --- |
| Code execution | Local machine or isolated untrusted PR job (`secrets: false`) | Controlled Smithers Cloud sandbox or `main`-only CI |
| Shared cache (`build.smithers.sh`) | Read-only hits (`SMITHERS_CACHE_READ_TOKEN`, HTTP `403` on PUT) + `pr-<n>` namespace | Read + trunk publish (`SMITHERS_CACHE_WRITE_TOKEN` in `main`-only `cache-publish` env) |
| Protected paths | Flagged by `pr-triage` and `factory.json` `protectedPaths` | Maintainer-reviewed only |
| Person-only acts | Refused (`403 person_only` on MCP and API) | Human maintainer in person (`roninjin10`) |

## Related Notes

- [[Build-Graph-and-Cache]]
- [[Smithers-Cloud-Setup]]
- [[Backpressure-and-Uphill]]
- [[Agent-Workflow-Guide]]
- [[Mythical-History]]
