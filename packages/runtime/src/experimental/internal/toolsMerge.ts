/**
 * Joins toolkits that already have handlers (VIP-64 rule 12): the standard
 * sets, a custom `Toolkit` with its handlers provided, an MCP server's
 * toolkit, a memory toolkit. Effect's `Toolkit.merge` joins declarations
 * before handlers are provided; this joins what an agent is handed.
 *
 * @internal
 */
import * as AiError from "effect/ai/AiError"
import * as Effect from "effect/Effect"
import type * as Tool from "effect/ai/Tool"
import type * as Toolkit from "effect/ai/Toolkit"

type Handled = Toolkit.WithHandler<Record<string, Tool.Any>>

/**
 * One toolkit holding every tool of `toolkits`, each call reaching the
 * handler of the toolkit that brought the tool. `clash` builds the failure
 * for a name two toolkits both hold.
 */
export const merge = <E>(
  toolkits: ReadonlyArray<Handled | Effect.Effect<Handled, unknown, unknown>>,
  clash: (name: string) => E
): Effect.Effect<Handled, unknown, unknown> =>
  Effect.gen(function*() {
    const owners = new Map<string, Handled>()
    // No prototype: a tool named `__proto__` is an own entry like any other.
    const tools: Record<string, Tool.Any> = Object.create(null)
    for (const given of toolkits) {
      const toolkit = Effect.isEffect(given) ? yield* given : given
      for (const [name, tool] of Object.entries(toolkit.tools)) {
        if (owners.has(name)) return yield* Effect.fail(clash(name))
        owners.set(name, toolkit)
        tools[name] = tool
      }
    }
    const handle: Handled["handle"] = (name, params, toolCallId, options) => {
      const owner = owners.get(name)
      // A name no toolkit declared reaches no handler: it is answered as
      // Effect's own toolkit answers it.
      if (owner === undefined) {
        return Effect.fail(AiError.make({
          module: "Toolkit",
          method: `${name}.handle`,
          reason: new AiError.ToolNotFoundError({ toolName: name, availableTools: [...owners.keys()] })
        }))
      }
      return owner.handle(name, params, toolCallId, options)
    }
    return { tools, handle }
  })
