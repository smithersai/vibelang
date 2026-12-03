# Effectify the universe (future proposal)

- **Plugin:** `effect`
- **Feature:** Effectify the universe (future proposal)
- **Lowered via:** RFP (not yet lowered)
- **Status:** Open RFP
- **Origin:** migrated from VIP-37

## Proposal summary

This document tracks an **unscheduled Request for Proposal (RFP)** for the `effect` plugin. It is not planned for the initial release and has no active lowering or compiler implementation; it is kept on record for possible future exploration.

### Concept

Explore whether VibeLang should replace or wrap standard non-effectful JavaScript/TypeScript collection and higher-order utilities (such as `Array.prototype.map`) with Effect-aware equivalents, so Effect-returning callbacks compose directly inside `effect` code without leaving the Effect channel.

### Design constraints for any future specification

Because replacing standard JavaScript APIs is complex and carries broad ecosystem trade-offs, any concrete proposal promoted from this RFP must reconcile with the core VibeLang plugin architecture:

- **Explicit function coloring:** Function coloring in VibeLang is explicit (`effect` keyword; no unmarked-lambda guessing). Any Effect-aware collection combinator must work with explicitly marked `effect` callbacks rather than inferring effectfulness on plain lambdas.
- **Standard module calls and `|>` pipelines:** VibeLang avoids receiver-type dot-method dispatch (`datamethods`). Any future design must evaluate whether Effect-aware operations should be expressed via standard Effect module calls (such as `Effect.forEach`) and [`|>` pipelines](../syntax/pipe.md) rather than mutating or intercepting receiver method dispatch.
- **Composable lowering:** Any adopted syntax or static rule must lower cleanly through the `tsgo` `contentMappers` pipeline (`directive`, `checkFile` + `queryType`, `transformEmit`) without breaking interoperability with plain TypeScript modules.
