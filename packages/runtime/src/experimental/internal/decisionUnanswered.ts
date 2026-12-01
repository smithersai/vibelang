// Unanswered decisions a recording keeps by reason.
//
// A provider answer that Effect's `DecisionModel` rejects (a label the
// decision does not have, a classification with no probabilities) settles
// as `Unanswered` with a reason and a description, and the answer itself is
// not kept. A recording stores that reason and description, and a model
// built from it reports them again: the replaying provider passes them
// beside its answers in the response metadata, under a key no provider
// writes, and `restoring` puts them back in place of the `Missing` outcome
// the omitted answer settles as.
import * as Effect from "effect/Effect"
import * as Result from "effect/Result"
import { AiError, type Decision, DecisionModel } from "effect/ai"

/** A decision's settled failure, as a recording stores it. */
export interface Stored {
  readonly reason: Decision.Unanswered["reason"]
  readonly description: string
}

const key: unique symbol = Symbol.for("vibelang/Test/unanswered")

/** The stored failures of a settled response's outcomes, but for refusals, which replay as `Refusal` answers. */
export const ofOutcomes = (
  outcomes: { readonly [name: string]: Result.Result<unknown, Decision.Unanswered> }
): { readonly [name: string]: Stored } | undefined => {
  // Null-prototype, so a decision named `__proto__` is kept as a key.
  const out: { [name: string]: Stored } = Object.create(null)
  for (const [name, outcome] of Object.entries(outcomes)) {
    if (Result.isSuccess(outcome) || outcome.failure.reason === "Refused") continue
    out[name] = { reason: outcome.failure.reason, description: outcome.failure.description }
  }
  return Object.keys(out).length === 0 ? undefined : out
}

/** A provider response that carries `stored` to {@link restoring}. */
export const attach = (
  response: DecisionModel.ProviderResponse,
  stored: { readonly [name: string]: Stored } | undefined
): DecisionModel.ProviderResponse =>
  stored === undefined ? response : { ...response, metadata: Object.assign({}, response.metadata, { [key]: stored }) }

const aiError = (reason: AiError.AiErrorReason) => AiError.make({ module: "DecisionModel", method: "decide", reason })

// `DecisionModel.decide`'s rule over settled outcomes: refusals fail with
// `ContentPolicyError`, and otherwise the first unanswered decision with
// `InvalidOutputError`.
const required = (outcomes: { readonly [name: string]: Result.Result<unknown, Decision.Unanswered> }) => {
  const answers: Record<string, unknown> = Object.create(null)
  const refused: Array<string> = []
  let first: Decision.Unanswered | undefined
  for (const [name, outcome] of Object.entries(outcomes)) {
    if (Result.isSuccess(outcome)) answers[name] = outcome.success
    else if (outcome.failure.reason === "Refused") refused.push(`"${name}"`)
    else first ??= outcome.failure
  }
  if (refused.length > 0) {
    return Effect.fail(aiError(new AiError.ContentPolicyError({ description: `Provider refused to answer decisions ${refused.join(", ")}` })))
  }
  if (first !== undefined) return Effect.fail(aiError(new AiError.InvalidOutputError({ description: first.description })))
  return Effect.succeed(answers)
}

// An error the model raised itself while settling, renamed for `decide`.
const asDecide = (error: AiError.AiError): AiError.AiError =>
  error.module === "DecisionModel" && error.method === "decideSettled"
    ? AiError.make({ module: error.module, method: "decide", reason: error.reason })
    : error

/** `model`, with each outcome a response carries a stored failure for restored to it. */
export const restoring = (model: DecisionModel.DecisionModel): DecisionModel.DecisionModel => {
  const settle: DecisionModel.DecisionModel["decideSettled"] = (definition, options) =>
    Effect.map(model.decideSettled(definition, options), (response) => {
      const metadata = response.metadata as { readonly [key]?: { readonly [name: string]: Stored } }
      const stored = metadata[key]
      if (stored === undefined) return response
      const { [key]: _, ...rest } = metadata
      const outcomes: Record<string, unknown> = Object.create(null)
      for (const [name, outcome] of Object.entries(response.outcomes)) {
        // Own entries only: `constructor` must not find `Object.prototype`'s.
        const failure = Object.hasOwn(stored, name) ? stored[name] : undefined
        outcomes[name] = failure === undefined ? outcome : Result.fail({ _tag: "Unanswered", ...failure })
      }
      return { ...response, outcomes, metadata: rest } as typeof response
    })
  return DecisionModel.DecisionModel.of({
    ...model,
    decideSettled: settle,
    decide: (definition, options) =>
      settle(definition, options).pipe(
        Effect.mapError(asDecide),
        Effect.flatMap(({ outcomes, ...response }) =>
          Effect.map(required(outcomes), (answers) => ({ ...response, answers }) as never)
        )
      )
  })
}
