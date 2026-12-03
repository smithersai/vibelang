---
name: codebase-to-language
description: "Turn an existing codebase into a language built with the VibeLang language kit: inventory its ontology, write an ontology-only language.lang first, add surface forms only where they save tokens, and port an existing superset lowerer as code-bearing forms pinned by a differential. Use when asked to convert a repository, model a domain as a language, or replace a hand-written lowerer."
---

# Convert a codebase to a language

Work in this order. Each step ends with checks that pass; do not start the next step on a red one.

## Hard don'ts

- Never clone, install, build or run elizaOS/eliza or `@elizaos/*` code outside a Cloudflare Sandbox. Clone it inside the sandbox, pass it no host credentials, and share no caches with trusted repositories.
- Do not add a fix, codemod or migrate command, or anything that edits user source; diagnostics may carry advice only.
- Do not hand-edit `generated/`; change the definition or `examples/` and run `vibe-lang build`.
- Do not invent examples. Every example is a real program under `examples/` that checks clean.

## 1. Inventory the ontology

Read the code, not the docs. List:

- Objects: nouns with identity (a key field) such as orders, threads, contracts.
- Links: fields that hold another object's key.
- Actions: entry points that change state outside the process (a payment, a post, a transfer). Note their effects and capabilities.
- Rules: guards and validations, with the error text the code already uses.

## 2. Write an ontology-only `language.lang`

A language is configured in the `.lang` DSL; its `file` binding names the extension. No surface forms yet. This already gives `check`, `context`, `explainer` and `health`.

```lang language.lang
language chatops {
  codes "CH"
  runtime "chatops"
  enum Role { user, assistant }
  ontology {
    object Provider {
      key id
      field id: string required
      field model: string required
    }
    object Thread {
      key id
      title title
      field id: string required
      field title: string
      field provider: Provider required
    }
    object Turn {
      key id
      field id: string required
      field thread: Thread required
      field role: Role required
      field text: string required
    }
    action sendTurn on Turn {
      tier compensable
      capabilities ["model:call:*"]
      allowedWhen {
        code CH2101
        require role == "user"
        at role
        message "Only a user turn is sent to the provider."
      }
    }
  }
}

file "*.chat" {
  virtual main.ts = chatops(self)
}
```

```sh
vibe-lang check
vibe-lang build
vibe-lang context --focus Thread
vibe-lang health --json
```

`vibe-lang build` writes `generated/` (the explainer among it); `health` fails on stale generated files, so build before it.

Every rule has a code with the language's prefix and the message a user should read. Keep domain rules out of capability metadata: only an action's tier, capabilities and effects go there.

## 3. Add forms where a surface saves tokens

Add a form only for something people write often and by hand. A form is data: `field` statements with types, keys and defaults, and a `header`. Check each new form against a real program in `examples/`:

```tweet
thought Parking "parking lots are the only place where everyone agrees that the lines are the law"

tweet ParkingLines from Parking {
  max 240
  variants 6
}
```

```vibe
// lowered
export const Parking: __tweetfixture.Thought = { name: "Parking", text: "parking lots are the only place where everyone agrees that the lines are the law" }
```

Then `vibe-lang build`, `vibe-lang test --update` once to write goldens, and `vibe-lang skill --check`.

## 4. A codebase that already has a superset lowerer

When the codebase compiles its own language to VibeLang (a hand-written lexer, header regular expressions, literal rewrites), port it instead of redesigning it:

- Top-level declarations become forms. Forms that hold host code use `code:expression`, `code:type`, `code:params` and `code:block` fields, emitted with `emit call`, `emit ontology object|action` or, last, `emit hook`.
- Literal rewrites (`1 ether`, `7 days`, checksummed addresses) become `rewrite unit` and `rewrite match`; line rewrites such as `require ... else` become `rewrite stmt`.
- Effectful steps (an external compiler, a file read) become named `loader`s implemented in the hooks module (`hooks "./hooks.mjs"`) and injected in tests.
- Pin the port with a differential: run the old lowerer read-only over its own example programs, commit its outputs as references, and require byte-equal output from the kit. Record every form as declarative, hook or not ported, with the reason.

```lang language.lang
language ledger-slice {
  runtime "ledger-slice"
  prelude {
    namespace __led
    values RequireFailed
  }
  rewrite unit bigint {
    wei = 1e0
    ether = 1e18
    days = 86400
  }
  rewrite stmt require cond: code:expression "else" message: string -> {
    if (!($cond)) throw new $ns.RequireFailed({ where: $name.str, message: $message.raw })
  }
  form query {
    type Query
    header params
    emit call "query" meta "{ name: $name.str }" body run prefix "effect ($params) =>"
    field params: code:params key none
    field run: code:block key none
  }
}

file "*.led" {
  virtual main.ts = ledger-slice(self)
}
```

The kit's eth-lang slice is such a port. Its lowering keeps the old lowerer's output:

```eth
query Floor on Local (floor: bigint = 1 ether) {
  require floor > 0n else "floor must be positive"
  return floor + 7 days
}
```

```vibe
// lowered
export const Floor = __eth.query({ name: "Floor", chain: Local, params: [{ name: "floor", type: "bigint", optional: true }] }, effect (floor: bigint = 1000000000000000000n) => {
  if (!(floor > 0n)) throw new __eth.RequireFailed({ where: "Floor", rule: "floor > 0n", message: "floor must be positive" })
  return floor + 604800n
})
```

## 5. Port one slice, tests green

Port one vertical slice end to end (one object, one action, one example program), then widen. A slice is done when all of these pass:

```sh
vibe-lang build --check
vibe-lang check
vibe-lang test
vibe-lang skill --check
vibe-lang health
```

Then move the next slice. Keep the old implementation until the differential and the language's own tests both pass on the new one.
