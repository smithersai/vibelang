---
title: Build Graph and Shared Object Store
tags: [architecture, build-graph, cache, object-store, security]
---

# Build graph and shared cache

The private `vibelang-repository-tools` package supplies Smithers for this repository. The active graph is declared in `.smithers/WORKSPACE.ts`, `PACKAGE.ts`, `packages/PACKAGE.ts`, and `.smithers/PACKAGE.ts`.

| Target | Check |
| --- | --- |
| `//packages:compiler-test` | TypeScript compiler, editor service, and Node runtime |
| `//packages:starter-test` | TypeScript starter |
| `//:packed-install` | Pack and install the starter and compiler in a fresh consumer |
| `//:docs-check` | Build and inspect the published documentation pages locally |
| `//:core-suite` | Compiler, starter, and documentation checks |
| `//.smithers:factory-suite` | Maintainer projections, wiki integrity, audit renderer and authentication tests |

The earlier Go compiler's build graph and benchmarks are on the [0.0.x maintenance branch](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x).

## Shared Smithers Cloud Object Store

`.smithers/WORKSPACE.ts` connects local and CI builds to the shared Smithers Cloud object store at `https://build.smithers.sh`:

```ts
cache: S.Cache({
  directory: ".flows",
  remote: S.RemoteCache.make({
    endpoint: "https://build.smithers.sh",
    read: S.Secret("SMITHERS_CACHE_READ_TOKEN"),
    write: S.Secret("SMITHERS_CACHE_WRITE_TOKEN")
  })
})
```

Every host tool binary (`go`, `gofmt`, `node`, `bun`, `jj`, `pnpm`, etc.) enters the cryptographic digest of every target that invokes it. Unchanged targets replay from `.flows/cache` or `https://build.smithers.sh` in milliseconds.

## Cache Trust Model (Zero Cache Poisoning)

```
  Untrusted Contributor / Fork PR               Trusted Maintainer / Main Sandbox
  ───────────────────────────────               ─────────────────────────────────
  Holds: SMITHERS_CACHE_READ_TOKEN              Holds: SMITHERS_CACHE_WRITE_TOKEN
         (or anonymous local-only)                     (main-only `cache-publish` env)
  Namespace: pr-<number>                        Namespace: trunk (bare key)
  GET /ac/<key>  -> 200 HIT / 404 MISS          GET /ac/<key>  -> 200 HIT / 404 MISS
  PUT /ac/<key>  -> 403 FORBIDDEN (server!)     PUT /ac/<key>  -> 201 PUBLISHED
```

Two layers protect the shared object store:

1. **Server-enforced authorization**: `https://build.smithers.sh` classifies every bearer token as `read` or `write` and rejects `PUT` and `DELETE` on read tokens with HTTP `403` before reading the request body.
2. **Environment isolation**: `SMITHERS_CACHE_WRITE_TOKEN` is stored exclusively inside the GitHub `cache-publish` deployment environment restricted strictly to branch `main`. Pull request workflows never receive write credentials and never use `pull_request_target`.

## Common Incremental Commands

- `smthrs info`: inspect workspace and remote object store
- `smthrs ci //.smithers:factory-check`: verify `factory.json` and `home.json` match `.smithers/FACTORY.ts`
- `smthrs ci //:e2e`: build compiler, scaffold starter app, build, run, and test
- `smthrs test //packages:compiler-test`: exercise the TypeScript frontend and language server
- `smthrs ci //:docs-check`: verify generated docs, lint codes, release history, and leak guards

## Related Notes

- [[Smithers-Cloud-Setup]]
- [[Backpressure-and-Uphill]]
- [[Release-and-Security]]
- [[Overview]]
