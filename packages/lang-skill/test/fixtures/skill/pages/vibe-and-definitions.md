# VibeLang blocks and definitions

```vibe
export const answer: number = 42
```

```vibe
export const wrong: number = "forty-two"
```

```ts language.ts
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({ kit: 1, name: "tiny", extension: ".tiny", runtime: { module: "tiny" }, forms: {} })
```

```ts language.ts
import { defineLanguage } from "vibelang-lang"

export default defineLanguage({ kit: 1, name: "Bad Name", extension: "tiny", runtime: { module: "tiny" } })
```

```ts
const notADefinition: number = 1 // a ts block without language.ts in its info string is not checked
```
