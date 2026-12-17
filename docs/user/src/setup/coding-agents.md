# Coding agents

Start with the project's `package.json` and `tsconfig.json`. The modular compiler checks ordinary TypeScript by default. If the project has a `vibe.config.json`, read its presets and consult the documentation for each enabled [language plugin](language-plugins.md). An installed package alone does not enable its syntax.

## Give an agent the compiler skill

Read [SKILL.md](/SKILL.md) directly or install the skill from the repository.

```sh
npx skills add smithersai/vibelang --skill vibelang
```

The repository keeps the skill at `packages/compiler/skills/vibelang/SKILL.md`. For a project pinned to a specific compiler, use the matching `node_modules/vibelang/skills/vibelang/SKILL.md` from that installation. The [legacy 0.0.x agent guide](https://github.com/smithersai/vibelang/blob/maintenance/0.0.x/docs/user/src/setup/coding-agents.md) covers the older toolchain.

## Check changes

Run the project's check script or `npx --no-install vibe --noEmit` from the project directory. Use the [compiler commands](vibelang-cli.md) to build or run an entry point.
