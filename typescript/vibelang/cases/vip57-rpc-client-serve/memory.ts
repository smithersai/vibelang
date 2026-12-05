import { Context, Effect, Layer, Queue, Schema } from "effect"
import { RpcClient, RpcClientError, RpcServer } from "effect/rpc"
import type { FromClientEncoded, FromServerEncoded } from "effect/rpc/RpcMessage"

/**
 * A client and a server Rpc protocol joined in memory, for one test. Every
 * message is cloned, as a transport copies it. While `fault.on` is true each
 * client send fails as a transport does.
 */
export const memory = (fault: { on: boolean }): Layer.Layer<RpcClient.Protocol | RpcServer.Protocol> =>
  Layer.effectContext(Effect.gen(function*() {
    let toServer: (clientId: number, data: FromClientEncoded) => Effect.Effect<void> = () => Effect.void
    let toClient: (clientId: number, data: FromServerEncoded) => Effect.Effect<void> = () => Effect.void
    const disconnects = yield* Queue.make<number>()
    const clientIds = new Set<number>()
    const server = yield* RpcServer.Protocol.make((write) => {
      toServer = write
      return Effect.succeed({
        disconnects,
        send: (clientId: number, response: FromServerEncoded) => Effect.suspend(() => toClient(clientId, structuredClone(response))),
        end: () => Effect.void,
        clientIds: Effect.sync(() => clientIds),
        initialMessage: Effect.succeedNone,
        supportsAck: true,
        supportsTransferables: false,
        supportsSpanPropagation: false,
        supportsNotifications: false,
        codecFor: Schema.toCodecJson
      })
    })
    const client = yield* RpcClient.Protocol.make((write) => {
      toClient = write
      return Effect.succeed({
        send: (clientId: number, request: FromClientEncoded) =>
          fault.on
            ? Effect.fail(new RpcClientError.RpcClientError({
              reason: new RpcClientError.RpcClientDefect({ message: "link down", cause: "link down" })
            }))
            : Effect.suspend(() => {
              clientIds.add(clientId)
              return toServer(clientId, structuredClone(request))
            }),
        supportsAck: true,
        supportsTransferables: false,
        codecFor: Schema.toCodecJson
      })
    })
    return Context.add(Context.make(RpcServer.Protocol, server), RpcClient.Protocol, client)
  }))
