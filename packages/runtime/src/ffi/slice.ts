/**
 * VIP-81: a `slice<T>` argument crosses as (pointer, element count). The
 * count is in elements of T, so the view passed must have elements of T's
 * width: a byte view handed to a `slice<u32>` would count bytes where the
 * native side counts 4-byte words, and read or write past the buffer.
 */

const ELEMENT_BYTES: Readonly<Record<string, number>> = {
  u8: 1,
  i8: 1,
  u16: 2,
  i16: 2,
  u32: 4,
  i32: 4,
  f32: 4,
  u64: 8,
  i64: 8,
  usize: 8,
  isize: 8,
  f64: 8
}

/**
 * The element count of `view` as an argument for the slice type `spec`
 * (`"slice<u32>"`, `"mut slice<f64>"`). Throws a `TypeError` when the view's
 * elements are not the width of the slice's element.
 */
export const sliceLength = (spec: string, view: ArrayBufferView, symbol: string, index: number): number => {
  const width = ELEMENT_BYTES[spec.slice(spec.indexOf("<") + 1, -1).trim()]
  const typed = view as ArrayBufferView & { readonly BYTES_PER_ELEMENT?: number; readonly length?: number }
  const viewWidth = view instanceof DataView ? 1 : typed.BYTES_PER_ELEMENT ?? 1
  if (width !== undefined && width !== viewWidth) {
    throw new TypeError(
      `Parameter ${index} of ${symbol} is a ${spec}, whose elements are ${width} byte(s) wide, but the view passed has ${viewWidth}-byte elements`
    )
  }
  return view instanceof DataView ? view.byteLength : typed.length ?? view.byteLength
}
