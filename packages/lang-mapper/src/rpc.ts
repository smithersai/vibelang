// JSON-RPC 2.0 with LSP base-protocol framing (Content-Length headers), as internal/ipc's JSONRPCProtocol
// speaks it. Requests are handled concurrently; the mapper may send its own requests (reverse queryType).
import type { Readable, Writable } from "node:stream"

export type Handler = (method: string, params: unknown) => unknown

interface Message {
  readonly jsonrpc?: string
  readonly id?: number | string | null
  readonly method?: string
  readonly params?: unknown
  readonly result?: unknown
  readonly error?: { readonly code: number; readonly message: string }
}

export class RpcError extends Error {
  readonly code: number
  constructor(code: number, message: string) { super(message); this.code = code }
}

export class Connection {
  private buffer: Buffer = Buffer.alloc(0)
  private nextId = 1
  private readonly pending = new Map<number | string, { resolve(value: unknown): void; reject(error: Error): void }>()
  readonly closed: Promise<void>
  private readonly output: Writable
  private readonly handler: Handler

  constructor(input: Readable, output: Writable, handler: Handler) {
    this.output = output
    this.handler = handler
    this.closed = new Promise(resolve => {
      input.on("data", (chunk: Buffer) => this.receive(chunk))
      input.on("end", () => { this.fail("connection closed"); resolve() })
      input.on("error", () => { this.fail("connection failed"); resolve() })
    })
  }

  /** Sends a request to the peer (the host) and resolves with its result. */
  request(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      this.send({ jsonrpc: "2.0", id, method, params })
    })
  }

  private fail(reason: string): void {
    for (const pending of this.pending.values()) pending.reject(new Error(reason))
    this.pending.clear()
  }

  private send(message: Message): void {
    const body = Buffer.from(JSON.stringify(message), "utf8")
    this.output.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii"), body]))
  }

  private receive(chunk: Buffer): void {
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    for (;;) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n")
      if (headerEnd < 0) return
      const header = this.buffer.subarray(0, headerEnd).toString("ascii")
      const length = /content-length:\s*(\d+)/i.exec(header)?.[1]
      if (length === undefined) throw new RpcError(-32700, "missing Content-Length")
      const end = headerEnd + 4 + Number(length)
      if (this.buffer.length < end) return
      const body = this.buffer.subarray(headerEnd + 4, end).toString("utf8")
      this.buffer = this.buffer.subarray(end)
      this.dispatch(JSON.parse(body) as Message)
    }
  }

  private dispatch(message: Message): void {
    if (message.method === undefined) {
      const pending = message.id == null ? undefined : this.pending.get(message.id)
      if (!pending || message.id == null) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new RpcError(message.error.code, message.error.message))
      else pending.resolve(message.result)
      return
    }
    const { id, method, params } = message
    void (async () => {
      try {
        const result = await this.handler(method, params)
        if (id !== undefined && id !== null) this.send({ jsonrpc: "2.0", id, result: result ?? null })
      } catch (error) {
        if (id === undefined || id === null) return
        const code = error instanceof RpcError ? error.code : -32603
        this.send({ jsonrpc: "2.0", id, error: { code, message: error instanceof Error ? error.message : String(error) } })
      }
    })()
  }
}
