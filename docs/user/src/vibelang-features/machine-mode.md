# Human & machine syntax mode

VibeLang gives you **one language, one AST, and two lossless surface representations**:

- **Human representation** — standard readable `.vibe` formatted with your repository's `dprint` or Prettier config (`effect function`, `uninterruptible`, 2-space indentation, standard spacing).
- **Machine representation** — token-compact TypeScript-shaped `.vibe` (`ef` / `ef*`, `unint` / `intr`, 1-space indentation, single-line short blocks, and BPE-tight punctuation spacing) that parses to the **exact same AST** and compiles to **byte-identical `.d.vibe.ts` declarations** and JavaScript with the same behaviour. The emitted JavaScript is byte-identical for 25 of the 30 benchmark tasks; in the other 5 the single-line blocks of machine layout change line breaks, and in one of them a trailing comma, in the output. VIP-82 guarantee 3 asks for the same tokens once layout and trailing commas are set aside, which holds for all 30.

## Why machine mode stays close to human VibeLang

Our [benchmarks](benchmarks.md) across 30 verified Effect 4 programs and 342 live agent trials proved that alien expression syntaxes (indentation-only blocks or Lisp S-expressions) trigger up to **+412.5%** more hidden thinking tokens and cut small-model pass@1 from **90.9%** to **40.9%**.

By keeping TypeScript/Vibe expressions, braces, and single-token keywords (`error`, `service`, `schema`, `data`, `provide`, `try`, `catch`, `match`, `when`) untouched and compacting only multi-token heads and BPE-expensive whitespace, machine mode achieves:

| Representation | `o200k_base` (30 tasks) | `cl100k_base` (30 tasks) | Characters | vs. Human `.vibe` | vs. Effect 4 TS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Effect 4 TypeScript | 6,183 | 6,165 | 23,982 | `+31.9%` | baseline |
| Human VibeLang (`.vibe`) | 4,688 | 4,679 | 17,391 | baseline | `-24.2%` |
| **Machine VibeLang (`--indent=1`, default)** | **3,938** | **3,922** | **14,744** | **`-16.0%`** | **`-36.3%`** |
| **Machine VibeLang (`--indent=0`, flat)** | **3,808** | **3,793** | **14,238** | **`-18.8%`** | **`-38.4%`** |

Every number in this table is a field of `vip82MachineMode30Tasks` in `docs/user/benchmarks/agent-syntax/results.json`, which one command regenerates from the 30 `benchmark-30` tasks with the native compiler:

```sh
node docs/user/benchmarks/agent-syntax/verify-machine-mode.mjs --write
```

The same run checks, for all 30 tasks: `30/30` `human → machine` (`--indent=1` and `--indent=0`), `30/30` idempotent `machine → machine`, `30/30` `machine → human → machine` returning the machine file byte for byte, `30/30` byte-identical `.d.ts` declarations, `25/30` byte-identical JavaScript (`29/30` token-identical; the emitted JavaScript follows the line layout of its source, and every task prints its expected output in both forms), `30/30` expected runtime output, and `30/30` `--syntax=human` and `--syntax=machine` `EK3014` enforcement. The command exits 1 while any check fails, which today is the JavaScript byte comparison.

## Exact differences between human and machine forms

| Construct | Human form | Machine form |
| --- | --- | --- |
| Effect function | `effect function f(x: number)` | `ef f(x:number)` |
| Exported effect function | `export effect function f()` | `export ef f()` |
| Effect producer | `effect function* stream()` | `ef* stream()` |
| Effect method | `effect m() { ... }` | `ef m(){...}` |
| Interruption blocks | `uninterruptible { ... }` / `interruptible { ... }` | `unint{...}` / `intr{...}` |
| Layout & spacing | Standard formatter style | 1-space indent (or `--indent=0`), single-line short blocks, tight punctuation |

`ef`, `unint`, and `intr` are **strictly contextual**: variables, parameters, properties, and calls named `ef`, `unint`, or `intr` keep their ordinary TypeScript meaning, and TypeScript `module` bodies are never modified.

### One program, both views

Human representation (`86` `o200k_base` tokens):

```vibe
// human.vibe
error NotFound { id: string }

effect function findName(id: string): string!NotFound {
  if (id === "1") return "Ada"
  throw new NotFound({ id })
}

export effect function run() {
  const found = findName("1") catch () => "Guest"
  const fallback = findName("99") catch () => "Guest"
  return { found, fallback }
}
```

Machine representation (`69` `o200k_base` tokens, `-19.8%`), exactly as `vibe convert --to=machine` prints it:

```vibe
// machine.vibe
error NotFound{id:string}
ef findName(id:string):string!NotFound{
 if(id==="1") return "Ada"
 throw new NotFound({id})
}
export ef run(){
 const found=findName("1") catch()=>"Guest"
 const fallback=findName("99") catch()=>"Guest"
 return{found,fallback}
}
```

## Two-way compiler conversion (`vibe convert`)

Switch seamlessly in either direction with the native compiler:

```sh
# Convert to machine representation (stdout, in-place write, or CI check)
npx vibe convert --to=machine src/app.vibe
npx vibe convert --to=machine --write src/
npx vibe convert --to=machine --check src/
npx vibe convert --to=machine --indent=0 src/app.vibe

# Convert back to canonical human representation
npx vibe convert --to=human --write src/
npx vibe convert --to=human --check src/

# Pipe over stdin/stdout (for editors, pre-commit hooks, or agent bridges)
npx vibe convert --to=machine --stdin-filepath src/app.vibe < src/app.vibe
```

You can also switch through the formatter:

```sh
npx vibe format --mode=machine --write src/
npx vibe format --mode=human --write src/
```

### What a round trip returns

The machine form and the human form are each a fixed point of their own conversion, and each converts to the other byte for byte:

- `machine → human → machine` returns the machine file exactly.
- `human → machine → human` returns exactly the human file that `vibe convert --to=human` produces from the machine form.
- Converting a file to machine form gives the same bytes whether or not it was converted to human form first.

The machine form carries every token, comment and line break of the program. It does not carry blank lines, or the line breaks of a block short enough to sit on one line (one statement of at most 80 bytes), so a hand-formatted file comes back from `human → machine → human` as the same program without them. The compiler holds these rules on every `.vibe` and `.vibex` file of its acceptance corpus that parses (`TestConvertRoundTripCorpus`) and on the fuzz target `FuzzMachineSyntaxRoundTrip`.

`vibe format --mode=human` also runs your repository's `dprint` style over the human form. `dprint` may move line breaks and drop the braces of a one-statement body, so the machine form of a `dprint`-formatted file is the same program but not always the same bytes; `vibe convert --to=human` keeps every line and returns the same bytes.

Some effect functions have one spelling in both forms, because `ef` does not parse there: an `effect function` expression, a default export, an effect function named `as`, `satisfies` or `is`, and a producer with neither a body nor a return type. `vibe convert` leaves them as they are and `vibe.syntax: "machine"` accepts them.

Every conversion runs the compiler's AST-equivalence verifier (`SameProgram`) before emitting or writing a single byte. If a file has syntax errors or the rewrite would alter any AST node, `module` body, or JSDoc/comment attachment, `vibe convert` exits non-zero and leaves the file untouched.

## Project and CLI switches (`vibe.syntax` and `--syntax`)

By default (`"vibe": { "syntax": "both" }`), the compiler accepts both human and machine spellings in the same project and file so teams can convert files freely without breaking builds.

To enforce one representation across a repository in CI, set `vibe.syntax` in `vibe.config.json` or `tsconfig.json`:

```json
{
  "vibe": {
    "syntax": "human"
  }
}
```

| `vibe.syntax` value | Compiler behavior |
| --- | --- |
| `"both"` *(default)* | Accepts both human and machine forms with no diagnostic. |
| `"human"` | Enforces human spellings; reports `EK3014` on `ef`, `ef*`, `unint`, and `intr`. |
| `"machine"` | Enforces machine spellings; reports `EK3014` on `effect function`, `effect function*`, `uninterruptible`, and `interruptible`. |

Override the project setting for a single command with `--syntax`:

```sh
npx vibe --syntax=human --noEmit
npx vibe --syntax=machine --noEmit
```

See [VIP-82](https://vibelang.sh/vips/0082-machine-syntax-mode) and [Configuration and tooling](../../../design/src/007-tooling.md) for the complete specification.
