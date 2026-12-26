# Token comparison

This example compares one program written in VibeLang (`users.vibe`) and in Effect 4 TypeScript (`users.ts`). The token counts measure the two source files, including their imports and runners.

| File | Tokens |
| --- | --- |
| `users.vibe` | 136 |
| `users.ts` | 202 |

VibeLang uses 32.7% fewer tokens: `(202 − 136) / 202`, rounded to one decimal place. `counts.json` records the result.

## Reproduce

From `.smithers/token-compare/`, install the locked dependencies and count
the files. The counting step runs offline and needs no compiler.

```sh
npm ci --ignore-scripts --workspaces=false
node count.mjs
```

Compare the output with [counts.json](counts.json). Expect 136 tokens for
`users.vibe` and 202 for `users.ts`.

## Historical execution check

`verify.mjs` needs a checkout containing the legacy
`packages/compiler/native/vibelang` binary and `packages/runtime`.
The current TypeScript compiler setup does not supply those paths. With a
compatible historical build, point `VIBELANG_CHECKOUT` at its root and run
`node verify.mjs`. The script checks that both programs print `Ada Guest`.
The TypeScript comparison uses the versions in `package-lock.json`, currently
Effect 4.2.1 and TypeScript 6.0.3.

`count.mjs` encodes each complete file with the `o200k_base` encoding bundled in `js-tiktoken` 1.0.21, offline. The repository's docs footers use the same tokenizer.

## Method

- The counts cover the exact files, including imports, whitespace, the final newline and each program's runner. Effect's functions and modules are in scope in VibeLang, so `users.vibe` has no imports. Each file runs `main` itself: `runPromise(main())` and `Effect.runPromise(main)`.
- Both programs provide the same layer, run the same two lookups concurrently, recover the missing user and log the same values. The TypeScript uses inference, one service lookup, a generator and standard combinators, with no extra annotations.
- The program adapts `examples/react-vite/src/users.vibe` and the idioms in [VibeLang for Effect users](https://vibelang.sh/vibelang-features/114-vibelang-for-effect-users).

## Limits

- It is one small program, not a corpus benchmark, and says nothing about runtime performance.
- `o200k_base` is an OpenAI encoding. Other models' tokenizers give other counts; none is reported here because no offline tokenizer for them was verified.
