// The LSP base protocol: JSON-RPC messages framed by a Content-Length header, over byte streams.

/** Reads framed messages from `input` until it ends or `onMessage` returns true. */
export async function readMessages(input, onMessage) {
  let buffer = Buffer.alloc(0)
  for await (const chunk of input) {
    buffer = Buffer.concat([buffer, typeof chunk === "string" ? Buffer.from(chunk) : chunk])
    for (;;) {
      const head = buffer.indexOf("\r\n\r\n")
      if (head < 0) break
      const length = Number(/content-length:\s*(\d+)/i.exec(buffer.subarray(0, head).toString("latin1"))?.[1] ?? NaN)
      if (!Number.isFinite(length)) throw new Error("LSP message without a Content-Length header")
      if (buffer.length < head + 4 + length) break
      const body = buffer.subarray(head + 4, head + 4 + length).toString("utf8")
      buffer = buffer.subarray(head + 4 + length)
      if (onMessage(JSON.parse(body)) === true) return
    }
  }
}

/** A function that writes one framed message to `output`. */
export function messageWriter(output) {
  return (message) => {
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...message }), "utf8")
    output.write(Buffer.concat([Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "latin1"), body]))
  }
}
