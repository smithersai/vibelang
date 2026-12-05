/**
 * The model client's own retry (VIP-62 rule 8): a transport fault, a request
 * that got no response, is asked again within a bound. Inside a task that
 * declares a `retryPolicy` the client does not retry, so one layer retries
 * one failure and retries do not multiply.
 *
 * @internal
 */
import * as Effect from "effect/Effect"
import * as Schedule from "effect/Schedule"
import * as HttpClient from "effect/http/HttpClient"
import * as HttpClientError from "effect/http/HttpClientError"
import * as Activity from "effect/workflow/Activity"

/** Requests after the first that one call may make for transport faults. */
export const transportRetries = 2

const backoff = Schedule.exponential("100 millis")

const isTransportFault = (error: unknown): boolean =>
  HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError"

// `Activity.retry`, which a task with a `retryPolicy` runs under, is what
// sets the attempt; everywhere else the attempt is only its default.
const retriedByTask: Effect.Effect<boolean> = Effect.contextWith((context) =>
  Effect.succeed(context.mapUnsafe.has(Activity.CurrentAttempt.key)))

/**
 * `client`, asking again after a transport fault: at most
 * {@link transportRetries} more requests, with exponential backoff from 100
 * milliseconds. A response, whatever its status, is never asked for again
 * here. The decision is made per request, where the request runs.
 */
export const retrying = (client: HttpClient.HttpClient): HttpClient.HttpClient =>
  HttpClient.transformResponse(client, (response) =>
    Effect.flatMap(retriedByTask, (off) =>
      off ? response : Effect.retry(response, { while: isTransportFault, times: transportRetries, schedule: backoff })))
