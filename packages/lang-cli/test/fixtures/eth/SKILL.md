---
name: eth-slice
description: Write eth-slice (.eth) programs: contracts, object types, actions and queries over an in-memory ledger.
---

# eth-slice

A `.eth` file is a VibeLang module plus four forms. Amounts are bigints; write them with units.

## Forms

```eth
object Holder {
  key address
  prop balance: bigint = self.read.balanceOf(self.key)
}

action Send on Holder (to: Address, amount: bigint) {
  require amount > 0n else "amount must be positive"
  return { to, amount }
}
```

## Literals

```eth
const fee = 1.5 ether
const week = 7 days
const usdc = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48
```

## Commands

```sh
vibe-lang check
vibe-lang run examples/ledger.eth
```
