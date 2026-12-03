# VibeLang blocks and definitions

```vibe
export const answer: number = 42
```

```vibe
export const wrong: number = "forty-two"
```

```lang language.lang
language tiny { runtime "tiny" }

file "*.tiny" { virtual main.ts = tiny(self) }
```

```lang language.lang
language Bad { runtime "tiny"; codes "lk" }

file "*.tiny" { virtual main.ts = Bad(self) }
```

```ts
const notADefinition: number = 1 // a ts block is not checked; definitions are lang blocks
```
