# convert-repo: a durable conversion flow

Turns an existing repository into a language built with the VibeLang language kit. A "Convert my repo" issue (`.github/ISSUE_TEMPLATE/convert-my-repo.yml`, label `convert-request`) names the repository, the goal of the language, one slice to port first and the repository's test command. The flow drafts the repository's ontology as a language definition, checks it, scaffolds the language package, ports the slice, verifies the result and commits it to a bookmark. It never pushes; the pull request is opened from the bookmark by the host.

Status: prototype. The tests (`test/flow.test.mjs`) execute the flow on the in-memory engine, from a payload and from the issue event the trigger delivers, and on the local durable host (`bun .smithers/flows/host.ts convert-repo`), where it runs every step up to `Record`. The proof (`scripts/lang-kit/proof/convert-repo.mjs`) also converts two real repositories cloned over https with their own test commands. Not exercised here: the hosted engine, the `Record` step's commit (it needs jj), opening the pull request, and a live agent (the agents are scripted, and the scripted ports port no code of the repository).

## Payload

Exactly what `payloadFromIssue(body)` in `steps/payload.mjs` returns for the issue's rendered body:

```json
{ "repository": "https://github.com/you/chat-client", "goal": "Declare support threads and turns.", "slice": "threads", "testCommand": "npm test" }
```

`payloadFromIssue` reads the `### <Label>` sections GitHub renders from the form (`Repository`, `Goal`, `Slice`, `Test command`) and returns `{ error }` for a missing field, a value that is not a repository URL, a test command that is not one plain command line, or a refused repository.

The trigger is `issue.labeled:convert-request` in `.smithers/FACTORY.ts`, and a trigger starts a flow with its event. So the flow's payload is either the object above or that event, the GitHub `issues` event (`{ action, issue: { number, body, labels }, label, repository, sender, ... }`, as in `test/fixtures/github/issues-labeled.json`): every step turns the event into the payload with `payloadFromEvent`, which reads the issue body (the event's own `repository` object, the repository the issue was filed in, is not the one converted); it refuses an issue that does not carry the `convert-request` label. Both name the same run directory. `bun .smithers/flows/host.ts convert-repo` takes either as `--data`, or reads the event from the file `GITHUB_EVENT_PATH` names.

## Steps

| Step | What it does | Gate |
| --- | --- | --- |
| `ReadRepo` | Copies a local directory or clones the URL into `repo/`, then writes `inventory.json`: exported types, schemas, services, errors and functions (`.vibe` files through the compiler's `vibelang --estree`, `.ts` files through a pass over `export` lines), entry points from every `package.json`, and the sha256 of every test and source file. Keeps every source file as it is before the port in `before/`. Installs the dependencies with the lockfile's package manager (`bun install --frozen-lockfile`, `pnpm install --frozen-lockfile`, `yarn install`, `npm ci`, else `npm install`), always without lifecycle scripts, then runs the test command once. | The install and the test command pass before any change. |
| `DraftOntology` | Writes `prompts/draft-ontology.1.md`, which starts with the full text of the `codebase-to-language` skill (`packages/lang-skill/skills/codebase-to-language/SKILL.md`), and asks the agent for an ontology-only `language.ts` (`forms: {}`). | |
| `Gate` | Loads the draft in a child process and checks it: `validateDefinition` (`LK03xx`), ontology-only (`CR0001`), then `vibe-lang check --json` (ontology structure, capability patterns). A rejected draft goes back to the agent with the diagnostics JSON; at most three drafts in all. Writes `gate.json` and the accepted `language.ts`. | No error diagnostic. |
| `Scaffold` | `node packages/create-vibelang/bin/create-vibelang.mjs language --lang <name> [--ext <ext>] --no-install --no-git`, puts the accepted ontology in as `language.ts`, removes the template's `greet` example, and links `node_modules` to the checkout's kit install (the kit packages are unpublished). | |
| `PortSlice` | The agent ports the slice into the language repository (forms, the runtime types in `src/index.vibe`, a real example, its golden, the README), working beside a copy of the original repository. At most three attempts. Writes `port.json`, which also lists the copy's source files the port changed, added or removed. | The test command passes in the copy, every original test file has its recorded sha256, the language checks, and its `language.ts` keeps the accepted ontology: every object type, field (kind, type, list, required), link, enum value, action (object, tier, capabilities) and rule code. A form's declaration name may take the place of an object's key field. |
| `Verify` | The language repository's own `build` and `test` scripts, with its `node_modules/.bin` on `PATH`. Writes `verify.json`. | Both exit 0. |
| `Record` | `jj git init` when needed, `jj commit`, `jj bookmark set convert/<name>`. Never pushes. | jj is installed. |
| `Report` | Writes `report.md`, the pull request body: before, the slice's exports and source; after, the language, its examples and the port as a unified diff (the language repository against the scaffold, then every source file of the copy the port changed, added or removed, against its copy in `before/`, also in `port.diff`). Copies the `explainer.html` the language's build generated. | |

## The run directory

`$CONVERT_RUNS/<repository>-<hash of the payload>/` (default `.flows/convert-repo/` in this checkout, which is gitignored). The same payload always gets the same directory. Each step writes `outcomes/<step>.json` when it finishes; an execution over a directory that already holds a step's outcome returns it with `resumed: true` and does not run the step again, and a step whose predecessor has not finished refuses to start. To redo a step, delete its outcome and the outcomes after it.

```
inventory.json  before/  prompts/  draft/  gate.json  language.ts  scaffold/  language/  port.json  verify.json
report.md  port.diff  explainer.html  logs/  outcomes/  repo/
```

## The agent seam

`CONVERT_AGENT` is a shell command that reads its prompt on stdin, such as a coding agent's non-interactive mode. The prompt's path is also in `CONVERT_PROMPT`; `CONVERT_STEP` and `CONVERT_ATTEMPT` say which call it is; `CONVERT_OUTPUT` is the file DraftOntology must write; PortSlice gets `CONVERT_LANGUAGE` (its working directory) and `CONVERT_REPO` (the copy of the original repository). Without an agent, DraftOntology accepts a `draft/language.ts` written by hand and stops otherwise with the prompt's path. The tests use `test/fixtures/agent/agent.sh`, a scripted agent; the proof's conversions of fucorytweetlang and eth-lang use `test/fixtures/agent/real/agent.sh`, whose drafts were written for those repositories and whose ports are the kit's own fixture languages.

The settings are environment variables read when the flow starts: `CONVERT_AGENT`, `CONVERT_RUNS` and `CONVERT_SANDBOX_HOST`.

## The guard

A repository whose URL, or any `package.json` in it, names elizaOS, `eliza` or `@elizaos/` is refused unless the host declares that it is a Cloudflare Sandbox (`CONVERT_SANDBOX_HOST=cloudflare-sandbox`). `payloadFromIssue` refuses such a URL, `ReadRepo` refuses it before cloning and refuses (and deletes) a copy whose `package.json` names it before anything is installed or run.

The test command comes from a public issue, so it must be one plain command line: words, paths, globs and `NAME=value` settings. Shell syntax (`;`, `|`, `&`, `$`, backquotes, quotes, redirections, `~`, a backslash) is refused by `payloadFromIssue` and again by every step, so a request cannot chain a command of its own onto a repository's tests.

What the guard does not do: the repository's own code still runs on the host that runs the flow (its tests, and the dependencies they load; installs skip lifecycle scripts). Only a sandboxed host contains that, and `CONVERT_SANDBOX_HOST` is a declaration the flow cannot verify.

## Run it

```sh
sh scripts/lang-kit/install.sh --runtime
(cd .smithers && bun install --frozen-lockfile)
node --test .smithers/flows/convert-repo/test/steps.test.mjs .smithers/flows/convert-repo/test/flow.test.mjs
CONVERT_AGENT='<agent command>' bun .smithers/flows/host.ts convert-repo --data '<payload or issue event JSON>'
```

The steps run alone through `flowStep(step, payload, options)` in `steps/index.mjs`; `flow.ts` chains the same steps as actions with `Node.capture` and `Node.andThen` and exports `implementations` so a host or a test can replace one (the flow test replaces `Record`, which needs jj, with `skipStep`).
