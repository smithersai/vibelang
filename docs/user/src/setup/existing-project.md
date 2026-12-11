# Use VibeLang in an existing project

Install the development compiler tarball as a dev dependency in a project with a `tsconfig.json`:

```sh
npm install --save-dev /path/to/vibelang-0.1.0-dev.0.tgz
npx --no-install vibe --noEmit
```

The default compiler uses stock TypeScript 6.0.3. Keep your existing source files, module imports and runtime. Projects that rely on newer TypeScript features should verify their compiler compatibility before switching.

When you need additional syntax, install its package and list it in a [language configuration](language-plugins.md). For projects created with the published 0.0.x tools, consult the [previous documentation](https://github.com/smithersai/vibelang/tree/maintenance/0.0.x/docs/user/src).
