/**
 * VIP-81: Exact C11 / Rust #[repr(C)] / Zig extern struct ABI layout engine
 * and zero-copy DataView struct views.
 */

export type StructFieldPrimitive =
  | "bool"
  | "i8"
  | "u8"
  | "i16"
  | "u16"
  | "i32"
  | "u32"
  | "i64"
  | "u64"
  | "isize"
  | "usize"
  | "f32"
  | "f64"
  | "ptr"
  | "mut ptr"
  | "cstring"
  | `ptr<${string}>`
  | `mut ptr<${string}>`
  | `slice<${string}>`
  | `mut slice<${string}>`

export type StructFieldSpec = StructFieldPrimitive | StructCodec<Record<string, StructFieldSpec>>

export type StructFieldsSpec = Readonly<Record<string, StructFieldSpec>>

export interface FieldLayout {
  readonly name: string
  readonly spec: StructFieldSpec
  readonly offset: number
  readonly size: number
  readonly align: number
}

export interface StructLayout<F extends StructFieldsSpec = StructFieldsSpec> {
  readonly size: number
  readonly align: number
  readonly offsets: { readonly [K in keyof F]: number }
  readonly fields: ReadonlyArray<FieldLayout>
  readonly pointerSize: 4 | 8
  readonly wideScalarAlign: 4 | 8
}

export type StructFieldTsType<S extends StructFieldSpec> =
  S extends "bool" ? boolean
  : S extends "i8" | "u8" | "i16" | "u16" | "i32" | "u32" | "f32" | "f64" ? number
  : S extends "i64" | "u64" | "isize" | "usize" ? bigint
  : S extends "ptr" | "mut ptr" | "cstring" | `ptr<${string}>` | `mut ptr<${string}>` ? bigint
  : S extends `slice<${string}>` | `mut slice<${string}>` ? { readonly ptr: bigint; readonly len: bigint }
  : S extends StructCodec<infer Nested> ? StructRecord<Nested>
  : never

export type StructRecord<F extends StructFieldsSpec> = {
  [K in keyof F]: StructFieldTsType<F[K]>
}

export interface StructView<F extends StructFieldsSpec> {
  readonly buffer: Uint8Array
  readonly byteOffset: number
  readonly size: number
  readonly align: number
  readonly get: <K extends keyof F>(field: K) => StructFieldTsType<F[K]>
  readonly set: <K extends keyof F>(field: K, value: StructFieldTsType<F[K]>) => void
  readonly toObject: () => StructRecord<F>
  readonly writeObject: (value: Partial<StructRecord<F>>) => void
}

export interface StructCodec<F extends StructFieldsSpec> {
  readonly kind: "vibe:ffi/StructCodec"
  readonly spec: F
  readonly size: number
  readonly align: number
  readonly offsets: { readonly [K in keyof F]: number }
  readonly layout: StructLayout<F>
  readonly alloc: (initial?: Partial<StructRecord<F>>) => Uint8Array
  readonly view: (buf: Uint8Array | ArrayBuffer, byteOffset?: number) => StructView<F>
  readonly read: (buf: Uint8Array | ArrayBuffer, byteOffset?: number) => StructRecord<F>
  readonly write: (buf: Uint8Array | ArrayBuffer, value: Partial<StructRecord<F>>, byteOffset?: number) => void
}

const isStructCodec = (v: unknown): v is StructCodec<Record<string, StructFieldSpec>> =>
  typeof v === "object" && v !== null && (v as { kind?: unknown }).kind === "vibe:ffi/StructCodec"

export const alignUp = (offset: number, align: number): number => {
  if (align <= 1) return offset
  const rem = offset % align
  return rem === 0 ? offset : offset + (align - rem)
}

export const primitiveSizeAlign = (
  spec: StructFieldPrimitive,
  pointerSize: 4 | 8 = 8
): { readonly size: number; readonly align: number } => {
  if (spec.startsWith("ptr") || spec.startsWith("mut ptr") || spec === "cstring") {
    return { size: pointerSize, align: pointerSize }
  }
  if (spec.startsWith("slice<") || spec.startsWith("mut slice<")) {
    return { size: pointerSize * 2, align: pointerSize }
  }
  switch (spec) {
    case "bool":
    case "i8":
    case "u8":
      return { size: 1, align: 1 }
    case "i16":
    case "u16":
      return { size: 2, align: 2 }
    case "i32":
    case "u32":
    case "f32":
      return { size: 4, align: 4 }
    case "i64":
    case "u64":
    case "f64":
      return { size: 8, align: 8 }
    case "isize":
    case "usize":
      return { size: pointerSize, align: pointerSize }
    default:
      throw new Error(`Unsupported Vibe ABI v1 struct field type: ${String(spec)}`)
  }
}

/**
 * The alignment of `i64`, `u64` and `f64` inside a struct is the one layout
 * fact that pointer width does not decide: i386 System V uses 4, while 32-bit
 * Windows and 32-bit ARM use 8. A 4-byte-pointer layout therefore has to name
 * it; guessing would read the wrong bytes on one of those targets.
 */
const resolveWideScalarAlign = (pointerSize: 4 | 8, wideScalarAlign: 4 | 8 | undefined): 4 | 8 => {
  if (pointerSize === 8) {
    if (wideScalarAlign === 4) {
      throw new RangeError("FFI struct layout: no supported 64-bit ABI aligns 8-byte scalars to 4")
    }
    return 8
  }
  if (wideScalarAlign === undefined) {
    throw new RangeError(
      "FFI struct layout: pointerSize 4 needs wideScalarAlign (4 for i386 System V, 8 for 32-bit Windows and ARM)"
    )
  }
  return wideScalarAlign
}

const capScalarAlign = (
  entry: { readonly size: number; readonly align: number },
  wide: 4 | 8
): { readonly size: number; readonly align: number } =>
  entry.align > wide ? { size: entry.size, align: wide } : entry

/**
 * Compute exact C11 / Rust #[repr(C)] / Zig extern struct layout.
 * Guarantees:
 * - Every field offset is aligned to its field alignment (`offset % field.align === 0`)
 * - Fields are strictly monotonic and non-overlapping (`prev.offset + prev.size <= curr.offset`)
 * - Total struct size is a multiple of `align` (`size % align === 0`)
 */
export const computeStructLayout = <F extends StructFieldsSpec>(
  spec: F,
  pointerSize: 4 | 8 = 8,
  wideScalarAlign?: 4 | 8
): StructLayout<F> => {
  const wide = resolveWideScalarAlign(pointerSize, wideScalarAlign)
  let cursor = 0
  let maxAlign = 1
  const fields: Array<FieldLayout> = []
  const offsets: Record<string, number> = {}

  for (const [name, fieldSpec] of Object.entries(spec)) {
    const { size, align } = isStructCodec(fieldSpec)
      ? { size: fieldSpec.size, align: fieldSpec.align }
      : capScalarAlign(primitiveSizeAlign(fieldSpec, pointerSize), wide)
    const offset = alignUp(cursor, align)
    offsets[name] = offset
    fields.push({ name, spec: fieldSpec, offset, size, align })
    cursor = offset + size
    if (align > maxAlign) maxAlign = align
  }

  const size = fields.length === 0 ? 0 : alignUp(cursor, maxAlign)
  return {
    size,
    align: maxAlign,
    offsets: offsets as { readonly [K in keyof F]: number },
    fields,
    pointerSize,
    wideScalarAlign: wide
  }
}

const toUint8Array = (buf: Uint8Array | ArrayBuffer, byteOffset: number, size: number): Uint8Array => {
  if (buf instanceof ArrayBuffer) {
    if (byteOffset < 0 || byteOffset + size > buf.byteLength) {
      throw new RangeError(`Buffer too small for struct: need ${byteOffset + size} bytes, got ${buf.byteLength}`)
    }
    return new Uint8Array(buf, byteOffset, size)
  }
  if (byteOffset < 0 || byteOffset + size > buf.byteLength) {
    throw new RangeError(`Uint8Array too small for struct: need ${byteOffset + size} bytes, got ${buf.byteLength}`)
  }
  return new Uint8Array(buf.buffer, buf.byteOffset + byteOffset, size)
}

const readField = (dv: DataView, field: FieldLayout, pointerSize: 4 | 8, littleEndian: boolean): unknown => {
  const { spec, offset } = field
  if (isStructCodec(spec)) {
    return spec.read(new Uint8Array(dv.buffer, dv.byteOffset + offset, field.size))
  }
  if (spec.startsWith("slice<") || spec.startsWith("mut slice<")) {
    const ptr = pointerSize === 8 ? dv.getBigUint64(offset, littleEndian) : BigInt(dv.getUint32(offset, littleEndian))
    const len = pointerSize === 8
      ? dv.getBigUint64(offset + pointerSize, littleEndian)
      : BigInt(dv.getUint32(offset + pointerSize, littleEndian))
    return { ptr, len }
  }
  if (spec.startsWith("ptr") || spec.startsWith("mut ptr") || spec === "cstring") {
    return pointerSize === 8 ? dv.getBigUint64(offset, littleEndian) : BigInt(dv.getUint32(offset, littleEndian))
  }
  switch (spec) {
    case "bool": return dv.getUint8(offset) !== 0
    case "i8": return dv.getInt8(offset)
    case "u8": return dv.getUint8(offset)
    case "i16": return dv.getInt16(offset, littleEndian)
    case "u16": return dv.getUint16(offset, littleEndian)
    case "i32": return dv.getInt32(offset, littleEndian)
    case "u32": return dv.getUint32(offset, littleEndian)
    case "i64": return dv.getBigInt64(offset, littleEndian)
    case "u64": return dv.getBigUint64(offset, littleEndian)
    case "isize": return pointerSize === 8 ? dv.getBigInt64(offset, littleEndian) : BigInt(dv.getInt32(offset, littleEndian))
    case "usize": return pointerSize === 8 ? dv.getBigUint64(offset, littleEndian) : BigInt(dv.getUint32(offset, littleEndian))
    case "f32": return dv.getFloat32(offset, littleEndian)
    case "f64": return dv.getFloat64(offset, littleEndian)
    default: throw new Error(`Unsupported field read: ${String(spec)}`)
  }
}

const writeField = (dv: DataView, field: FieldLayout, value: unknown, pointerSize: 4 | 8, littleEndian: boolean): void => {
  const { spec, offset } = field
  if (isStructCodec(spec)) {
    spec.write(new Uint8Array(dv.buffer, dv.byteOffset + offset, field.size), value as Record<string, never>)
    return
  }
  if (spec.startsWith("slice<") || spec.startsWith("mut slice<")) {
    const s = value as { readonly ptr: bigint | number; readonly len: bigint | number }
    if (pointerSize === 8) {
      dv.setBigUint64(offset, BigInt(s.ptr), littleEndian)
      dv.setBigUint64(offset + pointerSize, BigInt(s.len), littleEndian)
    } else {
      dv.setUint32(offset, Number(s.ptr), littleEndian)
      dv.setUint32(offset + pointerSize, Number(s.len), littleEndian)
    }
    return
  }
  if (spec.startsWith("ptr") || spec.startsWith("mut ptr") || spec === "cstring") {
    if (pointerSize === 8) dv.setBigUint64(offset, BigInt(value as bigint | number), littleEndian)
    else dv.setUint32(offset, Number(value), littleEndian)
    return
  }
  switch (spec) {
    case "bool": dv.setUint8(offset, value ? 1 : 0); return
    case "i8": dv.setInt8(offset, Number(value)); return
    case "u8": dv.setUint8(offset, Number(value)); return
    case "i16": dv.setInt16(offset, Number(value), littleEndian); return
    case "u16": dv.setUint16(offset, Number(value), littleEndian); return
    case "i32": dv.setInt32(offset, Number(value), littleEndian); return
    case "u32": dv.setUint32(offset, Number(value), littleEndian); return
    case "i64": dv.setBigInt64(offset, BigInt(value as bigint | number), littleEndian); return
    case "u64": dv.setBigUint64(offset, BigInt(value as bigint | number), littleEndian); return
    case "isize":
      if (pointerSize === 8) dv.setBigInt64(offset, BigInt(value as bigint | number), littleEndian)
      else dv.setInt32(offset, Number(value), littleEndian)
      return
    case "usize":
      if (pointerSize === 8) dv.setBigUint64(offset, BigInt(value as bigint | number), littleEndian)
      else dv.setUint32(offset, Number(value), littleEndian)
      return
    case "f32": dv.setFloat32(offset, Number(value), littleEndian); return
    case "f64": dv.setFloat64(offset, Number(value), littleEndian); return
    default: throw new Error(`Unsupported field write: ${String(spec)}`)
  }
}

/** Create a zero-copy C-layout struct codec (`FFI.struct`). */
export const createStructCodec = <const F extends StructFieldsSpec>(
  spec: F,
  options?: { readonly pointerSize?: 4 | 8; readonly wideScalarAlign?: 4 | 8; readonly littleEndian?: boolean }
): StructCodec<F> => {
  const pointerSize = options?.pointerSize ?? 8
  const littleEndian = options?.littleEndian ?? true
  const layout = computeStructLayout(spec, pointerSize, options?.wideScalarAlign)
  const fieldByName = new Map<string, FieldLayout>(layout.fields.map((f) => [f.name, f]))

  const view = (buf: Uint8Array | ArrayBuffer, byteOffset = 0): StructView<F> => {
    const slice = toUint8Array(buf, byteOffset, layout.size)
    const dv = new DataView(slice.buffer, slice.byteOffset, slice.byteLength)
    return {
      buffer: slice,
      byteOffset: slice.byteOffset,
      size: layout.size,
      align: layout.align,
      get: (field) => {
        const meta = fieldByName.get(String(field))
        if (!meta) throw new Error(`Unknown struct field: ${String(field)}`)
        return readField(dv, meta, pointerSize, littleEndian) as StructFieldTsType<F[typeof field]>
      },
      set: (field, value) => {
        const meta = fieldByName.get(String(field))
        if (!meta) throw new Error(`Unknown struct field: ${String(field)}`)
        writeField(dv, meta, value, pointerSize, littleEndian)
      },
      toObject: () => {
        const out: Record<string, unknown> = {}
        for (const f of layout.fields) out[f.name] = readField(dv, f, pointerSize, littleEndian)
        return out as StructRecord<F>
      },
      writeObject: (value) => {
        for (const f of layout.fields) {
          if (Object.prototype.hasOwnProperty.call(value, f.name)) {
            writeField(dv, f, (value as Record<string, unknown>)[f.name], pointerSize, littleEndian)
          }
        }
      }
    }
  }

  const codec: StructCodec<F> = {
    kind: "vibe:ffi/StructCodec",
    spec,
    size: layout.size,
    align: layout.align,
    offsets: layout.offsets,
    layout,
    alloc: (initial) => {
      const buf = new Uint8Array(layout.size)
      if (initial !== undefined) view(buf).writeObject(initial)
      return buf
    },
    view,
    read: (buf, byteOffset = 0) => view(buf, byteOffset).toObject(),
    write: (buf, value, byteOffset = 0) => view(buf, byteOffset).writeObject(value)
  }
  return codec
}
