// UTF-16 (JavaScript) <-> UTF-8 (Go byte) offset conversion for hosts that negotiate utf-8 positions.
// ASCII text, the common case, converts as the identity without allocating.

export interface OffsetCodec {
  toWire(offset: number): number
  fromWire(offset: number): number
}

const identity: OffsetCodec = { toWire: offset => offset, fromWire: offset => offset }

// eslint-disable-next-line no-control-regex
const NON_ASCII = /[^\u0000-\u007f]/

export function codecFor(text: string, encoding: "utf-8" | "utf-16"): OffsetCodec {
  if (encoding === "utf-16" || !NON_ASCII.test(text)) return identity
  // bytes[i] = UTF-8 offset of UTF-16 offset i.
  const bytes = new Uint32Array(text.length + 1)
  let b = 0
  for (let i = 0; i < text.length; i++) {
    bytes[i] = b
    const c = text.charCodeAt(i)
    if (c < 0x80) b += 1
    else if (c < 0x800) b += 2
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) { bytes[++i] = b; b += 4 }
    else b += 3
  }
  bytes[text.length] = b
  return {
    toWire: offset => bytes[Math.max(0, Math.min(offset, text.length))],
    fromWire(offset) {
      let lo = 0, hi = text.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (bytes[mid] < offset) lo = mid + 1
        else hi = mid
      }
      return lo
    },
  }
}
