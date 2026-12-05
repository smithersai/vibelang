/**
 * VIP-81: a `slice<T>` argument crosses as (pointer, element count). The
 * count is in elements of the declared T, never in bytes and never in
 * elements of whatever view carries the bytes, so a native callee that
 * honours it stays inside the view. Both the Bun and the Node bridge size
 * slices through this one rule.
 */

/** Byte width of each slice element type whose size no target changes. */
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
  f64: 8
}

/** Architectures, as `process.arch` names them, whose C pointers and `size_t` are 4 bytes. */
const FOUR_BYTE_POINTER_ARCHES: ReadonlySet<string> = new Set([
  "ia32",
  "x32",
  "arm",
  "mips",
  "mipsel",
  "ppc",
  "s390",
  "riscv32",
  "wasm32"
])

/** The size of a C pointer, and so of `usize` and `isize`, in the running process. */
export const hostPointerSize = (): 4 | 8 => {
  const arch = (globalThis as { readonly process?: { readonly arch?: string } }).process?.arch
  return arch !== undefined && FOUR_BYTE_POINTER_ARCHES.has(arch) ? 4 : 8
}

const isPointerSized = (elem: string): boolean =>
  elem === "usize" || elem === "isize" || elem === "ptr" || elem === "cstring" || elem.startsWith("ptr<") ||
  elem.startsWith("mut ptr")

const elementOf = (spec: string): string => spec.slice(spec.indexOf("<") + 1, spec.lastIndexOf(">")).trim()

/**
 * The element count a `slice<T>` argument advertises to native code: the
 * elements of the declared `T` inside the view. The view's own elements must
 * be `T`'s width (a `DataView` counts as 1-byte elements): a byte view handed
 * to a `slice<u32>` is refused rather than reinterpreted, because VIP-81 does
 * not define that reinterpretation and refusing it can be relaxed later while
 * reinterpreting bytes cannot be taken back. A view that does not hold a whole
 * number of aligned `T`s, or a `T` the bridge cannot size, is rejected too,
 * because a callee that trusts the count would read or write past the view.
 *
 * `usize`, `isize` and pointers are as wide as the target's pointer. The
 * compiler types their slices for 8-byte pointers (`BigUint64Array`,
 * `BigInt64Array`). Under a 4-byte pointer a view of 8-byte elements is
 * rejected: native code would read each element as two.
 */
export const sliceElementCount = (
  spec: string,
  buf: ArrayBufferView,
  where: string,
  pointerSize: 4 | 8 = hostPointerSize()
): number => {
  const elem = elementOf(spec)
  const width = isPointerSized(elem) ? pointerSize : SLICE_ELEMENT_WIDTH[elem]
  if (width === undefined) {
    throw new TypeError(`Cannot size the element type of ${spec} ${where}; pass a ptr<T> and an explicit length`)
  }
  const viewWidth = (buf as { readonly BYTES_PER_ELEMENT?: number }).BYTES_PER_ELEMENT ?? 1
  if (viewWidth !== width) {
    throw new TypeError(
      `A view of ${viewWidth}-byte elements cannot be a ${spec} ${where}: ${elem} is ${width} bytes wide on this target`
    )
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
