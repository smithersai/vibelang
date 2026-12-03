# `durable` plugin pack

The `durable` plugin pack adds durable execution to VibeLang by combining a composable TypeScript language plugin with pure TypeScript / Effect standard-library modules.

## Surface syntax and lowering

| Layer | Mechanism | Scope |
| --- | --- | --- |
| Language plugin | `tsgo` `contentMappers` (`directive`, `checkFile` + `queryType`, `transformEmit`) | `task` and `workflow` declarations (with explicit `effect call` coloring), `spawn`, durable-boundary schema validation (`EK2109`), task/workflow plan metadata and `EK5801`, and binding-resolved lowering of durable waits (`EK5504`, `EK5601`) |
| Standard-library pack | Pure TypeScript / Effect modules (zero compiler changes) | `Experimental.Durable`, `Experimental.Human`, `Experimental.Capability`, `Experimental.Trigger`, and `Experimental.WorkQueue` |

## Specifications

| Document | Feature | Lowered via | Summary |
| --- | --- | --- | --- |
| [durable-values.md](durable-values.md) | Durable values | `contentMapper` + `checkFile`/`queryType` | Schema mapping (`Date`, `URL`, `RegExp`, `Uint8Array`, `Error`, `ReadonlySet`, `ReadonlyMap`), canonical collection-sorted SHA-256 identity, and injected `RpcSerialization` storage |
| [tasks-and-workflows.md](tasks-and-workflows.md) | `task` and `workflow` declarations | `contentMapper` (`Experimental.Durable`) + `checkFile` | Static-plan workflows, recorded tasks, `static readonly` options, capture analysis, `W.layer`, `spawn`, and diagnostics |
| [durable-waits.md](durable-waits.md) | Durable waits | `contentMapper` (`Experimental.Durable`) | Durable timers (`sleep`/`until`), typed signals (`signal`), `Experimental.Human` approvals, `Durable.waiting`, and `Durable.race` |
| [capabilities.md](capabilities.md) | Capabilities permission kernel & plan metadata | Standard library + plan metadata | `Experimental.Capability` policy guard, monotonic `attenuate` ceilings, action tiers (`sealed` / `compensable` / `irreversible`), plan metadata, and `EK5801` |
| [std-durable.md](std-durable.md) | `Experimental.Durable` runtime | Standard library pack | `Durable.memory` / `sqlite` / `postgres` engines, run handles, static plan inspection/diffing, history, `replay` / `fork` / `rewind`, step cache, and retention |
| [std-triggers.md](std-triggers.md) | `Experimental.Trigger` & `Experimental.WorkQueue` | Standard library pack | Typed durable cron schedules (`overlap` / `catchUp`), verified webhooks, and durable request/reply worker queues |
