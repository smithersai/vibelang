// UTF-8 helpers for the wire codec. `codec.ts` re-exports every name here.

/** Number of bytes `s` occupies as UTF-8. A lone surrogate counts as U+FFFD. */
export function $utf8ByteLength(s: string): number {
  let bytes = 0;
  const n = s.length;
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < n) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** Writes `s` as UTF-8 at `at` and returns the offset after the last byte. */
export function $utf8Write(bytes: Uint8Array, at: number, s: string): number {
  let p = at;
  const n = s.length;
  for (let i = 0; i < n; i++) {
    let c = s.charCodeAt(i);
    if (c < 0x80) {
      bytes[p++] = c;
      continue;
    }
    if (c < 0x800) {
      bytes[p++] = 0xc0 | (c >> 6);
      bytes[p++] = 0x80 | (c & 0x3f);
      continue;
    }
    if (c >= 0xd800 && c <= 0xdfff) {
      let paired = false;
      if (c <= 0xdbff && i + 1 < n) {
        const d = s.charCodeAt(i + 1);
        if (d >= 0xdc00 && d <= 0xdfff) {
          const cp = 0x10000 + ((c - 0xd800) << 10) + (d - 0xdc00);
          bytes[p++] = 0xf0 | (cp >> 18);
          bytes[p++] = 0x80 | ((cp >> 12) & 0x3f);
          bytes[p++] = 0x80 | ((cp >> 6) & 0x3f);
          bytes[p++] = 0x80 | (cp & 0x3f);
          i++;
          paired = true;
        }
      }
      if (paired) continue;
      c = 0xfffd;
    }
    bytes[p++] = 0xe0 | (c >> 12);
    bytes[p++] = 0x80 | ((c >> 6) & 0x3f);
    bytes[p++] = 0x80 | (c & 0x3f);
  }
  return p;
}

// `ignoreBOM` keeps a leading U+FEFF in the output, so a string that starts
// with one survives a round trip.
const $DECODER = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });

/**
 * Decodes `byteLen` UTF-8 bytes starting at `at` with the WHATWG decoder.
 * Every malformed sequence, overlong forms such as `C0 80` and encoded
 * surrogates included, yields U+FFFD. Throws when the range leaves `bytes`.
 */
export function $utf8Read(bytes: Uint8Array, at: number, byteLen: number): string {
  if (!Number.isInteger(at) || !Number.isInteger(byteLen) || at < 0 || byteLen < 0 || at + byteLen > bytes.length) {
    throw new RangeError(`utf-8 range [${at}, ${at + byteLen}) is outside the ${bytes.length}-byte buffer`);
  }
  if (byteLen === 0) return "";
  return $DECODER.decode(bytes.subarray(at, at + byteLen));
}
