# X thread

Eight posts, each within 280 characters. Post 3 attaches an image of the Release workflow from the [announcement](announcement.md).

**1**

Vibe alpha is out.

Vibe is TypeScript for agents: durable workflows, typed errors the compiler checks and structured concurrency, in TypeScript syntax.

It compiles to JavaScript. Your .ts files and npm packages keep working.

npm create vibelang@latest my-app

**2**

An agent's program calls models, tools and people. Calls fail. Runs last hours.

TypeScript doesn't infer the exceptions a function throws into its type, and nothing owns a Promise. Vibe puts errors and concurrency in the language, where the compiler checks them.

**3**

A `task` is a journaled step. A `workflow` is a plan over tasks.

This one waits up to six hours for approval and deploys only if approved. On the SQLite-backed engine a crashed run resumes. A step whose result was recorded isn't run again. Others repeat: send an idempotency key.

[image: the Release workflow, 14 lines]

**4**

A workflow has to replay the same way twice, so the compiler rejects one that reads the clock (EK5505), loops (EK5506) or runs anything but a step or a durable wait (EK5504).

That work goes in a task.

**5**

Errors are typed. `error` declares a failure, `throw` raises it, and the compiler puts the expected failures a function can raise in its type.

Leave a case out of a `match` and the compiler names it.

**6**

For the agent's own safety:

- a task declares its capabilities, and the runtime enforces the ceiling
- a step holds a placeholder for a secret, never the value
- `vibe eval` scores *.eval.vibe files against a committed baseline and exits 1 when a gate fails

**7**

Coding agents are users too. The package ships a skill with every form, rule and idiom in 4,713 tokens.

npx vibelang agents init

**8**

Alpha: not for production. The language will change. Durable workflows are experimental and opt-in.

The repo has 4,033 acceptance cases and 905 fuzz targets. What they prove: https://vibelang.sh/trust

Docs: https://vibelang.sh
Code: https://github.com/smithersai/vibelang
