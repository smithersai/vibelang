# Compiler safety audit

This audit covers the 0.0.x native compiler. Its registry, implementation and verification tools are preserved together on [maintenance/0.0.x](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x). For the development compiler boundary, see [the modular compiler](docs/maintainers/modular-compiler.md).


The registry records reviewed source boundaries. A source digest covers the entire file, including constants and adjacent helpers. A change to a registered file requires reviewing the argument and evidence before replacing its digest. The Darwin registry includes every production file matching the FSEvents backend name.

| Boundary | Evidence and assumptions |
| --- | --- |
| Source-map composition | [FV] The model proves that ordered, equal-length verbatim segments preserve byte displacement and that traversal through adjacent gaps is monotone when the original offsets are ordered. [FUZZ] `FuzzEmitSourceMap` exercises the emitted map. [ARG] The binary search requires increasing virtual ends. Synthetic prefix bytes map to zero. |
| Helper allocation | [FV] `Hygiene.chosenFree` proves that scanning the finite reservation vector selects an available suffix. [FUZZ] The Lean/compiler differential runner generates VIP-1 functions with colliding declarations. [ARG] The projector checks source words and aliases already allocated to other exports. |
| SQL parser depth and diagnostic storage | [FV] `SqlDepth.admittedWithinBudget` and `diagnosticSound` cover expression entry. [TEST] `TestSQLPrefixDepthBudget` checks restoration and the diagnostic span on unary prefixes. [FUZZ] `FuzzVibeLangSqlChecker` exercises parser recovery. [ARG] A successful entry consumes one depth unit until deferred release. The parser retains at most sixteen diagnostics. These bounds apply to expression entry and diagnostics, respectively. |
| Compiler register prefill | [ARG] The child runs the current Node executable with a fixed module-relative script and separate path arguments. Prefill removes NODE_OPTIONS, inherits the remaining environment and supplies a 120-second timeout. The child receives process privileges. |
| Darwin FSEvents ABI | [ARG] Native callbacks transfer retained paths and copied flags through a per-stream pipe. Correctness depends on matching assembly offsets, pointer lifetimes and release paths. [TEST] The architecture-specific cases in `fsevents_darwin_ffi_arm64_test.go` exercise the Darwin ABI. Linux verification covers source drift only. |

## Reviewed source digests

- `packages/compiler/register.mjs` `5ec035ede1c0e387a6d60c712ea09b68fb891d341eecc0c4491631d188908943`
- `typescript/tsc/internal/fswatch/fsevents_darwin.go` `269e46dedf508789651c33f16dcbcdf4171e79fe09f0ddda4b0e6ac23913fc82`
- `typescript/tsc/internal/fswatch/fsevents_darwin_ffi.go` `b5d29aeb51a6707bf851071139e94202c09babecb32ce2fa33664bc0870f110e`
- `typescript/tsc/internal/fswatch/fsevents_darwin_ffi.s` `d4ea987fa7d5ebd778385b9b1c24df975edda7664085afb27491fe5688a555d9`
- `typescript/tsc/internal/fswatch/fsevents_darwin_ffi_amd64.s` `6fc820ddb3042e9fdf1c6d1dd86431870f79063837f67c0375d891d217891f1a`
- `typescript/tsc/internal/fswatch/fsevents_darwin_ffi_arm64.s` `5da333297516f56002f152c913b4882ddf87158c27c8a7bfa693b317639b1d85`
- `typescript/tsc/internal/vibelang/sql_expr_parser.go` `d3aebd5739d38615a88eab34db41e76c1e55b0914ac151ee710798356d1c6049`
- `typescript/tsc/internal/vibelang/sql_parser.go` `e6b6f0619ea1f1057e71b5dce61a2276740e59f7997611153be085bdb296294e`
- `typescript/tsc/internal/vibelangmapper/emit.go` `2555f9e3e9b14df9d5422bbfc7526c729f41545777eb34b7c11179787c240c7e`
- `typescript/tsc/internal/vibelangmapper/names.go` `950304a8873c0e011cfc11b45cbd47d4f947590d5d4a62b9f17a7efec7e2a3c6`
