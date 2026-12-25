An import ending in `.ts` could run even when the project rejected it. `vibe run` now respects TypeScript’s extension settings and reports TS5097 before any code runs.
