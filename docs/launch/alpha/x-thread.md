# X thread

Eight posts, each within the length of one X post. Post 3 attaches an image of the Release workflow from the [launch post](../../user/src/blog/vibe-alpha.md).

**1**

Vibe alpha is out with the real message.

Vibe lets you vibe your own language on TypeScript, so domain code reads like a spec, runs on Effect, and keeps the TypeScript ecosystem.

Your .ts files, editor, and npm packages keep working.

npm create vibelang@latest my-app

**2**

Teams invent shared vocabulary; codebases trap it in prose docs. Agents flip the economics: tailored languages are cheap, and fresh agents need compiler errors, not markdown.

TypeScript doesn't infer the exceptions a function throws; `.vibe` puts errors in the language.

**3**

`.vibe` is the built-in base DSL, including `task` + `workflow`.

This one waits up to six hours for approval and deploys only if approved. On the SQLite engine a crashed run resumes. A step whose result was recorded isn't run again; send an idempotency key.

[image: the Release workflow]

**4**

Stack your own language on top (TypeScript -> Effect -> Vibe -> Your Lang):

- `brand` (VIP-83) for refined domain primitives with `is` narrowing
- line-for-line `.vibe` front ends like `onto` and `fucorytweetlang`
- VIP-84 proposes registering file types in tsconfig

**5**

Errors are typed in the base layer too. `error` declares a failure, `throw` raises it, and the compiler puts the expected failures a function can raise in its type.

Leave a case out of a `match` and the compiler names it.

**6**

For agent workflows built on `.vibe`:

- a task declares its capabilities, and the runtime enforces the ceiling
- a step holds a placeholder for a secret, never the value
- `vibe eval` scores *.eval.vibe files against a committed baseline and exits 1 when a gate fails

**7**

Coding agents are users too. The `vibelang` package ships a skill with every form, rule and idiom in 5,148 tokens.

npx vibelang agents init

Guide to building your own domain language: https://vibelang.sh/vibelang-features/vibe-a-lang

**8**

Alpha: not for production. The language will change. Durable workflows are experimental and opt-in.

The repo has 4,255 acceptance cases and 954 fuzz targets. What they prove: https://vibelang.sh/trust

Docs: https://vibelang.sh
Code: https://github.com/smithersai/vibelang
