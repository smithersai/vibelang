# convert-repo: a durable conversion flow

Turns an existing repository into a language built with the VibeLang language kit. A "Convert my repo" issue (`.github/ISSUE_TEMPLATE/convert-my-repo.yml`, label `convert-request`) names the repository, the goal of the language, one slice to port first and the repository's test command. The flow drafts the repository's ontology as a language definition, checks it, scaffolds the language package, ports the slice, verifies the result and commits it to a bookmark. It never pushes; the pull request is opened from the bookmark by the host.

Status: prototype. The flow executes on the in-memory engine in its tests (`test/flow.test.mjs`); the hosted engine, the `Record` step's commit (it needs jj), opening the pull request and a live agent are not exercised here.

## Payload

Exactly what `payloadFromIssue(body)` in `steps/payload.mjs` returns for the issue's rendered body:

```json
{ "repository": "https://github.com/you/chat-client", "goal": "Declare support threads and turns.", "slice": "threads", "testCommand": "npm test" }
```

`payloadFromIssue` reads the `### <Label>` sections GitHub renders from the form (`Repository`, `Goal`, `Slice`, `Test command`) and returns `{ error }` for a missing field, a value that is not a repository URL, or a refused repository. The trigger is `issue.labeled:convert-request` in `.smithers/FACTORY.ts`.

## Steps

| Step | What it does | Gate |
| --- | --- | --- |
| `ReadRepo` | Copies a local directory or clones the URL into `repo/`, then writes `inventory.json`: exported types, schemas, services, errors and functions (`.vibe` files through the compiler's `vibelang --estree`, `.ts` files through a pass over `export` lines), entry points from every `package.json`, and the sha256 of every test file. Runs the test command once. | The test command passes before any change. |
| `DraftOntology` | Writes `prompts/draft-ontology.1.md`, which starts with the full text of the `codebase-to-language` skill (`packages/lang-skill/skills/codebase-to-language/SKILL.md`), and asks the agent for an ontology-only `language.ts` (`forms: {}`). | |
| `Gate` | Loads the draft in a child process and checks it: `validateDefinition` (`LK03xx`), ontology-only (`CR0001`), then `vibe-lang check --json` (ontology structure, capability patterns). A rejected draft goes back to the agent with the diagnostics JSON; at most three drafts in all. Writes `gate.json` and the accepted `language.ts`. | No error diagnostic. |
| `Scaffold` | `node packages/create-vibelang/bin/create-vibelang.mjs language --lang <name> [--ext <ext>] --no-install --no-git`, puts the accepted ontology in as `language.ts`, removes the template's `greet` example, and links `node_modules` to the checkout's kit install (the kit packages are unpublished). | |
| `PortSlice` | The agent ports the slice into the language repository (forms, the runtime types in `src/index.vibe`, a real example, its golden, the README), working beside a copy of the original repository. At most three attempts. Writes `port.json`. | The test command passes in the copy, every original test file has its recorded sha256, and the language checks. |
| `Verify` | The language repository's own `build` and `test` scripts, with its `node_modules/.bin` on `PATH`. Writes `verify.json`. | Both exit 0. |
| `Record` | `jj git init` when needed, `jj commit`, `jj bookmark set convert/<name>`. Never pushes. | jj is installed. |
| `Report` | Writes `report.md`, the pull request body with the repository before and the language after, and copies the `explainer.html` the language's build generated. | |

## The run directory

`$CONVERT_RUNS/<repository>-<hash of the payload>/` (default `.flows/convert-repo/` in this checkout, which is gitignored). The same payload always gets the same directory. Each step writes `outcomes/<step>.json` when it finishes; an execution over a directory that already holds a step's outcome returns it with `resumed: true` and does not run the step again, and a step whose predecessor has not finished refuses to start. To redo a step, delete its outcome and the outcomes after it.

```
inventory.json  prompts/  draft/  gate.json  language.ts  language/  port.json  verify.json
report.md  explainer.html  logs/  outcomes/  repo/
```

## The agent seam

`CONVERT_AGENT` is a shell command that reads its prompt on stdin, such as a coding agent's non-interactive mode. The prompt's path is also in `CONVERT_PROMPT`; `CONVERT_STEP` and `CONVERT_ATTEMPT` say which call it is; `CONVERT_OUTPUT` is the file DraftOntology must write; PortSlice gets `CONVERT_LANGUAGE` (its working directory) and `CONVERT_REPO` (the copy of the original repository). Without an agent, DraftOntology accepts a `draft/language.ts` written by hand and stops otherwise with the prompt's path. The tests use `test/fixtures/agent/agent.sh`, a scripted agent.

The settings are environment variables read when the flow starts: `CONVERT_AGENT`, `CONVERT_RUNS` and `CONVERT_SANDBOX_HOST`.

## The guard

A repository whose URL, or any `package.json` in it, names elizaOS, `eliza` or `@elizaos/` is refused unless the host declares that it is a Cloudflare Sandbox (`CONVERT_SANDBOX_HOST=cloudflare-sandbox`). `payloadFromIssue` refuses such a URL, `ReadRepo` refuses it before cloning and refuses (and deletes) a copy whose `package.json` names it before anything is installed or run.

## Run it

```sh
sh scripts/lang-kit/install.sh --runtime
(cd .smithers && bun install --frozen-lockfile)
node --test .smithers/flows/convert-repo/test/steps.test.mjs .smithers/flows/convert-repo/test/flow.test.mjs
```

The steps run alone through `flowStep(step, payload, options)` in `steps/index.mjs`; `flow.ts` chains the same steps as actions with `Node.capture` and `Node.andThen` and exports `implementations` so a host or a test can replace one (the flow test replaces `Record`, which needs jj, with `skipStep`).
