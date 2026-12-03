# Patched tsgo

VibeLang runs on stock TypeScript 7 (`microsoft/TypeScript`, the Go compiler under `tsc/`) plus one patch, [`patches/tsgo-contentmappers-ext.patch`](../../patches/tsgo-contentmappers-ext.patch). The patch extends stock `contentMappers` and contains no VibeLang code:

- `directive`: a mapper registered for `.ts`/`.js` extensions only takes files whose leading comment or prologue matches (`// @vibe`).
- `checkFile` (manifest capability `check`): after checking a mapped file, the host sends its diagnostics in original coordinates plus `projectFileNames`; the mapper adds diagnostics or replaces them (`category`, `fixes`) and may call back `queryType` (type, symbol, call signature, assignability) while the request is open. A symbol or call-signature answer carries its declarations: file, span, kind, text, attached JSDoc, and whether the file is a declaration file, a default library or found in node_modules.
- `transformEmit` (capability `emit`): the host passes each emitted `.js`/`.d.ts` (and its map) of a mapped file through the mapper before writing it.

## Build

```sh
sh scripts/tsgo/build.sh            # fetch, patch, build packages/tsgo/native/tsgo-<platform>-<arch>
sh scripts/tsgo/build.sh --check    # only verify that the patch applies to the pinned commit
sh scripts/tsgo/build.sh --force    # rebuild even when the stamp says the binary is current
sh scripts/tsgo/build.sh --print-path
```

The pinned commit is `TSGO_SHA` in `build.sh` (the same commit `typescript/VIBELANG.md` records for the fork). The script fetches it shallowly into `.cache/typescript-go` (gitignored, without `tsc/testdata`), resets that checkout to the commit on every run, applies the patch with `git apply --directory=tsc`, and runs `go build -trimpath ./cmd/tsc`. `TSGO_CACHE` and `TSGO_OUT` override the two paths. `packages/tsgo` (`vibelang-tsgo`, `tsgoPath()`) resolves the result.

## Changing the patch

Edit the files in `.cache/typescript-go/tsc` after `build.sh` has applied the patch, then regenerate it from the checkout:

```sh
git -C .cache/typescript-go add -A -N tsc
git -C .cache/typescript-go diff --relative=tsc > patches/tsgo-contentmappers-ext.patch
sh scripts/tsgo/build.sh --check
(cd .cache/typescript-go/tsc && go vet ./internal/contentmapper/ ./internal/compiler/ && go test -p 4 ./internal/contentmapper/ ./internal/outputpaths/ && go test ./internal/tsoptions/ -run "ContentMapper|ParsedOptions|Mapper")
```

Keep VibeLang names out of the patch. On an upstream bump, move `TSGO_SHA` and rebase the patch onto the new commit the same way.
