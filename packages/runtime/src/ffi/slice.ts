/**
 * VIP-81: a `slice<T>` argument crosses as (pointer, element count). The
 * count is in elements of the declared T, never in bytes and never in
 * elements of whatever view carries the bytes, so a native callee that
 * honours it stays inside the view. Both the Bun and the Node bridge size
 * slices through this one rule.
 */

/** Byte width of each slice element type the bridge can size (64-bit hosts; `bun:ffi` has no 32-bit build). */
const SLICE_ELEMENT_WIDTH: Readonly<Record<string, number>> = {
  bool: 1,
  i8: 1,
  u8: 1,
  i16: 2,
  u16: 2,
  i32: 4,
  u32: 4,
  f32: 4,
  i64: 8,
  u64: 8,
  f64: 8,
  isize: 8,
  usize: 8,
  ptr: 8,
  cstring: 8
}

const sliceElementWidth = (spec: string): number | undefined => {
  const elem = spec.slice(spec.indexOf("<") + 1, spec.lastIndexOf(">")).trim()
  if (elem.startsWith("ptr<") || elem.startsWith("mut ptr")) return 8
  return SLICE_ELEMENT_WIDTH[elem]
}

/**
 * The element count a `slice<T>` argument advertises to native code: whole
 * elements of the declared `T` inside the view, whatever view type carries
 * the bytes. A view that does not hold a whole number of aligned `T`s, or a
 * `T` the bridge cannot size, is rejected, because a callee that trusts the
 * count would read or write past the view.
 */
export const sliceElementCount = (spec: string, buf: ArrayBufferView, where: string): number => {
  const width = sliceElementWidth(spec)
  if (width === undefined) {
    throw new TypeError(`Cannot size the element type of ${spec} ${where}; pass a ptr<T> and an explicit length`)
  }
  if (buf.byteLength % width !== 0) {
    throw new TypeError(
      `Buffer of ${buf.byteLength} bytes is not a whole number of ${width}-byte elements for ${spec} ${where}`
    )
  }
  if (buf.byteOffset % width !== 0) {
    throw new TypeError(
      `Buffer at byte offset ${buf.byteOffset} is not aligned to ${width} bytes for ${spec} ${where}`
    )
  }
  return buf.byteLength / width
}
