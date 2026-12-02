# eth-slice: a language for https://github.com/evmts/eth-lang

Contracts and the object types of an Ethereum chain, with their ontology.

A durable conversion flow read the repository, drafted its ontology, gated the draft, scaffolded the language, ported the slice "ontology" and verified it. This is the pull request body; the explainer page the language's build generated is `explainer.html` beside it.

## Before

- 61 files; 86 types, 2 services, 8 errors, 49 functions, 1 class, 73 values exported (.vibe read with vibelang --estree; .ts with an export-line pass).
- Entry points: `bin/eth-lang.mjs` (bin), `dist/index.d.ts` (exports), `dist/index.js` (exports), `package.json` (exports).
- `npm run test:unit` exited 0 before any change, over 8 test files.

The slice "ontology" in the code:

| Kind | Name | Where |
| --- | --- | --- |
| type | `Fx` | src/runtime/Ontology.vibe:25 |
| type | `KeyKind` | src/runtime/Ontology.vibe:27 |
| type | `KeyOf` | src/runtime/Ontology.vibe:29 |
| type | `Snapshot` | src/runtime/Ontology.vibe:35 |
| type | `ObjectRef` | src/runtime/Ontology.vibe:64 |
| type | `KeyInput` | src/runtime/Ontology.vibe:71 |
| type | `PropBody` | src/runtime/Ontology.vibe:76 |
| type | `LinkBody` | src/runtime/Ontology.vibe:81 |
| type | `PropEntry` | src/runtime/Ontology.vibe:83 |
| type | `LinkEntry` | src/runtime/Ontology.vibe:89 |
| function | `prop` | src/runtime/Ontology.vibe:99 |
| function | `link` | src/runtime/Ontology.vibe:104 |
| type | `ObjectMeta` | src/runtime/Ontology.vibe:113 |
| type | `ObjectType` | src/runtime/Ontology.vibe:122 |
| function | `objectType` | src/runtime/Ontology.vibe:160 |
| type | `ActionMeta` | src/runtime/Ontology.vibe:242 |
| type | `ActionType` | src/runtime/Ontology.vibe:252 |
| function | `actionType` | src/runtime/Ontology.vibe:281 |

The slice's source before the port:

`src/runtime/Ontology.vibe` (first 80 of 286 lines):

```vibe
// The ontology layer, after Palantir's: the chain is the datasource, and a
// program describes it as object types (things with a key and properties),
// link types (how one object leads to others) and action types (the validated
// ways state may change). An `object`, `link` line or `action` form lowers to
// the constructors here.
//
//   object type   a kind of thing on chain, keyed by address, hash, number or text
//   property      a named fact about one object, computed from chain state on demand
//   link          a property whose value is other objects
//   action type   parameters + `require` rules + one effectful body; can be previewed
//   interface     an `abi`: the object's contract, its typed read/write surface

import type { Abi, Address, Hex } from "./AbiTypes.ts"
import type { Chain } from "./Chain.vibe"
import { ChainEnv } from "./Chain.vibe"
import type { ContractDef, EventMethods, Instance, ReadMethods, SimulateMethods, WriteMethods } from "./Contract.vibe"
import type { CallOptions } from "./Contract.vibe"
import { BadKey } from "./Errors.vibe"
import type { EthError } from "./Errors.vibe"
import { Eth } from "./Eth.vibe"
import { lift } from "./Pure.ts"
import { isAddress } from "./Voltaire.ts"

/** An effect a property, link or action body may be: any eth-lang failure, on the chain. */
export type Fx<T> = T!EthError!Chain

export type KeyKind = "address" | "hash" | "number" | "string"

export type KeyOf<K extends KeyKind> = K extends "address" ? Address
  : K extends "hash" ? Hex
  : K extends "number" ? bigint
  : string

/** One object, loaded: its type, key and the requested properties as plain values. */
export type Snapshot<Name extends string, K extends KeyKind, P> =
  & { readonly $type: Name; readonly $key: KeyOf<K> }
  & { readonly [N in keyof P]: P[N] }

interface RefBase<Name extends string, K extends KeyKind, P> {
  readonly _eth: "object"
  readonly type: Name
  readonly key: KeyOf<K>
  // Every property (or just the named ones) read concurrently into a plain value.
  readonly load: <N extends keyof P = keyof P>(...names: ReadonlyArray<N>) => Fx<Snapshot<Name, K, Pick<P, N>>>
  readonly toJSON: () => { readonly $type: Name; readonly $key: KeyOf<K> }
}

type AddressMember<K extends KeyKind> = K extends "address" ? { readonly address: Address } : {}

type ContractMembers<A> = A extends Abi ? {
    readonly address: Address
    readonly read: ReadMethods<A>
    readonly simulate: SimulateMethods<A>
    readonly write: WriteMethods<A>
    readonly events: EventMethods<A>
    readonly with: (options: CallOptions) => Instance<A>
  }
  : {}

/**
 * A reference to one object: `Token(0x…)`. Each property is an Effect, so
 * `try usdc.symbol` reads it now; nothing is fetched until it is asked for.
 */
export type ObjectRef<Name extends string, K extends KeyKind, P, A = undefined> =
  & RefBase<Name, K, P>
  & { readonly [N in keyof P]: Fx<P[N]> }
  & AddressMember<K>
  & ContractMembers<A>

/** Anything that can stand for a key: the key itself, an object, or a contract instance. */
export type KeyInput<K extends KeyKind> = KeyOf<K> | { readonly key: KeyOf<K> } | { readonly address: KeyOf<K> }

type AnyRef = { readonly _eth: "object"; readonly type: string; readonly key: unknown }

/** What a `prop` body may be: the value, or an Effect of it. */
export type PropBody<T> = T | Fx<T>

type LinkKey = string | bigint | { readonly key: unknown } | { readonly address: unknown }

/** What a `link` body may be: the key (or object) it leads to, or several, or an Effect of either. */
```

## After

- Language `eth-slice`, files `*.eth`, rule codes `ES`: 4 forms (contract, object, action, query), 4 object types, 2 links, 0 actions, 1 rule.
- Ontology accepted on draft 1 of at most 3.
- Slice ported on attempt 1: `npm run test:unit` still exits 0, 8 of 8 test files are byte for byte unchanged, and `language.ts` keeps every object type, field, link, enum value, action and rule code of the accepted ontology.
- The port changed no source file of the repository, so the test command's second run shows only that the copy is intact. Nothing compares the language's programs with the behavior of the original code.
- Verified with the language's own scripts: `build` exit 0, `test` exit 0.
- Recorded: skipped: jj is not installed on this host; Record commits to a bookmark with jj.

`examples/ledger.eth`:

```eth-slice
// A token over the in-memory ledger: an inline contract, an object type with a
// lazy link, an action with `require` rules, and a query that runs them.

contract Coin solidity {
  mapping(address => uint256) public balanceOf;
  function transfer(address to, uint256 amount) external returns (bool) {
    balanceOf[msg.sender] -= amount;
    balanceOf[to] += amount;
    return true;
  }
}

object Holder {
  key address
  prop balance: bigint = Eth.balance(self.key)
}

object CoinToken {
  key address
  implements Coin
  prop supply: bigint = 1000 ether
  link treasury: Holder = "0x00000000000000000000000000000000000000a1"
}

action Pay on CoinToken (to: Address, amount: bigint) {
  require amount > 0n else "amount must be positive"
  require amount <= 500 ether else "a payment is at most 500 ether"
  const receipt = try self.write.transfer(to, amount)
  return { moved: receipt }
}

query Balances on Local () {
  const coin = CoinToken(0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48)
  const treasury = try coin.treasury
  return { treasury: try treasury.balance, supply: try coin.supply }
}
```

`examples/units.eth`:

```eth-slice
// The three literal kinds: checksummed addresses, 32-byte hashes, and unit
// literals that fold to bigints (1.5 ether is allowed; 1.5 days is not).

const fee = 1.5 ether + 30 gwei
const week = 7 days
const usdc = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
const block = 0x88e96d4537bea4d9c05d12549907b32561d3bf31f45aae734cdc119f13406cb6

query Units on Mainnet (who: Address, floor: bigint = 1 ether) {
  require floor > 0n else "floor must be positive" // why
  return `${fee} wei, ${week} seconds, ${usdc}, ${block.slice(0, 10)} for ${who} above ${floor}`
}
```

### The port as a diff

The language repository against the scaffold create-vibelang wrote (first 400 of 972 lines; all of it is `port.diff` beside this file):

````diff
diff --git a/scaffold/README.md b/language/README.md
index 976a02d..0d276df 100644
--- a/scaffold/README.md
+++ b/language/README.md
@@ -1,65 +1,8 @@
-# eth-slice
+# eth
 
-> **Warning:** VibeLang is v0. The language will change in major, breaking ways. It is not suitable for production use.
-
-`eth-slice` is VibeLang plus one declaration form, `greet`, built with the VibeLang language kit. A `.eth` file is a VibeLang module whose `greet` declarations the kit lowers, line for line, to typed constants, so compiler errors and stack traces point at the `.eth` lines.
-
-```eth-slice
-greet Ada {
-  who "Ada Lovelace"
-}
-
-greet Grace {
-  who "Grace Hopper"
-  tone formal
-  times 2
-}
-```
-
-`tone` is one of `warm`, `formal` or `brief` (default `warm`); `times` is at most 3 (rule `GR2001`).
-
-## First steps
-
-```sh
-npm run build    # write generated/ from language.ts; commit generated/
-npm run test     # the checks CI runs
-```
-
-`npm run build` writes `generated/`: the definition as JSON, the grammars, the editor files, the SKILL an agent reads, an explainer page and a playground. It also fills the `vibelang` field of `package.json`. Run it after every change to `language.ts` or `examples/`, and commit the result.
-
-`npm run test` runs, in order:
-
-```sh
-vibe-lang build --check    # generated/ is current
-vibe-lang check            # every .eth file lowers and type-checks, and the rules hold
-vibe-lang test             # goldens in test/cases, then the recorded examples in test/replay
-vibe-lang skill --check    # every block in the generated SKILL checks
-vibe-lang health --write   # docs, corpus and registry field; writes generated/health.json
-```
-
-## Run and replay
+The language for eth, ported from the kit fixture of the same name.
 
 ```sh
-vibe-lang run examples/hello.eth                    # says each greeting through the Greeter service
-vibe-lang replay examples/hello.eth                 # the same, answered from test/replay/hello.replay.json
-vibe-lang replay examples/hello.eth --record --live # records the Greeter calls again
+vibe-lang check
+vibe-lang test
 ```
-
-`Greeter` is listed in `run.effects` in `language.ts`, so its calls are recorded at the service boundary and replayed in tests: `vibe-lang test` replays every example that has a recording and compares its output with `test/replay/<name>.stdout.txt`. The scripted `Greeter` in `src/index.vibe` needs no network and no credentials.
-
-## Files
-
-| Path | What it is |
-| --- | --- |
-| `language.ts` | The definition: forms, enums, rules, the run entry and the bin |
-| `src/index.vibe` | The runtime: the `Greeting` type, the `Greeter` service and `runProgram` |
-| `examples/` | Real programs; goldens, the SKILL examples and recordings come from here |
-| `corpus/` | Programs for `vibe-lang health`; the first line says `// corpus: ok` |
-| `test/cases/` | Goldens, rewritten by `vibe-lang test --update` |
-| `test/replay/` | Recorded service calls and the output they produced |
-| `bin/eth-slice.mjs` | The language's own bin: the kit's commands under the name `eth-slice` |
-| `generated/` | Written by `vibe-lang build`; never edit it by hand |
-
-## Requirements
-
-Node 22.22.3 (22.x) or Node 24.11.1 or later. The kit packages (`vibelang-lang-*`) are not on npm yet, so `npm install` works only against a linked VibeLang checkout, and replay needs a `vibelang-runtime` with `Test.recordService`.
diff --git a/language/examples/ledger.eth b/language/examples/ledger.eth
new file mode 100644
index 0000000..6071242
--- /dev/null
+++ b/language/examples/ledger.eth
@@ -0,0 +1,36 @@
+// A token over the in-memory ledger: an inline contract, an object type with a
+// lazy link, an action with `require` rules, and a query that runs them.
+
+contract Coin solidity {
+  mapping(address => uint256) public balanceOf;
+  function transfer(address to, uint256 amount) external returns (bool) {
+    balanceOf[msg.sender] -= amount;
+    balanceOf[to] += amount;
+    return true;
+  }
+}
+
+object Holder {
+  key address
+  prop balance: bigint = Eth.balance(self.key)
+}
+
+object CoinToken {
+  key address
+  implements Coin
+  prop supply: bigint = 1000 ether
+  link treasury: Holder = "0x00000000000000000000000000000000000000a1"
+}
+
+action Pay on CoinToken (to: Address, amount: bigint) {
+  require amount > 0n else "amount must be positive"
+  require amount <= 500 ether else "a payment is at most 500 ether"
+  const receipt = try self.write.transfer(to, amount)
+  return { moved: receipt }
+}
+
+query Balances on Local () {
+  const coin = CoinToken(0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48)
+  const treasury = try coin.treasury
+  return { treasury: try treasury.balance, supply: try coin.supply }
+}
diff --git a/language/examples/units.eth b/language/examples/units.eth
new file mode 100644
index 0000000..995d6da
--- /dev/null
+++ b/language/examples/units.eth
@@ -0,0 +1,12 @@
+// The three literal kinds: checksummed addresses, 32-byte hashes, and unit
+// literals that fold to bigints (1.5 ether is allowed; 1.5 days is not).
+
+const fee = 1.5 ether + 30 gwei
+const week = 7 days
+const usdc = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
+const block = 0x88e96d4537bea4d9c05d12549907b32561d3bf31f45aae734cdc119f13406cb6
+
+query Units on Mainnet (who: Address, floor: bigint = 1 ether) {
+  require floor > 0n else "floor must be positive" // why
+  return `${fee} wei, ${week} seconds, ${usdc}, ${block.slice(0, 10)} for ${who} above ${floor}`
+}
diff --git a/language/language.hooks.mjs b/language/language.hooks.mjs
new file mode 100644
index 0000000..92e3dcb
--- /dev/null
+++ b/language/language.hooks.mjs
@@ -0,0 +1,187 @@
+// Hooks of the eth slice: the EIP-55 `checksum` literal hook, the scripted `solidity` / `vyper` loaders and the
+// `abi` loader for human-readable signatures.
+// No test runs solc or vyper: the loaders return a fixed artifact, or a fixed diagnostic when the body asks for one
+// with a `// scripted-error: <line>:<column> <text>` comment (as eth-lang's own tests script its Compiler service).
+import { splitTrailingComment } from "vibelang-lang/scan"
+
+const RC = [
+  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n, 0x000000000000808bn, 0x0000000080000001n,
+  0x8000000080008081n, 0x8000000000008009n, 0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
+  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n, 0x8000000000008002n, 0x8000000000000080n,
+  0x000000000000800an, 0x800000008000000an, 0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
+]
+const ROT = [0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43, 25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14]
+const MASK = (1n << 64n) - 1n
+const rot = (v, n) => n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & MASK
+
+/** Keccak-256 (Ethereum's, not SHA3-256) of the bytes, as lowercase hex. */
+export function keccak256(bytes) {
+  const rate = 136
+  const padded = new Uint8Array(Math.ceil((bytes.length + 1) / rate) * rate)
+  padded.set(bytes)
+  padded[bytes.length] ^= 0x01
+  padded[padded.length - 1] ^= 0x80
+  const a = new Array(25).fill(0n)
+  for (let off = 0; off < padded.length; off += rate) {
+    for (let i = 0; i < rate / 8; i++) {
+      let lane = 0n
+      for (let b = 7; b >= 0; b--) lane = (lane << 8n) | BigInt(padded[off + i * 8 + b])
+      a[i] ^= lane
+    }
+    for (let round = 0; round < 24; round++) {
+      const c = [0, 1, 2, 3, 4].map((x) => a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20])
+      for (let x = 0; x < 5; x++) {
+        const d = c[(x + 4) % 5] ^ rot(c[(x + 1) % 5], 1)
+        for (let y = 0; y < 25; y += 5) a[x + y] ^= d
+      }
+      const b = new Array(25)
+      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5 * ((2 * x + 3 * y) % 5)] = rot(a[x + 5 * y], ROT[x + 5 * y])
+      for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x + 5 * y] = b[x + 5 * y] ^ (~b[((x + 1) % 5) + 5 * y] & MASK & b[((x + 2) % 5) + 5 * y])
+      a[0] ^= RC[round]
+    }
+  }
+  let hex = ""
+  for (let i = 0; i < 4; i++) for (let b = 0; b < 8; b++) hex += Number((a[i] >> BigInt(8 * b)) & 0xffn).toString(16).padStart(2, "0")
+  return hex
+}
+
+/** The EIP-55 spelling of an address. */
+export function toChecksumAddress(address) {
+  const lower = address.slice(2).toLowerCase()
+  const hash = keccak256(new TextEncoder().encode(lower))
+  return `0x${[...lower].map((c, i) => (/[a-f]/.test(c) && parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c)).join("")}`
+}
+
+/** `match` literal hook: a mixed-case address must carry a valid EIP-55 checksum; all-lowercase skips the check. */
+export function checksum(text) {
+  const body = text.slice(2)
+  if (body === body.toLowerCase() || body === body.toUpperCase()) return {}
+  return toChecksumAddress(text) === text ? {} : { error: `${text} is not a valid checksummed address. Fix the typo, or write it in lowercase to skip the check.` }
+}
+
+// Like eth-lang's Compiler, the Solidity loader compiles the body wrapped on its first line
+// (`pragma solidity ^0.8.20; contract <Name> {<body>}`), so compiler lines equal body lines and first-line columns
+// are shifted by the wrapper: it reports them shifted and returns the wrapper's width as `prefixLength`.
+function scripted(language) {
+  return (input) => {
+    const prefixLength = language === "solidity" ? `pragma solidity ^0.8.20; contract ${input.declaration ?? "C"} {`.length : 0
+    const marker = /\/\/ scripted-error: (\d+):(\d+) (.*)/.exec(input.text), line = Number(marker?.[1])
+    if (marker) return { value: null, prefixLength, diagnostics: [{ line, column: Number(marker[2]) + (line === 1 ? prefixLength : 0), category: "error", code: language === "solidity" ? "SOL" : "VYP", text: marker[3] }] }
+    return { value: { abi: [], bytecode: "0x00", deployedBytecode: "0x00" }, prefixLength }
+  }
+}
+
+export const solidity = scripted("solidity")
+export const vyper = scripted("vyper")
+
+// Human-readable ABI signatures, as eth-lang's `abi` form reads them (its parser is Voltaire's parseHumanReadable;
+// this is the subset without structs): function, event, error, constructor, fallback and receive.
+const ELEMENTARY = /^(?:address|bool|string|bytes(?:[1-9]|[12][0-9]|3[0-2])?|u?int(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)?|function)$/
+const MUTABILITY = ["pure", "view", "nonpayable", "payable"]
+const normalize = (s) => s.replace(/\s+/g, " ").replace(/\s*([(,;{}])\s*/g, "$1").replace(/\s+\)/g, ")").trim()
+function close(s, open) {
+  for (let i = open, depth = 0; i < s.length; i++) if (s[i] === "(") depth++; else if (s[i] === ")" && --depth === 0) return i
+  throw new Error(`Unbalanced parentheses in "${s}"`)
+}
+function split(list) {
+  const parts = []
+  let depth = 0, start = 0
+  for (let i = 0; i < list.length; i++) {
+    if (list[i] === "(") depth++
+    else if (list[i] === ")") depth--
+    else if (list[i] === "," && depth === 0) (parts.push(list.slice(start, i)), (start = i + 1))
+  }
+  if (parts.length || list.slice(start).trim()) parts.push(list.slice(start))
+  return parts.map((p) => p.trim())
+}
+function param(raw, indexed) {
+  let type, rest
+  if (raw.startsWith("(") || raw.startsWith("tuple(")) {
+    const open = raw.indexOf("("), end = close(raw, open), m = /^((?:\[(?:[1-9]\d*)?\])*)(.*)$/.exec(raw.slice(end + 1))
+    type = { type: `tuple${m[1]}`, components: split(raw.slice(open + 1, end)).map((p) => param(p, false)) }
+    rest = m[2].trim()
+  } else {
+    const t = raw.replace(/^address payable/, "address"), space = t.indexOf(" ")
+    const m = /^([a-zA-Z$_][\w$]*)((?:\[(?:[1-9]\d*)?\])*)$/.exec(space < 0 ? t : t.slice(0, space))
+    if (!m || !ELEMENTARY.test(m[1])) throw new Error(`Invalid type in "${raw}"`)
+    type = { type: `${m[1] === "uint" ? "uint256" : m[1] === "int" ? "int256" : m[1]}${m[2]}` }
+    rest = space < 0 ? "" : t.slice(space + 1)
+  }
+  for (const word of rest ? rest.split(" ") : []) {
+    if (word === "indexed" && indexed) type.indexed = true
+    else if (["memory", "calldata", "storage"].includes(word)) continue
+    else if (type.name === undefined && /^[a-zA-Z$_][\w$]*$/.test(word)) type.name = word
+    else throw new Error(`Unexpected "${word}" in parameter "${raw}"`)
+  }
+  return type
+}
+function signature(source) {
+  const sig = normalize(source), space = sig.search(/[ (]/), keyword = space < 0 ? sig : sig.slice(0, space), body = space < 0 ? "" : sig.slice(space).trim()
+  const open = body.indexOf("(")
+  if (open < 0) throw new Error(`Missing "(" in "${source}"`)
+  const end = close(body, open), name = body.slice(0, open).trim(), inputs = (indexed) => split(body.slice(open + 1, end)).map((p) => param(p, indexed))
+  let tail = body.slice(end + 1).trim()
+  if (keyword === "function") {
+    let outputs = []
+    const ret = tail.search(/(?:^| )returns ?\(/)
+    if (ret >= 0) {
+      const o = tail.indexOf("(", ret), c = close(tail, o)
+      outputs = split(tail.slice(o + 1, c)).map((p) => param(p, false))
+      tail = tail.slice(0, ret).trim()
+    }
+    const words = tail ? tail.split(" ") : []
+    if (words.some((w) => !MUTABILITY.includes(w) && w !== "external" && w !== "public")) throw new Error(`Unexpected modifier in "${source}"`)
+    return { type: "function", name, stateMutability: words.find((w) => MUTABILITY.includes(w)) ?? "nonpayable", inputs: inputs(false), outputs }
+  }
+  if (keyword === "event") return { type: "event", name, inputs: inputs(true), ...(tail === "anonymous" && { anonymous: true }) }
+  if (keyword === "error") return { type: "error", name, inputs: inputs(false) }
+  if (keyword === "constructor") return { type: "constructor", stateMutability: tail.includes("payable") ? "payable" : "nonpayable", inputs: inputs(false) }
+  if (keyword === "fallback" || keyword === "receive") return keyword === "receive" ? { type: "receive", stateMutability: "payable" } : { type: "fallback", stateMutability: tail.includes("payable") ? "payable" : "nonpayable" }
+  throw new Error(`Unknown signature kind "${keyword}"`)
+}
+
+/** The `abi` loader: inline signatures (one per line or `;`), or a JSON ABI file named by `abi X from "./x.json"`. */
+export async function abi(input) {
+  if (input.path !== undefined) {
+    const { readFile } = await import("node:fs/promises")
+    const parsed = JSON.parse(await readFile(input.path, "utf8")), items = Array.isArray(parsed) ? parsed : parsed?.abi
+    if (!Array.isArray(items)) return { value: null, diagnostics: [{ category: "error", code: "ABI", text: `${input.path} is not a JSON ABI (an array, or an object with an abi array).` }] }
+    return { value: { abi: items }, inputs: [input.path] }
+  }
+  const items = [], diagnostics = []
+  input.text.split("\n").forEach((line, i) => {
+    for (const piece of splitTrailingComment(line)[0].split(";")) {
+      const text = piece.trim()
+      if (!text) continue
+      try {
+        items.push(signature(text))
+      } catch {
+        diagnostics.push({ line: i + 1, column: line.indexOf(text) + 1, category: "error", code: "ABI", text: `Not an ABI signature: ${text}. Write it like: function balanceOf(address owner) view returns (uint256)` })
+      }
+    }
+  })
+  return { value: diagnostics.length ? null : { abi: items }, diagnostics }
+}
+
+// The loaders' own diagnostic codes, for `vibe-lang explain SOL` (the shape of an entry of vibelang-lang/codes.json).
+const scriptedNote = "In this slice the loader is scripted: it reports the error a `// scripted-error: <line>:<column> <text>` comment in the body asks for, and compiles anything else."
+export const codes = {
+  SOL: {
+    title: "Solidity compiler error",
+    explain: `Reported by the \`solidity\` loader (solc 0.8.30), which compiles the body of a \`contract\` written in Solidity, wrapped as \`pragma solidity ^0.8.20; contract <Name> {<body>}\`. The text is the compiler's own message; the position is moved from the compiled text to the language file. ${scriptedNote}`,
+    bad: "contract Token solidity {\n  uint256 public n\n  // scripted-error: 2:19 ParserError: Expected ';' but got '}'\n}",
+    good: "contract Token solidity {\n  uint256 public n;\n}",
+  },
+  VYP: {
+    title: "Vyper compiler error",
+    explain: `Reported by the \`vyper\` loader (vyper 0.4.3), which compiles the body of a \`contract\` whose language is \`vyper\`. The text is the compiler's own message; the position is moved from the compiled text to the language file. ${scriptedNote}`,
+  },
+  ABI: {
+    title: "Not a human-readable ABI",
+    explain: "Reported by the `abi` loader: a line of an `abi` body is not a human-readable signature (function, event, error, constructor, fallback or receive), or the file named by `from` is not a JSON ABI.",
+    bad: "abi Token {\n  function balanceOf(address owner) view returns\n}",
+    good: "abi Token {\n  function balanceOf(address owner) view returns (uint256)\n}",
+  },
+}
+
+export default { literals: { checksum }, loaders: { solidity, vyper, abi }, codes }
diff --git a/scaffold/language.ts b/language/language.ts
index f4cd91e..79ce1be 100644
--- a/scaffold/language.ts
+++ b/language/language.ts
@@ -1,18 +1,102 @@
-// The ontology-only draft for eth-lang (the real repository): contract definitions, object types keyed by an
-// address, hash, number or string and backed by a contract, and the rule that a contract-backed object is keyed by
-// address. The port is the kit's eth slice fixture, which keeps all of it.
+// The shared eth-lang slice (design 5.6): five of eth-lang's six forms (`abi` is a second keyword of `contract`),
+// its three literal kinds, `require`, a named prelude, the Compiler service as three loaders and lazy ontology.
+// eth-lang's `chain` form fits the format too; it is kept out of this shared fixture (the code-forms gate adds it,
+// packages/lang-code/test/fixtures/eth-gate.mjs). Each code field's doc holds one `backticked` example, which the
+// sampler (vibelang-lang-quality/sample) uses as island text; nothing else in those docs is backticked.
 import { defineLanguage } from "vibelang-lang"
 
 export default defineLanguage({
-  kit: 1, name: "eth-slice", extension: ".eth", codes: "ES", runtime: { module: "eth-slice" },
-  doc: "Contracts and the object types of an Ethereum chain.",
+  kit: 1,
+  name: "eth-slice",
+  extension: ".eth",
+  doc: "Contracts, ledger queries and an ontology over an in-memory ledger, after eth-lang.",
+  codes: "ES",
+  runtime: { module: "eth-slice", dev: "./src/index.vibe" },
+  hooks: "./language.hooks.mjs",
+  prelude: { namespace: "__eth", values: ["Eth", "Local", "Mainnet", "RequireFailed"], types: ["Address", "Hex", "Fx"] },
   enums: { KeyKind: ["address", "hash", "number", "string"], ContractLanguage: ["solidity", "vyper", "abi"] },
-  forms: {},
-  ontology: {
-    objects: {
-      ContractDef: { key: "name", fields: { name: { type: "string", required: true }, language: { type: "ContractLanguage" }, source: { type: "string" } } },
-      ObjectType: { key: "name", fields: { name: { type: "string", required: true }, key: { type: "KeyKind", required: true }, backing: { type: "ContractDef" } } },
+  rewrite: {
+    literals: [
+      { kind: "match", id: "address", match: "0x[0-9a-fA-F]{40}", as: "$lower.str", hook: "checksum" },
+      { kind: "match", id: "hash", match: "0x[0-9a-fA-F]{64}", as: "$lower.str" },
+      {
+        kind: "unit", type: "bigint", units: {
+          wei: { decimals: 0 }, gwei: { decimals: 9 }, ether: { decimals: 18 },
+          seconds: { times: "1" }, minutes: { times: "60" }, hours: { times: "3600" }, days: { times: "86400" }, weeks: { times: "604800" },
+        },
+      },
+    ],
+    statements: [
+      {
+        keyword: "require", forms: ["action", "query"],
+        pattern: [{ name: "cond", type: "code:expression" }, { lit: "else" }, { name: "message", type: "string" }],
+        as: "if (!($cond)) throw new $ns.RequireFailed({ where: $name.str, rule: $cond.str, message: $message.raw })",
+      },
+    ],
+  },
+  loaders: { solidity: { hook: "solidity", version: "0.8.30" }, vyper: { hook: "vyper", version: "0.4.3" }, abi: { hook: "abi", version: "1" } },
+  forms: {
+    contract: {
+      keywords: ["contract", "abi"],
+      type: "ContractDef",
+      doc: "A contract written inline in Solidity or Vyper and compiled by a loader, or (`abi`) an interface in human-readable signatures.",
+      body: "optional",
+      emit: { call: "contract", meta: "{ name: $name.str, language: $language.str, $artifact?, $source? }" },
+      header: { from: "source", parts: [{ field: "language" }] },
+      fields: {
+        language: { key: false, type: "ContractLanguage", default: { keyword: { contract: "solidity", abi: "abi" } } },
+        source: { key: false, type: "string", loader: "solidity" },
+        artifact: {
+          key: false, type: "code:foreign", loader: "solidity", dialect: { by: "language", of: { solidity: "c", vyper: "python", abi: "c" } },
+          doc: "The body in the contract's language, for example `uint256 public total;` in Solidity.",
+        },
+      },
+    },
+    object: {
+      type: "ObjectType",
+      doc: "An object type: a key, an optional backing contract, and properties and links evaluated on demand.",
+      emit: { ontology: "object", backing: "typeof $value.abi" },
````

Last lines of the test script:

```
ok   examples/ledger.eth
ok   examples/units.eth
replay: 2 examples have no recording
test: 2 goldens passed, 0 failed; 0 extension steps passed, 0 failed.
generated/skills/eth-slice/SKILL.md: 8 blocks ok, 0 failed, 0 not checked, 2061 tokens
health eth-slice: passing; 13 claims checked; corpus 0 (0 ok, 0 gaps, 0 pending, 0 failing)
```

This flow commits to a bookmark and never pushes; the pull request is opened from that bookmark.
