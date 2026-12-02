# eth-slice

A slice of [eth-lang](https://github.com/evmts/eth-lang) written as one language-kit definition: inline
contracts compiled by a loader, object types with lazy properties and links, actions whose `require` rules
run when they are called, queries, and three literal kinds that fold before type-checking. It runs against
an in-memory ledger; there is no chain and no network.

```eth
const fee = 1.5 ether + 30 gwei

query Fee on Local () {
  require fee > 0n else "a fee is positive"
  return fee
}
```

```sh
vibe-lang check
vibe-lang run examples/ledger.eth
vibe-lang run examples/units.eth -- who=0x00000000000000000000000000000000000000a1
eth-slice explain ES2101
```

The `reference/` directory holds eth-lang's own programs and what eth-lang's lowerer makes of them; the kit is
compared with it, text for text.

`run` runs every exported query. A query parameter without a default is given after `--` as `name=value`
(bigint, number and boolean parameters are read from their text); a run that leaves one out exits 1 and names it.
