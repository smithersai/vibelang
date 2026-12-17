---
name: vibelang
description: Work in TypeScript projects that use the VibeLang compiler and optional project-selected syntax plugins.
---

Read tsconfig.json and the project's package scripts. Use ordinary TypeScript and its standard library. If the project has vibe.config.json, resolve only the named plugins and consult their own documentation for syntax and setup. Run the local vibe --noEmit for type checks and vibe for emission. Run an entry point with vibe run src/index.ts. The development compiler uses upstream TypeScript 6.0.3.
