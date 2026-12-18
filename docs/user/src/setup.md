# Set up VibeLang

The development compiler starts with stock TypeScript 6.0.3. A new project uses `.ts` files and a standard `tsconfig.json`. It needs no plugins or additional runtime.

## Choose your compiler

The npm `latest` tag still installs the legacy 0.0.x compiler. Keep existing 0.0.x applications on their pinned version and use the [legacy setup guide](https://github.com/smithersai/vibelang/blob/maintenance/0.0.x/docs/user/src/setup.md).

For the modular compiler, use Node 22.24.0 (22.x), Node 24.24.0 (24.x) or Node 26.15.1 or later. Get the development source with Git.

```sh
git clone https://github.com/smithersai/vibelang.git
cd vibelang
```

- [Create a TypeScript project](setup/new-project.md) to build the starter and compiler from this checkout.
- For an [existing project](setup/existing-project.md), run `npm pack ./packages/compiler` in the checkout and install that tarball in your project.

## Check the project

Run `npx --no-install vibe --noEmit` from the project directory. Follow the [first lesson](001-onboarding.md) to compile and run a TypeScript example.

## Choose optional syntax

Install and list only the [language plugins](setup/language-plugins.md) you need in `vibe.config.json` beside `tsconfig.json`. Effect syntax and Smithers workflows are separate plugins. Leave the file out for ordinary TypeScript.

For coding agents, read the [compiler skill](/SKILL.md) and [project instructions](setup/coding-agents.md).
