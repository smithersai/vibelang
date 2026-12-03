# __LANG__

> **Warning:** VibeLang is v0. The language will change in major, breaking ways. It is not suitable for production use.

`__LANG__` is VibeLang plus one declaration form, `greet`, built with the VibeLang language kit. A `.__EXT__` file is a VibeLang module whose `greet` declarations the kit lowers, line for line, to typed constants, so compiler errors and stack traces point at the `.__EXT__` lines.

```__LANG__
greet Ada {
  who "Ada Lovelace"
}

greet Grace {
  who "Grace Hopper"
  tone formal
  times 2
}
```

`tone` is one of `warm`, `formal` or `brief` (default `warm`); `times` is at most 3 (rule `GR2001`).

## First steps

```sh
bun run build    # write generated/ from language.lang; commit generated/
bun run test     # the checks CI runs
```

`bun run build` writes `generated/`: the definition as JSON, the grammars, the editor files, the SKILL an agent reads, an explainer page and a playground. It also fills the `vibelang` field of `package.json`. Run it after every change to `language.lang` or `examples/`, and commit the result.

`bun run test` runs, in order:

```sh
vibe-lang build --check    # generated/ is current
vibe-lang check            # every .__EXT__ file lowers and type-checks, and the rules hold
vibe-lang test             # goldens in test/cases, then the recorded examples in test/replay
vibe-lang skill --check    # every block in the generated SKILL checks
vibe-lang health --write   # docs, corpus and registry field; writes generated/health.json
```

## Run and replay

```sh
vibe-lang run examples/hello.__EXT__                    # says each greeting through the Greeter service
vibe-lang replay examples/hello.__EXT__                 # the same, answered from test/replay/hello.replay.json
vibe-lang replay examples/hello.__EXT__ --record --live # records the Greeter calls again
```

`Greeter` is listed in `run { effects }` in `language.lang`, so its calls are recorded at the service boundary and replayed in tests: `vibe-lang test` replays every example that has a recording and compares its output with `test/replay/<name>.stdout.txt`. The scripted `Greeter` in `src/index.vibe` needs no network and no credentials.

## Files

| Path | What it is |
| --- | --- |
| `language.lang` | The definition, in the `.lang` DSL: forms, enums, rules, the run entry, the bin and the `file` binding |
| `src/index.vibe` | The runtime: the `Greeting` type, the `Greeter` service and `runProgram` |
| `examples/` | Real programs; goldens, the SKILL examples and recordings come from here |
| `corpus/` | Programs for `vibe-lang health`; the first line says `// corpus: ok` |
| `test/cases/` | Goldens, rewritten by `vibe-lang test --update` |
| `test/replay/` | Recorded service calls and the output they produced |
| `bin/__LANG__.mjs` | The language's own bin: the kit's commands under the name `__LANG__` |
| `generated/` | Written by `vibe-lang build`; never edit it by hand |

## Requirements

Node 22.22.3 (22.x) or Node 24.11.1 or later. The kit packages (`vibelang-lang-*`) are not on npm yet, so `bun install` works only against a linked VibeLang checkout, and replay needs a `vibelang-runtime` with `Test.recordService`.
