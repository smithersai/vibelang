import { Action, Flow } from "@smthrs/flow";
import { Node } from "@smthrs/plan";
import { Config, Effect, Layer, Option, Schema } from "effect";
import { flowStep } from "./steps/index.mjs";

// One execution converts one repository to a language built with the VibeLang language kit: read the repository,
// draft its ontology with an agent, gate the draft, scaffold the language, port one slice with an agent, verify the
// language's own build and tests, commit to a bookmark and write the pull request body. Every step reads and writes
// the run directory of its payload, so a failed execution resumes where it stopped. README.md describes the run
// directory, the agent seam and the guard.

export const implementationVersion = "convert-repo/v1";

const Outcome = Schema.Struct({ step: Schema.String, resumed: Schema.Boolean, summary: Schema.String });

export class StepFailed extends Schema.TaggedError<StepFailed>()("StepFailed", { step: Schema.String, message: Schema.String }) {}

/**
 * A request: either what payloadFromIssue (steps/payload.mjs) returns for a "Convert my repo" issue
 * (repository, goal, slice, testCommand), or the GitHub `issues` event the `issue.labeled:convert-request` trigger
 * starts the flow with (issue, label), which every step turns into that payload with payloadFromEvent. A payload
 * schema is a struct, so both shapes are optional fields of one; requestPayload refuses a request that is neither.
 * `repository` is the URL to convert in a payload, and in an event the repository the issue was filed in (an object
 * every GitHub `issues` event and every GITHUB_EVENT_PATH file carries), so it takes either; an event's payload comes
 * from its issue body, never from that object. Fields the schema does not name are dropped when the request decodes.
 */
const Label = Schema.Struct({ name: Schema.String });
const EventRepository = Schema.Struct({ full_name: Schema.optional(Schema.String), html_url: Schema.optional(Schema.String) });
const Payload = {
  repository: Schema.optional(Schema.Union([Schema.String, EventRepository])),
  goal: Schema.optional(Schema.String),
  slice: Schema.optional(Schema.String),
  testCommand: Schema.optional(Schema.String),
  issue: Schema.optional(Schema.Struct({
    number: Schema.optional(Schema.Number),
    body: Schema.optional(Schema.NullOr(Schema.String)),
    labels: Schema.optional(Schema.Array(Label))
  })),
  label: Schema.optional(Label)
};
type PayloadType = Schema.Struct.Type<Schema.Struct<typeof Payload>>;

const declare = <const Tag extends string>(tag: Tag) =>
  Action.make(tag, { implementationVersion, payload: Payload, success: Outcome, error: StepFailed });

export const ReadRepo = declare("convert-repo/ReadRepo");
export const DraftOntology = declare("convert-repo/DraftOntology");
export const Gate = declare("convert-repo/Gate");
export const Scaffold = declare("convert-repo/Scaffold");
export const PortSlice = declare("convert-repo/PortSlice");
export const Verify = declare("convert-repo/Verify");
export const Record = declare("convert-repo/Record");
export const Report = declare("convert-repo/Report");

/** The agent the DraftOntology, Gate and PortSlice steps call: a command that reads its prompt on stdin. */
const agent = Config.option(Config.NonEmptyString("CONVERT_AGENT"));
/** The directory that holds run directories (default .flows/convert-repo in this checkout). */
const runs = Config.option(Config.NonEmptyString("CONVERT_RUNS"));
/** The declared host; `cloudflare-sandbox` lets elizaOS repositories through the guard. */
const sandbox = Config.option(Config.NonEmptyString("CONVERT_SANDBOX_HOST"));

const step = (name: string) => (payload: PayloadType) =>
  Effect.flatMap(Effect.orDie(Effect.all({ agent, runs, sandbox })), (settings) =>
    Effect.tryPromise({
      try: async () => {
        const outcome = await flowStep(name, payload, {
          agent: Option.getOrUndefined(settings.agent),
          runs: Option.getOrUndefined(settings.runs),
          sandbox: Option.getOrUndefined(settings.sandbox)
        });
        return { step: outcome.step, resumed: outcome.resumed, summary: outcome.summary };
      },
      catch: (error) => new StepFailed({ step: name, message: error instanceof Error ? error.message : String(error) })
    })
  );

/** Each step's implementation, so a host or a test can replace one (the flow test replaces Record, which needs jj). */
export const implementations = {
  ReadRepo: ReadRepo.toLayer(step("read-repo"), { implementationVersion }),
  DraftOntology: DraftOntology.toLayer(step("draft-ontology"), { implementationVersion }),
  Gate: Gate.toLayer(step("gate"), { implementationVersion }),
  Scaffold: Scaffold.toLayer(step("scaffold"), { implementationVersion }),
  PortSlice: PortSlice.toLayer(step("port-slice"), { implementationVersion }),
  Verify: Verify.toLayer(step("verify"), { implementationVersion }),
  Record: Record.toLayer(step("record"), { implementationVersion }),
  Report: Report.toLayer(step("report"), { implementationVersion })
};

/** The steps' implementations, which the flow's host composes. */
export const layer = Layer.mergeAll(
  implementations.ReadRepo,
  implementations.DraftOntology,
  implementations.Gate,
  implementations.Scaffold,
  implementations.PortSlice,
  implementations.Verify,
  implementations.Record,
  implementations.Report
);

export default Flow.make("convert-repo", {
  description: "Convert a repository to a language built with the VibeLang language kit: inventory it, draft and gate an ontology-only definition, scaffold the language, port one slice with its tests unchanged, verify the language's build and tests, commit to a bookmark, and write the pull request body",
  capabilities: [],
  // The steps write the run directory and the copies inside it, outside this repository's tracked files.
  effects: { reads: [], writes: [], mode: "expected", onConflict: "serialize" },
  payload: Payload,
  success: Outcome,
  error: StepFailed,
  body: Node.capture({ implementationVersion }, (payload: PayloadType) =>
    ReadRepo.call(payload).pipe(
      Node.andThen(DraftOntology.call(payload)),
      Node.andThen(Gate.call(payload)),
      Node.andThen(Scaffold.call(payload)),
      Node.andThen(PortSlice.call(payload)),
      Node.andThen(Verify.call(payload)),
      Node.andThen(Record.call(payload)),
      Node.andThen(Report.call(payload))
    )
  )
});
