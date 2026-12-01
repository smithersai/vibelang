# Standard-library export coverage, 2026-11-30

Every runtime value the `Experimental` modules of VIP-58 (Capability), VIP-61 (Trigger, WorkQueue), VIP-67 (Sandbox), VIP-68 (Secrets), VIP-69 (Eval, Scorer), VIP-70 (Fuzz, FuzzSimulation), VIP-71 (Test), VIP-72 (Otlp, Logger) and VIP-73 (Patterns) export, with the tests that exercise it. Types have no runtime form and are not listed.

**How it was made.** `packages/runtime/tests/support/stdlib-coverage.ts` imports each module from `dist`, lists its exports, and finds the `test(…)` and `it(…)` blocks under `packages/runtime/tests/` whose body names `Module.export`, the error's `_tag`, or (for Patterns) the pattern's module path. "Tests" counts those blocks, and the last column names up to two. "(via file helper)" means the name appears only in a helper shared by the file's tests. Rows marked **yes** were matched by hand because the tests reach the export another way (a destructured name, an internal import, a service read by an accessor). Rows marked **identity** are brand constants.

Naming an export in a test body is evidence that a test calls it, not proof that every behavior the VIP states is asserted. The VIP's numbered rules are tested by the files the rows name; the Status line of each VIP lists what is still partial.

| VIP | Export | Tests | Where |
| --- | --- | --- | --- |
| 58 | `Capability.GrantJournal` | 5 | `capability-edges.test.ts`: a remembered answer is in the journal and applied, or in neither<br>`capability-grants.test.ts`: a journaled store writes a remembered grant before it takes effect, and a later store star |
| 58 | `Capability.GrantStore` | 4 | `capability-guard.test.ts`: a guard inside a grant store still obeys the store, and every store is asked once<br>`capability-grants.test.ts`: an interrupted operation stops waiting, and closing the store refuses the rest |
| 58 | `Capability.PermissionDenied` | 12 | `experimental-runtimes.test.ts`: ${platform === "node" ? "Node" : "Bun"} runs the experimental services from its platform b<br>`durable-capabilities.test.ts`: workflow capabilities ceiling narrows tasks and a broader task ceiling cannot widen it |
| 58 | `Capability.PermissionRequired` | 11 | `capability-guard.test.ts`: VIP-58's example: the read succeeds and the write fails, because no rule allows fs:write<br>`capability-guard.test.ts`: a guard inside a guard only narrows, for services and for explicit checks |
| 58 | `Capability.TypeId` | identity | A brand constant with no behavior of its own. |
| 58 | `Capability.actions` | 1 | `capability.test.ts`: actions are a closed list of eighteen, nine of them jj actions |
| 58 | `Capability.attenuate` | 9 | `capability-edges.test.ts`: a ceiling travels in the context: a context captured outside an attenuate carries the oute<br>`durable-capabilities.test.ts`: task capabilities enforce a ceiling: [] denies every guarded operation, narrowed allows su |
| 58 | `Capability.ceiling` | 1 | `capability-grants.test.ts`: a ceiling only narrows: groups intersect, an empty one forbids everything, and none grants |
| 58 | `Capability.check` | 21 | `capability-edges.test.ts`: a path with an empty segment names the path without it<br>`capability-edges.test.ts`: a layer provided again further in is built again, inside everything between |
| 58 | `Capability.denied` | 5 | `capability-edges.test.ts`: a network grant does not read a local file: a `file:` URL is refused, direct or by redirec<br>`capability-edges.test.ts`: a request is sent where its URL says: a `RequestInit` member outside the Fetch standard is |
| 58 | `Capability.evaluate` | 16 | `capability-edges.test.ts`: `?` matches one character, whatever its code point<br>`capability-edges.test.ts`: a path with an empty segment names the path without it |
| 58 | `Capability.format` | 12 | `capability-edges.test.ts`: the command that runs is the command that was asked about<br>`durable-capabilities.test.ts`: task capabilities enforce a ceiling: [] denies every guarded operation, narrowed allows su |
| 58 | `Capability.grantStore` | 19 | `capability-edges.test.ts`: a path with an empty segment names the path without it<br>`capability-edges.test.ts`: a layer provided again further in is built again, inside everything between |
| 58 | `Capability.guard` | 14 | `capability-edges.test.ts`: a layer provided again further in is built again, inside everything between<br>`capability-edges.test.ts`: guards combine by nesting: merged side by side, the later one replaces the earlier |
| 58 | `Capability.journaled` | 5 | `capability-edges.test.ts`: a remembered answer is in the journal and applied, or in neither<br>`capability-grants.test.ts`: a journaled store writes a remembered grant before it takes effect, and a later store star |
| 58 | `Capability.make` | 30 | `capability-edges.test.ts`: extra slashes never turn a denied path into another answer<br>`capability-edges.test.ts`: a rule written in any spelling of a URL selects the request for it |
| 58 | `Capability.matches` | 7 | `capability-edges.test.ts`: `?` matches one character, whatever its code point<br>`capability.test.ts`: patterns: a namespace, every action, and the bare star |
| 58 | `Capability.parse` | 2 | `capability.test.ts`: text form: the action is the first two parts and the resource keeps its colons<br>`capability.test.ts`: actions are a closed list of eighteen, nine of them jj actions |
| 58 | `Capability.parsePattern` | 1 | `capability.test.ts`: patterns: a namespace, every action, and the bare star |
| 58 | `Capability.pending` | 14 | `capability-edges.test.ts`: the command that runs is the command that was asked about<br>`capability-edges.test.ts`: a remembered answer is in the journal and applied, or in neither |
| 58 | `Capability.reply` | 16 | `capability-edges.test.ts`: the command that runs is the command that was asked about<br>`capability-edges.test.ts`: a remembered answer is in the journal and applied, or in neither |
| 58 | `Capability.required` | 2 | `durable-capabilities.test.ts`: task capabilities enforce a ceiling: [] denies every guarded operation, narrowed allows su<br>`capability.test.ts`: a refusal travels in a PlatformError and reads back out |
| 58 | `Capability.tierOf` | 1 | `capability.test.ts`: tiers follow VIP-58's table |
| 58 | `Capability.toPlatformError` | 1 | `capability.test.ts`: a refusal travels in a PlatformError and reads back out |
| 61 | `Trigger.Runner` | 4 | `trigger-webhook.test.ts`: a runner that fails answers 503<br>`trigger-webhook.test.ts`: a runner that cannot deliver answers 503 |
| 61 | `Trigger.TriggerError` | 3 | `trigger-webhook.test.ts`: a runner that fails answers 503<br>`trigger-webhook.test.ts`: a runner that cannot deliver answers 503 |
| 61 | `Trigger.TriggerStore` | 6 (via file helper) | `trigger-sql.test.ts`: ${name} store: register inserts once and a changed schedule moves the watermark and is rec<br>`trigger-sql.test.ts`: ${name} store: rescheduling drops buffered and unstarted occurrences and preserves launche |
| 61 | `Trigger.TypeId` | identity | A brand constant with no behavior of its own. |
| 61 | `Trigger.cron` | 6 | `trigger.test.ts`: overlap: skip drops, buffer-one keeps the newest, supersede cancels the running one<br>`trigger.test.ts`: two hosts over one store launch each occurrence once |
| 61 | `Trigger.fires` | 1 | `trigger-sql.test.ts`: sql: triggers survive their host; a new host after downtime launches one missed occurrence |
| 61 | `Trigger.layer` | 4 | `trigger.test.ts`: a disabled trigger launches nothing and owes nothing once enabled<br>`trigger.test.ts`: property: catch-up launches at most maxCatchUp missed occurrences, and every on-time one,  |
| 61 | `Trigger.layerRunnerDurable` | 4 | `trigger-webhook.test.ts`: a declared workflow starts with the arguments input maps; a wrong argument count answers 4<br>`trigger-webhook.test.ts`: a runner that cannot deliver answers 503 |
| 61 | `Trigger.layerSql` | 2 | `trigger-sql.test.ts`: ${name} store: a write without the lease is refused and changes nothing<br>`trigger-sql.test.ts`: sql: triggers survive their host; a new host after downtime launches one missed occurrence |
| 61 | `Trigger.layerStore` | 2 | `trigger.test.ts`: a disabled trigger launches nothing and owes nothing once enabled<br>`trigger.test.ts`: VIP-61: a trigger grants nothing: a cron-started run has exactly the authority of a run st |
| 61 | `Trigger.makeMemoryStore` | 2 | `trigger.test.ts`: a disabled trigger launches nothing and owes nothing once enabled<br>`trigger-sql.test.ts`: ${name} store: a write without the lease is refused and changes nothing |
| 61 | `Trigger.maxCatchUpLimit` | 1 | `trigger.test.ts`: cron refuses a bad expression, zone, input or bound with a TriggerError |
| 61 | `Trigger.memory` | 1 | `trigger.test.ts`: property: catch-up launches at most maxCatchUp missed occurrences, and every on-time one,  |
| 61 | `Trigger.webhook` | 2 | `trigger-webhook.test.ts`: a declared workflow starts with the arguments input maps; a wrong argument count answers 4<br>`trigger-webhook.test.ts`: property: a signal webhook delivers only a verified request's value, to the run it names |
| 61 | `WorkQueue.TypeId` | identity | A brand constant with no behavior of its own. |
| 61 | `WorkQueue.make` | 2 | `workqueue.test.ts`: property: every item is delivered at least once and answered once<br>`stdlib-exports.test.ts`: VIP-72: record is the journaled form of a log call, scrubbed |
| 61 | `WorkQueue.makeWorker` | 1 | `stdlib-exports.test.ts`: VIP-61: makeWorker serves a queue over WorkQueue.memory for as long as it runs, and refuse |
| 61 | `WorkQueue.memory` | 1 | `stdlib-exports.test.ts`: VIP-61: makeWorker serves a queue over WorkQueue.memory for as long as it runs, and refuse |
| 61 | `WorkQueue.process` | 2 | `workqueue.test.ts`: property: every item is delivered at least once and answered once<br>`stdlib-exports.test.ts`: VIP-61: makeWorker serves a queue over WorkQueue.memory for as long as it runs, and refuse |
| 61 | `WorkQueue.worker` | 3 | `workqueue.test.ts`: a completion the engine refuses is a failed delivery, retried past Effect's ten attempts: <br>`workqueue.test.ts`: a worker with a concurrency below 1 dies when it starts, so nothing is answered |
| 67 | `Sandbox.SandboxError` | 2 | `sandbox.test.ts`: VIP-67 rule 8: the interpreter, a directory, a command prefix and a runner pass the confor<br>`sandbox.test.ts`: VIP-67: a machine that cannot open fails with SandboxError |
| 67 | `Sandbox.TypeId` | identity | A brand constant with no behavior of its own. |
| 67 | `Sandbox.check` | 1 | `sandbox.test.ts`: VIP-67 rule 8: the interpreter, a directory, a command prefix and a runner pass the confor |
| 67 | `Sandbox.cleanupFailures` | 1 | `sandbox.test.ts`: VIP-67 rule 1: a cleanup that fails is reported, never counted as done |
| 67 | `Sandbox.command` | 1 | `sandbox.test.ts`: VIP-67 rule 8: the interpreter, a directory, a command prefix and a runner pass the confor |
| 67 | `Sandbox.container` | 3 | `sandbox.test.ts`: VIP-67: a container is started, reached by exec, and removed when the layer closes<br>`sandbox.test.ts`: VIP-67 rule 1: a cleanup that fails is reported, never counted as done |
| 67 | `Sandbox.directory` | 12 | `sandbox.test.ts`: VIP-67 rule 8: the interpreter, a directory, a command prefix and a runner pass the confor<br>`sandbox.test.ts`: VIP-67: the same code runs unchanged on another machine |
| 67 | `Sandbox.fromRunner` | 1 | `sandbox.test.ts`: VIP-67 rule 8: the interpreter, a directory, a command prefix and a runner pass the confor |
| 67 | `Sandbox.interpreter` | 9 | `sandbox-isolation.property.test.ts`: VIP-67: arguments reach the program unchanged, on a real machine and in the interpreter<br>`sandbox-isolation.property.test.ts`: VIP-67 rule 4: standard input is delivered whole, however it is chunked |
| 67 | `Sandbox.job` | 2 | `sandbox.test.ts`: VIP-67 rule 7: a job starts once by key, outlives its caller's scope, and is collected lat<br>`sandbox.test.ts`: VIP-67 rule 7: a job the machine cannot account for is lost, never rerun; a cancelled job  |
| 67 | `Sandbox.keptVariables` | yes | `sandbox-isolation.property.test.ts` imports it from the internal module: a child's environment holds only kept and declared variables |
| 67 | `Sandbox.kubernetes` | 1 | `sandbox.test.ts`: VIP-67: a Kubernetes Pod is created, waited for, reached by exec, and deleted |
| 67 | `Sandbox.make` | 1 | `sandbox.test.ts`: VIP-67: supervision retires a dead machine, fails the hung command, and retries land on a  |
| 67 | `Sandbox.run` | 2 | `sandbox.test.ts`: VIP-67: run gives the result and what the checkout gained, as a git diff, without touching<br>`sandbox.test.ts`: VIP-67: run inside a repository diffs against its working tree and leaves its index alone |
| 67 | `Sandbox.supervised` | 1 | `sandbox.test.ts`: VIP-67: supervision retires a dead machine, fails the hung command, and retries land on a  |
| 68 | `Secrets.Audit` | 2 | `secrets.test.ts`: VIP-68 rule 5: a request the audit cannot record is not sent, and no entry holds a value<br>`secrets-scrub.property.test.ts`: VIP-68: through the egress, no value of the policy reaches the step, whatever the host ech |
| 68 | `Secrets.AuditUnavailable` | 1 | `secrets.test.ts`: VIP-68 rule 5: a request the audit cannot record is not sent, and no entry holds a value |
| 68 | `Secrets.BindingInvalid` | 1 | `secrets.test.ts`: VIP-68: a binding outside the rules fails the layer |
| 68 | `Secrets.Broken` | 1 | `secrets-exports.test.ts`: VIP-68: an answer whose body breaks off fails with Broken, and requests counts each outcom |
| 68 | `Secrets.Egress` | 1 | `secrets-exports.test.ts`: VIP-68: an answer whose body breaks off fails with Broken, and requests counts each outcom |
| 68 | `Secrets.KeyTooShort` | 1 | `secrets.test.ts`: VIP-68 rule 8: a configured key under 32 characters fails the layer |
| 68 | `Secrets.Refused` | 1 | `secrets-exports.test.ts`: VIP-68: maximumPlaceholders is the most distinct placeholders one request carries |
| 68 | `Secrets.SecretNotBound` | 1 | `secrets.test.ts`: VIP-68: placeholder fails for a name the egress does not bind |
| 68 | `Secrets.SecretUnavailable` | 1 | `secrets-exports.test.ts`: VIP-68: a Vault reveals each value; one that cannot fails the request closed with SecretUn |
| 68 | `Secrets.TypeId` | identity | A brand constant with no behavior of its own. |
| 68 | `Secrets.Unavailable` | 2 | `secrets-exports.test.ts`: VIP-68: valueBytes bounds a stored value; one outside it is never sent<br>`secrets-exports.test.ts`: VIP-68: a Vault reveals each value; one that cannot fails the request closed with SecretUn |
| 68 | `Secrets.Vault` | 1 | `secrets-exports.test.ts`: VIP-68: a Vault reveals each value; one that cannot fails the request closed with SecretUn |
| 68 | `Secrets.egress` | 7 | `secrets.test.ts`: VIP-68 rule 5: a request the audit cannot record is not sent, and no entry holds a value<br>`secrets.test.ts`: VIP-68 rule 8: placeholders are derived from key, scope and name |
| 68 | `Secrets.fixtures` | 5 | `secrets-exports.test.ts`: VIP-68: valueBytes bounds a stored value; one outside it is never sent<br>`secrets.test.ts`: VIP-68 rule 5: a request the audit cannot record is not sent, and no entry holds a value |
| 68 | `Secrets.forward` | 1 | `secrets.test.ts`: VIP-68: forward answers a sandbox's intercepted request, refusals as text with their statu |
| 68 | `Secrets.isHost` | 1 | `secrets-exports.test.ts`: VIP-68: isHost and methods are what a binding accepts |
| 68 | `Secrets.isPlaceholder` | 2 | `secrets.test.ts`: VIP-68 rule 1: the value replaces the placeholder only for a bound host over HTTPS<br>`secrets-durable.test.ts`: VIP-68 rule 8: two durable runs derive different placeholders for one name |
| 68 | `Secrets.maximumHeaderBytes` | 1 | `secrets-exports.test.ts`: VIP-68: maximumHeaderBytes bounds a request's headers after substitution |
| 68 | `Secrets.maximumPlaceholders` | 1 | `secrets-exports.test.ts`: VIP-68: maximumPlaceholders is the most distinct placeholders one request carries |
| 68 | `Secrets.methods` | 1 | `secrets-exports.test.ts`: VIP-68: isHost and methods are what a binding accepts |
| 68 | `Secrets.placeholder` | 17 | `secrets-exports.test.ts`: VIP-68: maximumHeaderBytes bounds a request's headers after substitution<br>`secrets-exports.test.ts`: VIP-68: isHost and methods are what a binding accepts |
| 68 | `Secrets.prefix` | 3 | `secrets.test.ts`: VIP-68 rule 1: the value replaces the placeholder only for a bound host over HTTPS<br>`secrets.test.ts`: VIP-68 rule 6 and the closed refusal list |
| 68 | `Secrets.refusal` | 24 (via file helper) | `secrets-exports.test.ts`: VIP-68: maximumPlaceholders is the most distinct placeholders one request carries<br>`secrets-exports.test.ts`: VIP-68: maximumHeaderBytes bounds a request's headers after substitution |
| 68 | `Secrets.refusals` | 1 | `secrets-exports.test.ts`: VIP-68: maximumPlaceholders is the most distinct placeholders one request carries |
| 68 | `Secrets.requests` | 1 | `secrets-exports.test.ts`: VIP-68: an answer whose body breaks off fails with Broken, and requests counts each outcom |
| 68 | `Secrets.scrub` | 1 | `secrets.test.ts`: VIP-68: scrub replaces a value in text a step got another way |
| 68 | `Secrets.valueBytes` | 1 | `secrets-exports.test.ts`: VIP-68: valueBytes bounds a stored value; one outside it is never sent |
| 69 | `Eval.EvalError` | 2 | `experimental-eval.test.ts`: a declaration with no stable identity never throws, and run refuses it<br>`experimental-eval.test.ts`: property: a written baseline loads back to the same records, and writing is idempotent |
| 69 | `Eval.TypeId` | identity | A brand constant with no behavior of its own. |
| 69 | `Eval.baseline` | 14 | `eval-target.test.ts`: baseline identity survives serialization and distinguishes targets with identical answers<br>`eval-target.test.ts`: a replayed decision target produces a baseline without a live provider |
| 69 | `Eval.baselineVersion` | 1 | `stdlib-exports.test.ts`: VIP-69: a baseline is written at baselineVersion, and another version is refused |
| 69 | `Eval.compare` | 14 | `eval-target.test.ts`: baseline identity survives serialization and distinguishes targets with identical answers<br>`experimental-eval.test.ts`: a score that drops on a different answer is a regression and exits 1 |
| 69 | `Eval.fromJsonLines` | 1 | `experimental-eval.test.ts`: fromJsonLines reads cases and refuses malformed lines |
| 69 | `Eval.gate` | 11 | `experimental-eval.test.ts`: a score that drops on a different answer is a regression and exits 1<br>`experimental-eval.test.ts`: a score that moves on the same answer is nondeterminism, not a regression |
| 69 | `Eval.limits` | 1 | `experimental-eval.test.ts`: run validates the suite and names the field |
| 69 | `Eval.load` | 7 | `eval-target.test.ts`: baseline identity survives serialization and distinguishes targets with identical answers<br>`experimental-eval.test.ts`: a score that drops on a different answer is a regression and exits 1 |
| 69 | `Eval.passAtK` | 3 | `experimental-eval.test.ts`: passAtK matches the unbiased estimator and refuses impossible counts<br>`experimental-eval.test.ts`: property: passAtK is a probability that rises with passes and with k |
| 69 | `Eval.passHatK` | 1 | `stdlib-exports.test.ts`: VIP-69: passHatK is the chance that all k trials pass |
| 69 | `Eval.run` | 25 | `eval-target.test.ts`: baseline identity survives serialization and distinguishes targets with identical answers<br>`eval-target.test.ts`: a replayed decision target produces a baseline without a live provider |
| 69 | `Eval.suite` | 18 | `eval-target.test.ts`: baseline identity survives serialization and distinguishes targets with identical answers<br>`eval-target.test.ts`: a replayed decision target produces a baseline without a live provider |
| 69 | `Eval.write` | 7 | `eval-target.test.ts`: baseline identity survives serialization and distinguishes targets with identical answers<br>`experimental-eval.test.ts`: the VIP example runs, writes a baseline and passes its gate |
| 69 | `Scorer.ScoreStore` | 3 | `experimental-scorer-live.test.ts`: a store that fails cannot fail the run<br>`experimental-scorer-live.test.ts`: the SQL store keeps live scores across restarts, once per run |
| 69 | `Scorer.ScorerError` | 2 | `experimental-eval.test.ts`: a score function that throws fails with a ScorerError, not a defect<br>`stdlib-exports.test.ts`: VIP-69: validate accepts a score in [0, 1] and refuses anything else with a ScorerError; i |
| 69 | `Scorer.TypeId` | identity | A brand constant with no behavior of its own. |
| 69 | `Scorer.bind` | 10 | `experimental-scorer-live.test.ts`: a bound scorer grades each finished run once<br>`experimental-scorer-live.test.ts`: a run that fails is not scored |
| 69 | `Scorer.calibrate` | 2 | `experimental-scorer-rubric.test.ts`: calibrate measures a judge against known verdicts<br>`experimental-scorer-decide.test.ts`: a suite graded by Experimental.Test.decisions, and calibrate on a classify judge |
| 69 | `Scorer.checks` | 2 | `experimental-eval.test.ts`: exact, contains and checks grade text<br>`experimental-eval.test.ts`: checks refuse unusable bounds and empty groups, and are frozen at declaration |
| 69 | `Scorer.contains` | 1 | `experimental-eval.test.ts`: exact, contains and checks grade text |
| 69 | `Scorer.decide` | 11 | `experimental-eval.test.ts`: a suite whose model-judged scorers meet a gate with no tolerance warns, and run logs each <br>`experimental-scorer-default-judge.test.ts`: VIP-69: a decision scorer with no layer asks Experimental.Model.decide for its seat |
| 69 | `Scorer.exact` | 7 | `eval-target.test.ts`: baseline identity survives serialization and distinguishes targets with identical answers<br>`eval-target.test.ts`: a replayed decision target produces a baseline without a live provider |
| 69 | `Scorer.isScorer` | 1 | `stdlib-exports.test.ts`: VIP-69: validate accepts a score in [0, 1] and refuses anything else with a ScorerError; i |
| 69 | `Scorer.layerSql` | 1 | `experimental-scorer-live.test.ts`: the SQL store keeps live scores across restarts, once per run |
| 69 | `Scorer.make` | 14 | `experimental-eval.test.ts`: a score that moves on the same answer is nondeterminism, not a regression<br>`experimental-eval.test.ts`: a score missing from either side exits 1 |
| 69 | `Scorer.memory` | 1 | `experimental-scorer-live.test.ts`: a binding scores only its own workflow |
| 69 | `Scorer.rubric` | 7 | `experimental-eval.test.ts`: a suite whose model-judged scorers meet a gate with no tolerance warns, and run logs each <br>`experimental-scorer-rubric.test.ts`: the judge's seat, criteria and rule are the rubric's identity |
| 69 | `Scorer.sampled` | 2 | `experimental-scorer-live.test.ts`: ratio sampling chooses the same runs every time<br>`experimental-scorer-live.test.ts`: property: sampling is deterministic and a run sampled at one ratio is sampled at every lar |
| 69 | `Scorer.validate` | 1 | `stdlib-exports.test.ts`: VIP-69: validate accepts a score in [0, 1] and refuses anything else with a ScorerError; i |
| 70 | `Fuzz.Corpus` | 1 | `experimental-fuzz-vibelang.test.ts`: a campaign under simulation is a function of its seed |
| 70 | `Fuzz.FuzzError` | 5 | `experimental-fuzz.test.ts`: a dying generator is a Generation error<br>`experimental-fuzz.test.ts`: store failures and unreadable entries are Corpus errors |
| 70 | `Fuzz.FuzzTestFailed` | 1 | `experimental-fuzz-it.test.ts`: VIP-70 rule 10: a falsified property fails the test with the report's message, and the bud |
| 70 | `Fuzz.extend` | 3 | `experimental-fuzz-it.test.ts`: VIP-70 rule 10: it.effect.fuzz registers an Effect test that passes when the property hold<br>`experimental-fuzz-it.test.ts`: VIP-70 rule 10: a falsified property fails the test with the report's message, and the bud |
| 70 | `Fuzz.formatReport` | 11 | `experimental-fuzz.test.ts`: discards are counted and never kept<br>`experimental-fuzz.test.ts`: a token that cannot regenerate reports ReplayMismatch |
| 70 | `Fuzz.memoryCorpus` | 15 | `experimental-fuzz.test.ts`: interruption raised by the property propagates<br>`experimental-fuzz.test.ts`: a store needs a target |
| 70 | `Fuzz.observe` | 2 | `experimental-fuzz.test.ts`: observations and scores admit inputs; outside a run they do nothing<br>`experimental-fuzz.test.ts`: labels structural exploration honestly |
| 70 | `Fuzz.run` | 27 | `experimental-fuzz-it.test.ts`: VIP-70 rule 2: with no maxFindings a run stops at its first finding<br>`experimental-fuzz-simulation.test.ts`: finds a race that checkEffect misses in 10,000 runs, and replays it deterministically |
| 70 | `Fuzz.runTarget` | 18 | `experimental-fuzz.test.ts`: interruption raised by the property propagates<br>`experimental-fuzz.test.ts`: a failure is saved only after shrinking and confirmation |
| 70 | `Fuzz.score` | 1 | `experimental-fuzz.test.ts`: observations and scores admit inputs; outside a run they do nothing |
| 70 | `Fuzz.spans` | yes | `experimental-fuzz.test.ts`: feedback › spans guide the search and still reach the installed tracer |
| 70 | `Fuzz.target` | 18 | `experimental-fuzz.test.ts`: interruption raised by the property propagates<br>`experimental-fuzz.test.ts`: a failure is saved only after shrinking and confirmation |
| 70 | `Fuzz.testExecutions` | 1 | `experimental-fuzz-it.test.ts`: VIP-70 rule 10: a falsified property fails the test with the report's message, and the bud |
| 70 | `FuzzSimulation.execution` | 13 | `experimental-fuzz-simulation.test.ts`: finds a race that checkEffect misses in 10,000 runs, and replays it deterministically<br>`experimental-fuzz-simulation.test.ts`: a program waiting forever is a deadlock |
| 71 | `Test.ConformanceViolation` | 2 | `experimental-test-host-conformance.test.ts`: VIP-71: a broken host fails the cases it breaks with ConformanceViolation<br>`experimental-test-conformance.test.ts`: a store that loses step results fails the replay case with a violation naming it |
| 71 | `Test.CredentialInRecording` | 2 | `experimental-test-record.test.ts`: Test.record refuses to write a call that holds a credential<br>`experimental-test-record-decisions.test.ts`: VIP-71 rule 5: a decision call holding a credential is never written |
| 71 | `Test.InvalidFixture` | 2 | `experimental-test-replay.test.ts`: Test.replay dies with InvalidFixture when the fixture is not a recording<br>`experimental-test-decisions.test.ts`: Test.decisions replays a recorded provider failure and dies on a malformed fixture |
| 71 | `Test.JournalMismatch` | 2 | `experimental-test-journal.test.ts`: Test.journal assertions fail with JournalMismatch when the journal says otherwise<br>`experimental-test-journal.test.ts`: Test.journal reports a failed run and a step whose outcome is failure |
| 71 | `Test.PlanMismatch` | 3 | `experimental-test-plan.test.ts`: VIP-71: Test.plan fails with PlanMismatch naming what differs<br>`experimental-test-plan.test.ts`: VIP-71: a workflow with no plan has none to assert |
| 71 | `Test.Recording` | 23 (via file helper) | `experimental-test-replay.test.ts`: Test.replay answers generateObject from a hand-written recording<br>`experimental-test-replay.test.ts`: Test.replay claims each recording once: a repeated request needs a second recording |
| 71 | `Test.Restartable` | yes | the service `Test.crash` reads: `experimental-test-restartable.test.ts`, `experimental-test-journal.test.ts` |
| 71 | `Test.ServiceRead` | 1 | `experimental-test-plan.test.ts`: VIP-71: Test.poisoned fails any service read, even one provided outside it |
| 71 | `Test.TypeId` | identity | A brand constant with no behavior of its own. |
| 71 | `Test.UnrecordedCall` | 4 | `experimental-test-replay.test.ts`: Test.replay claims each recording once: a repeated request needs a second recording<br>`experimental-test-replay.test.ts`: Test.replay dies on a request the recording does not describe and never answers it |
| 71 | `Test.UnrecordedDecision` | 3 | `experimental-test-decisions.test.ts`: Test.decisions dies on an unrecorded request and claims each recording once<br>`experimental-test-decisions.test.ts`: Test.decisions compares the decisions a recording names |
| 71 | `Test.conformance` | 5 | `experimental-test-host-conformance.test.ts`: VIP-71: the host suite is named, frozen cases<br>`experimental-test-host-conformance.test.ts`: VIP-71: the host suite never deletes what it did not create, and two runs sharing a root d |
| 71 | `Test.crash` | 5 | `experimental-test-journal.test.ts`: Test.journal tells a restart after a crash from a retry: starts grow, attempts do not<br>`experimental-test-journal.test.ts`: property: a crash at step c diverges from a clean run at entry 2c + 1 |
| 71 | `Test.decisions` | 12 | `experimental-test-record-decisions-review.test.ts`: VIP-71: a miss shows the live model the request's images, and records the answer it gave f<br>`eval-target.test.ts`: a replayed decision target produces a baseline without a live provider |
| 71 | `Test.divergence` | 4 | `experimental-test-journal.test.ts`: Test.divergence finds nothing between equal journals and names the first differing entry o<br>`experimental-test-journal.test.ts`: Test.divergence names field entry when one journal is shorter than the other |
| 71 | `Test.durable` | 2 | `experimental-test-durable-clock.test.ts`: VIP-71: Test.durable sleeps on the test clock<br>`experimental-test-restartable.test.ts`: Test.durable runs a workflow on a memory engine and journals it |
| 71 | `Test.host` | 9 | `experimental-test-host-conformance.test.ts`: VIP-71: the real Node host and Test.host both pass the host suite<br>`experimental-test-host-conformance.test.ts`: VIP-71: a broken host fails the cases it breaks with ConformanceViolation |
| 71 | `Test.journal` | 6 | `experimental-test-journal.test.ts`: Test.journal reports the steps in order, their attempts and the run's status<br>`experimental-test-journal.test.ts`: Test.journal assertions fail with JournalMismatch when the journal says otherwise |
| 71 | `Test.modelServer` | 12 | `experimental-test-model-server.test.ts`: Test.modelServer answers a Chat Completions request from a recording, whatever model it na<br>`experimental-test-model-server.test.ts`: Test.modelServer answers 501 unrecorded for a request it does not hold, and claims each re |
| 71 | `Test.plan` | 5 | `experimental-test-plan.test.ts`: VIP-71: Test.plan exposes a plan's keys and edges and asserts them, running nothing<br>`experimental-test-plan.test.ts`: VIP-71: Test.plan fails with PlanMismatch naming what differs |
| 71 | `Test.poisoned` | 3 | `experimental-test-plan.test.ts`: VIP-71: Test.poisoned fails any service read, even one provided outside it<br>`experimental-test-plan.test.ts`: VIP-71: a pure plan passes under Test.poisoned |
| 71 | `Test.record` | 20 | `experimental-scorer-rubric.test.ts`: trials graded by a replayed judge claim each recorded verdict once when the judge is provi<br>`experimental-test-record-overlap.test.ts`: VIP-71: model recorders given two spellings of one path keep both calls |
| 71 | `Test.recordDecisions` | 6 | `experimental-test-record-decisions-review.test.ts`: VIP-71: a miss shows the live model the request's images, and records the answer it gave f<br>`experimental-test-record-decisions-review.test.ts`: VIP-71: two recorders on one path keep both recordings |
| 71 | `Test.replay` | 10 | `experimental-scorer-rubric.test.ts`: trials graded by a replayed judge claim each recorded verdict once when the judge is provi<br>`experimental-test-replay.test.ts`: Test.replay answers generateObject from a hand-written recording |
| 71 | `Test.restartable` | 4 | `experimental-test-journal.test.ts`: Test.journal reports a failed run and a step whose outcome is failure<br>`experimental-test-restartable.test.ts`: Test.crash kills the engine mid-step; the next execution serves finished steps and runs th |
| 71 | `Test.unconsumed` | 3 | `experimental-scorer-rubric.test.ts`: trials graded by a replayed judge claim each recorded verdict once when the judge is provi<br>`experimental-test-replay.test.ts`: Test.unconsumed lists the recordings a run did not use |
| 72 | `Otlp.InvalidExporterEndpoint` | 1 | `otlp.test.ts`: VIP-72: a bad collector URL fails the layer, and credentials need https off this machine |
| 72 | `Otlp.InvalidResourceConfiguration` | 1 | `otlp.test.ts`: VIP-72 rule 3: a resource is validated when the layer is built |
| 72 | `Otlp.TypeId` | identity | A brand constant with no behavior of its own. |
| 72 | `Otlp.dropped` | 2 | `otlp.test.ts`: VIP-72 rule 4: a batch over the cap is discarded, counted, and warned about once a minute<br>`otlp-scrub.property.test.ts`: VIP-72 rule 4: the transport sends a scrubbed batch exactly when it fits the cap, and coun |
| 72 | `Otlp.endpoint` | 1 | `otlp.test.ts`: VIP-72: a bad collector URL fails the layer, and credentials need https off this machine |
| 72 | `Otlp.layer` | 5 | `otlp.test.ts`: VIP-72 rule 1: an export that fails never fails the step<br>`otlp.test.ts`: VIP-72 rule 3: a resource is validated when the layer is built |
| 72 | `Otlp.maxInFlight` | 1 | `otlp.test.ts`: VIP-72 rule 4: beyond four requests in flight a batch is discarded as saturated |
| 72 | `Otlp.maxRequestBytes` | 1 | `otlp.test.ts`: VIP-72: relay forwards a browser's export scrubbed, with the collector's credential added |
| 72 | `Otlp.maximumFieldLength` | 1 | `otlp.test.ts`: VIP-72 rule 3: a resource is validated when the layer is built |
| 72 | `Otlp.maximumResourceBytes` | 1 | `otlp.test.ts`: VIP-72 rule 3: a resource is validated when the layer is built |
| 72 | `Otlp.redact` | 2 | `otlp-scrub.property.test.ts`: VIP-72 rule 2: no credential shape survives redaction, wherever it sits in a log line<br>`otlp-scrub.property.test.ts`: VIP-72 rule 2: redaction reaches a fixed point |
| 72 | `Otlp.relay` | 1 | `otlp.test.ts`: VIP-72: relay forwards a browser's export scrubbed, with the collector's credential added |
| 72 | `Otlp.resource` | 1 | `otlp.test.ts`: VIP-72 rule 3: a resource is validated when the layer is built |
| 72 | `Otlp.scrubPayload` | 1 | `otlp-scrub.property.test.ts`: VIP-72 rules 2 and 8: an OTLP payload loses every credential attribute and, by default, ev |
| 72 | `Logger.eventType` | 5 | `experimental-logger.test.ts`: VIP-72: Logger.journal mirrors a run's log records into its journal, in order and scrubbed<br>`experimental-logger.test.ts`: VIP-72: a record outside a durable run is not journaled, and the program's own loggers sti |
| 72 | `Logger.journal` | 5 | `experimental-logger.test.ts`: VIP-72: Logger.journal mirrors a run's log records into its journal, in order and scrubbed<br>`experimental-logger.test.ts`: VIP-72: a record outside a durable run is not journaled, and the program's own loggers sti |
| 72 | `Logger.record` | 1 | `stdlib-exports.test.ts`: VIP-72: record is the journaled form of a log call, scrubbed |
| 73 | `Patterns.Bounded` | 13 (via file helper) | `experimental-patterns-bounded.test.ts`: Bounded: the subpath module is the namespace's module<br>`experimental-patterns-bounded.test.ts`: Bounded.run keeps within the concurrency bound and starts the highest priority first |
| 73 | `Patterns.Burndown` | 5 | `experimental-patterns-burndown.test.ts`: Burndown.round skips an item whose selection is malformed or fails, and reconsiders nothin<br>`experimental-patterns-burndown.test.ts`: Burndown.round stops a round that launched nothing because selection erred, naming the cau |
| 73 | `Patterns.CheckSuite` | 20 (via file helper) | `experimental-patterns-checksuite.test.ts`: CheckSuite: the subpath module is the namespace's module<br>`experimental-patterns-checksuite.test.ts`: CheckSuite requires a strict majority for ${passing}/${total} passes (tolerant: ${continue |
| 73 | `Patterns.Debate` | 8 (via file helper) | `experimental-patterns-debate.test.ts`: Debate: the subpath module is the namespace's module<br>`experimental-patterns-debate.test.ts`: Debate.run runs participants with a real accumulated transcript |
| 73 | `Patterns.DelegationChain` | 1 | `experimental-patterns-delegationchain.test.ts`: DelegationChain.run reads its options at the call, not when the Effect runs |
| 73 | `Patterns.DriftDetector` | 10 (via file helper) | `experimental-patterns-driftdetector.test.ts`: DriftDetector: the pattern subpath and the Experimental namespace export the same module<br>`experimental-patterns-driftdetector.test.ts`: DriftDetector.run alerts once with the comparison when the snapshot drifted |
| 73 | `Patterns.Escalation` | 14 (via file helper) | `experimental-patterns-escalation.test.ts`: Escalation: the subpath module is the namespace's module<br>`experimental-patterns-escalation.test.ts`: Escalation.run stops after acceptance |
| 73 | `Patterns.Intervene` | 7 (via file helper) | `experimental-patterns-intervene.test.ts`: Intervene: the pattern subpath and the Experimental namespace export the same module<br>`experimental-patterns-intervene.test.ts`: Intervene.run never applies on a dry run and reports the proposal |
| 73 | `Patterns.Kanban` | 2 | `experimental-patterns-kanban.test.ts`: Kanban.run does not admit a column appended while a pass is in flight<br>`experimental-patterns-kanban.test.ts`: Kanban.run reads its items, columns and options at the call, not when the Effect runs |
| 73 | `Patterns.MapReduce` | 10 (via file helper) | `experimental-patterns-mapreduce.test.ts`: MapReduce: the subpath module is the namespace's module<br>`experimental-patterns-mapreduce.test.ts`: MapReduce.run types its result by the empty-input policy |
| 73 | `Patterns.MergeQueue` | 17 (via file helper) | `experimental-patterns-mergequeue.test.ts`: MergeQueue: the subpath module is the namespace's module<br>`experimental-patterns-mergequeue.test.ts`: MergeQueue.ordered sorts by descending priority, then declaration order |
| 73 | `Patterns.Optimizer` | 11 (via file helper) | `experimental-patterns-optimizer.test.ts`: Optimizer: the pattern subpath and the Experimental namespace export the same module<br>`experimental-patterns-optimizer.test.ts`: Optimizer.run stops at the first candidate that reaches the target |
| 73 | `Patterns.Panel` | 1 | `experimental-patterns.test.ts`: Patterns: the subpath and the Experimental namespace export the same module |
| 73 | `Patterns.PatternError` | 3 | `experimental-patterns-bounded.test.ts`: Bounded.run lets a caller recover the refusal by tag<br>`experimental-patterns.test.ts`: Patterns: the subpath and the Experimental namespace export the same module |
| 73 | `Patterns.Quarantine` | 16 (via file helper) | `experimental-patterns-quarantine.test.ts`: Quarantine: the subpath module is the namespace's module<br>`experimental-patterns-quarantine.test.ts`: Quarantine.settle keeps input-bearing member errors in its cause |
| 73 | `Patterns.Recursion` | 13 (via file helper) | `experimental-patterns-recursion.test.ts`: Recursion: the pattern subpath and the Experimental namespace export the same module<br>`experimental-patterns-recursion.test.ts`: Recursion.run calls the child for every node under an attenuated envelope, and gives the c |
| 73 | `Patterns.ReviewLoop` | yes | `experimental-patterns.test.ts` (destructured): ReviewLoop.run stops at the first approving review; ReviewLoop.run with a stall breaker settles Stalled |
| 73 | `Patterns.Runbook` | 13 (via file helper) | `experimental-patterns-runbook.test.ts`: Runbook: the subpath module is the namespace's module<br>`experimental-patterns-runbook.test.ts`: Runbook.gated and Runbook.elevated read a step's risk |
| 73 | `Patterns.Saga` | 17 (via file helper) | `experimental-patterns-saga.test.ts`: Saga: the subpath module is the namespace's module<br>`experimental-patterns-saga.test.ts`: Saga.run runs every step and no compensation when the saga succeeds |
| 73 | `Patterns.ScanFixVerify` | 10 (via file helper) | `experimental-patterns-scanfixverify.test.ts`: ScanFixVerify: the pattern subpath and the Experimental namespace export the same module<br>`experimental-patterns-scanfixverify.test.ts`: ScanFixVerify.run fixes only the issues the scan returned and stops on a clean rescan |
| 73 | `Patterns.Sidecar` | 16 (via file helper) | `experimental-patterns-sidecar.test.ts`: Sidecar: the pattern subpath and the Experimental namespace export the same module<br>`experimental-patterns-sidecar.test.ts`: Sidecar.run returns the primary value when the shadow fails |
| 73 | `Patterns.Stall` | yes | `experimental-patterns.test.ts` (destructured) and `experimental-patterns-supervisor.test.ts` |
| 73 | `Patterns.Supervisor` | 1 | `experimental-patterns-supervisor.test.ts`: Supervisor.run refuses a bad plan through the error channel before any callback after the  |
| 73 | `Patterns.Trellis` | 2 | `experimental-patterns-delegationchain.test.ts`: DelegationChain.run reports every plan refusal before executing any leaf<br>`experimental-patterns-trellis.test.ts`: property: an admitted plan's execution calls each leaf once, in plan order for a sequence, |
