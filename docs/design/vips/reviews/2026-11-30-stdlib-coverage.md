# Standard-library coverage, 2026-11-30

Every name the tables of VIP-58 (Capability), VIP-61 (Trigger, WorkQueue), VIP-67 (Sandbox), VIP-68 (Secrets), VIP-69 (Eval, Scorer), VIP-70 (Fuzz, FuzzSimulation), VIP-71 (Test), VIP-72 (Otlp, Logger) and VIP-73 (Patterns) specify, whether the runtime exports it, and a named test that exercises it.

**How it is made and checked.** The list starts from the VIPs, not from the modules: `packages/runtime/tests/support/stdlib-spec.ts` reads each name in the first column of each VIP's tables (Effect's own names, such as `Redacted` (Effect), are left out). `packages/runtime/tests/support/stdlib-spec-tests.ts` maps each name to one test by file and name. `packages/runtime/tests/stdlib-spec-coverage.test.ts` fails when a specified name has no entry or an entry names nothing specified, when the runtime module does not export a specified name, or when the mapped test's own body does not use the name. A test that reaches the name through a helper above the file's first test says so ("through `helper`"); the check then requires the test's body to call that helper and the helper section to use the name. Regenerate the table with `bun tests/support/stdlib-coverage.ts` from `packages/runtime` after a build.

A test that uses a name exercises it; it is not proof that every behavior the VIP states for that name is asserted. The Status line of each VIP lists what is still partial. Exports beyond the VIPs' tables (constants, error classes, helpers) are not listed.

| VIP | Specified | Present | Tested by |
| --- | --- | --- | --- |
| 58 | `Capability.guard` | yes | `durable-capabilities.test.ts`: task capabilities enforce a ceiling: [] denies every guarded operation, narrowed allows subset, omitted inherits caller |
| 58 | `Capability.attenuate` | yes | `capability-edges.test.ts`: a ceiling travels in the context: a context captured outside an attenuate carries the outer ceiling |
| 58 | `Capability.evaluate` | yes | `capability.test.ts`: VIP-58's example: the read is allowed and the write is asked |
| 58 | `Capability.tierOf` | yes | `capability.test.ts`: tiers follow VIP-58's table |
| 58 | `Capability.required` | yes | `capability.test.ts`: a refusal travels in a PlatformError and reads back out |
| 58 | `Capability.journaled` | yes | `capability-grants.test.ts`: a journaled store writes a remembered grant before it takes effect, and a later store starts with it |
| 61 | `Trigger.cron` | yes | `trigger.test.ts`: VIP-61: a trigger grants nothing: a cron-started run has exactly the authority of a run started by hand |
| 61 | `Trigger.layer` | yes | `trigger.test.ts`: a disabled trigger launches nothing and owes nothing once enabled |
| 61 | `Trigger.webhook` | yes | `trigger-webhook.test.ts`: a declared workflow starts with the arguments input maps; a wrong argument count answers 400 |
| 61 | `Trigger.fires` | yes | `trigger-sql.test.ts`: sql: triggers survive their host; a new host after downtime launches one missed occurrence, and two hosts launch each once |
| 61 | `WorkQueue.make` | yes | `workqueue.test.ts`: process parks the run and resumes it with the worker's result (through `execute`) |
| 61 | `WorkQueue.process` | yes | `workqueue.test.ts`: process parks the run and resumes it with the worker's result (through `execute`) |
| 61 | `WorkQueue.worker` | yes | `workqueue.test.ts`: a worker with a concurrency below 1 dies when it starts, so nothing is answered |
| 67 | `Sandbox.directory` | yes | `sandbox.test.ts`: VIP-67 rule 8: the interpreter, a directory, a command prefix and a runner pass the conformance suite |
| 67 | `Sandbox.command` | yes | `sandbox.test.ts`: VIP-67 rule 8: the interpreter, a directory, a command prefix and a runner pass the conformance suite |
| 67 | `Sandbox.container` | yes | `sandbox.test.ts`: VIP-67: a container is started, reached by exec, and removed when the layer closes |
| 67 | `Sandbox.kubernetes` | yes | `sandbox.test.ts`: VIP-67: a Kubernetes Pod is created, waited for, reached by exec, and deleted |
| 67 | `Sandbox.interpreter` | yes | `sandbox-isolation.property.test.ts`: VIP-67: arguments reach the program unchanged, on a real machine and in the interpreter |
| 67 | `Sandbox.run` | yes | `sandbox.test.ts`: VIP-67: run gives the result and what the checkout gained, as a git diff, without touching it |
| 67 | `Sandbox.supervised` | yes | `sandbox.test.ts`: VIP-67: supervision retires a dead machine, fails the hung command, and retries land on a fresh one |
| 67 | `Sandbox.job` | yes | `sandbox.test.ts`: VIP-67 rule 7: a job starts once by key, outlives its caller's scope, and is collected later |
| 67 | `Sandbox.check` | yes | `sandbox.test.ts`: VIP-67 rule 8: the interpreter, a directory, a command prefix and a runner pass the conformance suite |
| 68 | `Secrets.egress` | yes | `secrets-scrub.property.test.ts`: VIP-68: through the egress, no value of the policy reaches the step, whatever the host echoes |
| 68 | `Secrets.placeholder` | yes | `secrets.test.ts`: VIP-68 rule 1: the value replaces the placeholder only for a bound host over HTTPS |
| 68 | `Secrets.forward` | yes | `secrets.test.ts`: VIP-68: forward answers a sandbox's intercepted request, refusals as text with their status |
| 68 | `Secrets.Vault` | yes | `secrets-exports.test.ts`: VIP-68: a Vault reveals each value; one that cannot fails the request closed with SecretUnavailable |
| 68 | `Secrets.Audit` | yes | `secrets.test.ts`: VIP-68 rule 5: a request the audit cannot record is not sent, and no entry holds a value |
| 69 | `Eval.suite` | yes | `experimental-eval.test.ts`: run validates the suite and names the field |
| 69 | `Eval.run` | yes | `experimental-eval.test.ts`: the VIP example runs, writes a baseline and passes its gate |
| 69 | `Eval.baseline` | yes | `experimental-eval.test.ts`: the VIP example runs, writes a baseline and passes its gate |
| 69 | `Eval.compare` | yes | `experimental-eval.test.ts`: a score that drops on a different answer is a regression and exits 1 |
| 69 | `Eval.gate` | yes | `experimental-eval.test.ts`: a scorer that fails records an inconclusive observation, never a zero, and the gate exits 5 |
| 69 | `Eval.fromJsonLines` | yes | `experimental-eval.test.ts`: fromJsonLines reads cases and refuses malformed lines |
| 69 | `Eval.passAtK` | yes | `experimental-eval.test.ts`: passAtK matches the unbiased estimator and refuses impossible counts |
| 69 | `Scorer.exact` | yes | `experimental-eval.test.ts`: exact, contains and checks grade text |
| 69 | `Scorer.contains` | yes | `experimental-eval.test.ts`: exact, contains and checks grade text |
| 69 | `Scorer.checks` | yes | `experimental-eval.test.ts`: exact, contains and checks grade text |
| 69 | `Scorer.rubric` | yes | `experimental-scorer-default-judge.test.ts`: VIP-69: a rubric with no layer asks its seat through Experimental.Model |
| 69 | `Scorer.make` | yes | `experimental-eval.test.ts`: a score that moves on the same answer is nondeterminism, not a regression |
| 69 | `Scorer.bind` | yes | `experimental-scorer-live.test.ts`: a binding scores only its own workflow |
| 70 | `Fuzz.run` | yes | `experimental-fuzz-benchmark.test.ts`: Fuzz.run finds the magic number from span feedback |
| 70 | `Fuzz.target` | yes | `experimental-fuzz.test.ts`: an in-memory target never calls its codec |
| 70 | `Fuzz.observe` | yes | `experimental-fuzz.test.ts`: observations and scores admit inputs; outside a run they do nothing |
| 70 | `Fuzz.score` | yes | `experimental-fuzz.test.ts`: observations and scores admit inputs; outside a run they do nothing |
| 70 | `Fuzz.formatReport` | yes | `experimental-fuzz.test.ts`: discards are counted and never kept |
| 70 | `Fuzz.Corpus` | yes | `experimental-fuzz-vibelang.test.ts`: a campaign under simulation is a function of its seed |
| 70 | `FuzzSimulation.execution` | yes | `experimental-fuzz-simulation.test.ts`: finalizers that cannot finish within the cleanup budget are an Execution error, not a finding |
| 71 | `Test.replay` | yes | `experimental-scorer-rubric.test.ts`: trials graded by a replayed judge claim each recorded verdict once when the judge is provided around the run |
| 71 | `Test.record` | yes | `experimental-test-record.test.ts`: Test.record dies when the live layer fails to build at the first miss, and writes nothing |
| 71 | `Test.decisions` | yes | `experimental-scorer-decide.test.ts`: a suite graded by Experimental.Test.decisions, and calibrate on a classify judge |
| 71 | `Test.host` | yes | `experimental-test-host-conformance.test.ts`: VIP-71: the real Node host and Test.host both pass the host suite |
| 71 | `Test.durable` | yes | `experimental-test-durable-clock.test.ts`: VIP-71: Test.durable sleeps on the test clock |
| 71 | `Test.restartable` | yes | `experimental-test-restartable.test.ts`: Test.crash kills the engine mid-step; the next execution serves finished steps and runs the unfinished one again |
| 71 | `Test.poisoned` | yes | `experimental-test-plan.test.ts`: VIP-71: Test.poisoned fails any service read, even one provided outside it |
| 71 | `Test.plan` | yes | `experimental-test-plan.test.ts`: VIP-71: Test.plan exposes a plan's keys and edges and asserts them, running nothing |
| 71 | `Test.journal` | yes | `experimental-test-journal.test.ts`: Test.journal reports the steps in order, their attempts and the run's status |
| 71 | `Test.divergence` | yes | `experimental-test-journal.test.ts`: Test.divergence finds nothing between equal journals and names the first differing entry otherwise |
| 71 | `Test.conformance.engine` | yes | `experimental-test-conformance.test.ts`: Test.conformance.engine() is the nine identity, interruption, replay and race cases, frozen |
| 71 | `Test.conformance.host` | yes | `experimental-test-host-conformance.test.ts`: VIP-71: the host suite is named, frozen cases |
| 72 | `Otlp.layer` | yes | `otlp.test.ts`: VIP-72 rule 3: a resource is validated when the layer is built |
| 72 | `Otlp.relay` | yes | `otlp.test.ts`: VIP-72: relay forwards a browser's export scrubbed, with the collector's credential added |
| 72 | `Otlp.dropped` | yes | `otlp.test.ts`: VIP-72 rule 4: a batch over the cap is discarded, counted, and warned about once a minute |
| 72 | `Logger.journal` | yes | `experimental-logger.test.ts`: VIP-72: Logger.journal mirrors a run's log records into its journal, in order and scrubbed |
| 73 | `Panel.run` | yes | `experimental-patterns.test.ts`: Panel.run hands the moderator the input and every opinion, keyed in declaration order whatever the completion order |
| 73 | `ReviewLoop.run` | yes | `experimental-patterns.test.ts`: ReviewLoop.run stops at the first approving review |
| 73 | `Debate.run` | yes | `experimental-patterns-debate.test.ts`: Debate.run runs participants with a real accumulated transcript |
| 73 | `Escalation.run` | yes | `experimental-patterns-escalation.test.ts`: Escalation.run stops after acceptance |
| 73 | `MapReduce.run` | yes | `experimental-patterns-mapreduce.test.ts`: MapReduce.run types its result by the empty-input policy |
| 73 | `Bounded.run` | yes | `experimental-patterns-bounded.test.ts`: Bounded.run keeps within the concurrency bound and starts the highest priority first |
| 73 | `Quarantine.run` | yes | `experimental-patterns-quarantine.test.ts`: Quarantine.run isolates a failing member and lets its siblings finish |
| 73 | `Saga.run` | yes | `experimental-patterns-saga.test.ts`: Saga.run runs every step and no compensation when the saga succeeds |
| 73 | `CheckSuite.run` | yes | `experimental-patterns-checksuite.test.ts`: CheckSuite.run stops at the first failing check when continueOnFail is false |
| 73 | `MergeQueue.run` | yes | `experimental-patterns-mergequeue.test.ts`: MergeQueue.run hands each member its id, position and the input, never its priority |
| 73 | `Runbook.run` | yes | `experimental-patterns-runbook.test.ts`: Runbook.run never asks for approval of a safe step |
| 73 | `Kanban.run` | yes | `experimental-patterns-kanban.test.ts`: Kanban.run finishes a column for every item before the next column starts |
| 73 | `Supervisor.run` | yes | `experimental-patterns-supervisor.test.ts`: Supervisor.run delegates again only the retriable tasks and finalizes every output |
| 73 | `Sidecar.run` | yes | `experimental-patterns-sidecar.test.ts`: Sidecar.run returns the primary value when the shadow fails |
| 73 | `DriftDetector.run` | yes | `experimental-patterns-driftdetector.test.ts`: DriftDetector.run alerts once with the comparison when the snapshot drifted |
| 73 | `Intervene.run` | yes | `experimental-patterns-intervene.test.ts`: Intervene.run never applies on a dry run and reports the proposal |
| 73 | `Trellis.validate` | yes | `experimental-patterns-trellis.test.ts`: Trellis.validate reports depth, fan-out, and fuel overruns at the offending path |
| 73 | `DelegationChain.run` | yes | `experimental-patterns-delegationchain.test.ts`: DelegationChain.run reports every plan refusal before executing any leaf |
| 73 | `Optimizer.run` | yes | `experimental-patterns-optimizer.test.ts`: Optimizer.run stops at the first candidate that reaches the target |
| 73 | `ScanFixVerify.run` | yes | `experimental-patterns-scanfixverify.test.ts`: ScanFixVerify.run fixes only the issues the scan returned and stops on a clean rescan |
| 73 | `Recursion.run` | yes | `experimental-patterns-recursion.test.ts`: Recursion.run calls the child for every node under an attenuated envelope, and gives the children's results |
| 73 | `Burndown.run` | yes | `experimental-patterns-burndown.test.ts`: Burndown.run rediscovers the backlog each round until a round launches nothing |
| 73 | `PatternError` | yes | `experimental-patterns-debate.test.ts`: Debate.run refuses a round count that is not a positive safe integer |
