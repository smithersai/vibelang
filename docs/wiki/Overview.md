---
title: VibeLang Repository Wiki
tags: [overview, vibelang, smithers-cloud, world-model]
---

# VibeLang Repository Wiki

VibeLang lets you **vibe your own language on TypeScript** — so domain code reads like a concise spec, runs on Effect 4, and keeps the entire TypeScript ecosystem intact (`TypeScript -> Effect -> Vibe -> Your Lang`). Its built-in `.vibe` language is the base Effect DSL (typed errors, services, `brand` declarations, structured concurrency, and experimental durable workflows), compiled by a Go TypeScript 7 fork alongside `.ts` files with full LSP, formatter, and bundler tooling.

This Obsidian-compatible knowledge base is the shared source of truth for humans and agents working on `smithersai/vibelang` through Smithers Cloud (`https://smithers.sh/smithersai/vibelang/-/wiki`).

## World Model Map

```
               ┌────────────────────────────────────┐
               │   smithers.sh/smithersai/vibelang  │
               │   Personalized UI + Cloud MCP      │
               └──────────┬─────────────┬───────────┘
                          │             │
        ┌─────────────────▼──┐       ┌──▼──────────────────┐
        │  Obsidian Wiki     │       │  5,709-Target Graph │
        │  & Mythical History│       │  build.smithers.sh  │
        └─────────┬──────────┘       └──┬──────────────────┘
                  │                     │
        ┌─────────▼─────────────────────▼──────────────────┐
        │  Go TypeScript 7 Compiler + Effect 4 Runtime     │
        │  4,254 acceptance cases · 987 Go fuzz targets    │
        └─────────────────────────┬────────────────────────┘
                                  │ Merge to main
                                  ▼
        ┌──────────────────────────────────────────────────┐
        │  GitHub Mirror -> npm Release + vibelang.sh Docs │
        └──────────────────────────────────────────────────┘
```

## Start Here

- **Origin and Chronicle**: [[Mythical-History|The Mythical History of VibeLang]]
- **Compiler and Tooling**: [[Compiler-Pipeline|Go TypeScript 7 Compiler Pipeline]], [[Language-Design-and-EK-Diagnostics|Language Design and EK Diagnostics]], [[Continuation-Kernel|Continuation Kernel and Effect 4 Runtime]], and [[Editor-LSP-and-Tooling|Editor, LSP, and Tooling Ecosystem]]
- **Build and Cache**: [[Build-Graph-and-Cache|5,709-Target Build Graph and Shared Object Store]]
- **Coding Factory**: [[Smithers-Cloud-Setup|Smithers Cloud Public Factory Setup]], [[Trust-and-Cache-Model|Trust and Cache Model]], [[Backpressure-and-Uphill|Lighthouse Backpressure Audit]], [[Sandbox-and-MCP-Playbook|Sandbox and Cloud MCP Playbook]], [[Public-Roadmap-and-Open-Factory-Issues|Public Roadmap and Open Factory Issues]], and [[Agent-Workflow-Guide|Cloud MCP Agent Workflow Guide]]
- **Governance and Releases**: [[VIP-and-Decision-Log|VIPs and Specification Grading]] and [[Release-and-Security|Automated Releases, Docs Deploy, and Trust Boundaries]]

## Key Numbers

| Dimension | Current Measure | Source of Truth |
| --- | --- | --- |
| Build and test targets | 5,709 | `.smithers/WORKSPACE.ts`, `PACKAGE.ts` |
| Compiler acceptance cases | 4,254 | `typescript/vibelang/cases/` |
| Go fuzz targets | 987 | `typescript/tsc/internal/vibelangfuzz/` |
| Language proposals | VIP-0001 through VIP-0084 | `docs/design/vips/` |
| Published platform binaries | 6 (macOS, Linux, Windows on arm64 and x64) | `scripts/release/build-binaries.sh` |
| Published npm packages | 12 tarballs + VS Code VSIX | `scripts/release/make-packages.mjs` |

## How VibeLang Fits in the Smithers Ecosystem

VibeLang works standalone on TypeScript and Effect 4, and also serves as the language layer across the [Smithers ecosystem](https://smithers.sh) (`smithersai/*`):

| Component | Role | Link |
| --- | --- | --- |
| **Smithers** | Core durable TypeScript and VibeLang workflow engine, build-system caching (`smthrs` CLI), approvals, and Cloud MCP | [smithers.sh](https://smithers.sh) (`smithersai/smithers`) |
| **VibeLang** | Domain language compiler on TypeScript and Effect; compiles `.vibe` and custom dialects to Effect JS and powers VibeLang durable flows in Smithers | [vibelang.sh](https://vibelang.sh) (`smithersai/vibelang`) |
| **Smithers CI** | Kernel-recorded incremental CI, replay parity, generated cached workflows, and Lighthouse backpressure audits | [ci.smithers.sh](https://ci.smithers.sh) (`smithersai/smithers-ci`) |
| **Smithers Action** | Official GitHub Action delegating GitHub CI checks to Smithers Cloud | `smithersai/action` |
| **Hub** | Platform-agnostic Layer 1 CitC VCS Hub written in Effect 4 and VibeLang | `smithersai/hub` |
| **Agent Runtime Primitives** | `zmux` (Zig PTY multiplexer) -> `claude-p` (Claude Code PTY driver), Dub / `dangerouslyusebrowser` ([dangerouslyusebrowser.smithers.sh](https://dangerouslyusebrowser.smithers.sh)), `ghostty-effect`, `webui`, `smithers-fusions` | `smithersai/*` |
