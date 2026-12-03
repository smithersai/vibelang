# vibelang-tsgo

Stock TypeScript 7 (`tsgo`) built with [`patches/tsgo-contentmappers-ext.patch`](../../patches/tsgo-contentmappers-ext.patch), which adds `directive`, `checkFile`/`queryType` and `transformEmit` to `contentMappers`. See [scripts/tsgo](../../scripts/tsgo/README.md).

```js
import { tsgoPath } from "vibelang-tsgo"
const tsc = tsgoPath() // absolute path to the patched binary for this platform
```

`tsgoPath()` tries, in order: `$VIBELANG_TSGO`; the local build `native/tsgo-<platform>-<arch>` that `sh scripts/tsgo/build.sh` writes; the prebuilt package `vibelang-tsgo-<platform>-<arch>` (`tsgo` or `tsgo.exe` at its root; not published yet, add it under `optionalDependencies` when it is). It throws, naming every path tried, when none exists. `vibelang-tsgo` (the bin) runs that binary with its arguments.

## Tests

```sh
node --test test/tsgo-path.test.mjs test/proxy.test.mjs
sh ../../scripts/tsgo/build.sh && VIBELANG_TSGO_REQUIRE=1 node --test test/e2e.test.mjs
```

`test/e2e.test.mjs` runs `tsgo -p` on `test/fixture` with the existing Go mapper (`typescript/tsc/cmd/vibelang-mapper`) behind `test/mapper/proxy.mjs`, which adds `checkFile` (a replaced TS2322, a warning built from a reverse `queryType`) and `transformEmit` (a `.d.ts` rewrite). A `.vibe` file and a `// @vibe` `.ts` file use `|>`, so they parse only through the mapper. A stand-in prelude replaces `vibelang-ts-mapper/prelude` so the test needs no Effect install.
