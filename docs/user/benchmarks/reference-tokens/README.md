# Reference token count

This count produces the table in [Thirty reference pairs](../../src/vibelang-features/117-token-counts.md#thirty-reference-pairs). It counts the tokens of the 30 reference pairs of `benchmark-30/v1`: for each task, one program in VibeLang and one in Effect TypeScript.

## Sources

The reference pairs are the `vibe` and `effectTs` strings of each task in `.smithers/evals/agent-evals/benchmark-30/`: `index.mjs` and the six files in `categories/`. Each category has five tasks. Every program is a complete file that exports `run`.

The project wrote both programs of every pair.

## Method

`pairs.mjs` encodes each program's exact text with the `o200k_base` encoding of js-tiktoken 1.0.21. The text includes imports, whitespace and the final newline. Nothing is removed, and special-token strings count as ordinary text. The count is offline and deterministic.

- A category's count is the sum over its five reference pairs.
- A saving is `1 - VibeLang / Effect TypeScript`, to one decimal place. The total saving divides the two totals. It is not the mean of the pair savings.
- The median is over the savings of the 30 reference pairs.
- Characters are UTF-16 code units. Every program is ASCII.

`results.json` records the tokenizer, both counts of every pair, the category and total sums, and the SHA-256 of each source file.

## Rerun

Install the tokenizer that `package.json` pins, then count:

```sh
npm install
node count.mjs
```

`count.mjs` prints the docs table and sentences. It exits 1 when `results.json` differs from the fresh count, and refuses any js-tiktoken version other than the pin. After a change to a reference program, run `node count.mjs --write` and paste the printed table and sentences into the docs page.

`bun test reference-tokens.test.mjs` in `docs/tools` counts the reference pairs again with that directory's own install of the tokenizer. It fails until `results.json` and the page match the count.

## Limits

- No model ran. The count says nothing about whether an agent finishes a task, how long it takes or what it costs.
- The count does not compile or run the programs. The suite's verifier, `.smithers/evals/agent-evals/benchmark-30/verify.mjs`, does that and needs a compiler build. Its README gives the steps.
- `o200k_base` is an OpenAI encoding. Other models' tokenizers give other counts. None is reported, because no offline tokenizer for them was verified.
- The [cheat-sheet pairs](../../src/vibelang-features/117-token-counts.md#effect-typescript-beside-vibelang) on the same page are a separate measurement with their own total. The two do not combine.
