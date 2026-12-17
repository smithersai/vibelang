# Start with TypeScript

A new VibeLang project starts with ordinary TypeScript. Your source files, imports, types, and runtime work the same way they do in a TypeScript project.

Save the following as `src/index.ts`:

```ts
export function greeting(name: string): string {
  return `Hello, ${name}!`
}

console.log(greeting("world"))
```

Put a `tsconfig.json` beside the `src` directory:

```json
{
  "compilerOptions": {
    "strict": true,
    "module": "NodeNext",
    "target": "ES2022",
    "outDir": "dist",
    "rootDir": "src"
  },
  "include": ["src"]
}
```

To install the development compiler, follow [Create a TypeScript project](setup/new-project.md) or [Use an existing project](setup/existing-project.md). Then run these commands from the project directory.

```sh
npx --no-install vibe --noEmit
npx --no-install vibe
node dist/index.js
```

The program prints `Hello, world!`. Change the argument to `42` and run the first command again. TypeScript reports that a number cannot be passed to a parameter of type `string`.

To add syntax for a particular project, follow [Language plugins](setup/language-plugins.md). This guide describes the development compiler. The published 0.0.x line uses the earlier design.
