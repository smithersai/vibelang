// Fixed-stride SharedArrayBuffer wire codec for Sendable values.
//
// Layout rules mirror ComputeWireLayout in
// typescript/tsc/internal/vibelangaot/contracts.go: a struct starts with an
// int32 discriminant tag at offset 0, then its fields at natural alignment
// (4 or 8 bytes), and the total size is padded to the struct's alignment.
//
// Variable-length data (strings and numeric arrays) lives in a sidecar arena in
// the same buffer. The fixed-stride slot holds two int32 words:
// (absolute byte offset, length). The length counts UTF-8 bytes for a string
// and elements for an array.
//
// Compiled code calls the typed read/write methods with constant offsets. The
// layout-driven `encode`/`decode` pair is the generic path for dynamic callers
// and tests. Neither path serializes through JSON. Multi-byte values use the
// platform byte order, which is little-endian on every supported target.
//
// Arena bounds. A codec reads variable-length data only inside its readable
// region `[arenaStart, arenaEnd)` and writes it only inside its write window
// `[arenaFloor, arenaLimit)`, which `setArena` places inside the readable
// region. A pointer or length word that leaves those bounds throws a
// RangeError instead of touching the control header, a fixed-stride slot or
// another task's window.

import { $utf8ByteLength, $utf8Read, $utf8Write } from "./utf8.ts";

// WireFieldType values. 1..6 mirror the Go enum in contracts.go.
export const $WIRE_INT32 = 1 as const;
export const $WIRE_FLOAT64 = 2 as const;
export const $WIRE_BOOL = 3 as const;
export const $WIRE_STRING = 4 as const;
export const $WIRE_STRUCT = 5 as const;
export const $WIRE_INT32_ARRAY = 6 as const;
// Runtime extensions that contracts.go does not define yet.
export const $WIRE_FLOAT64_ARRAY = 7 as const;
export const $WIRE_TAGGED_UNION = 8 as const;

export type $WireFieldType = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export interface $WireField {
  readonly name: string;
  readonly type: $WireFieldType;
  readonly offset: number;
  readonly size: number;
  /** Nested layout for `$WIRE_STRUCT`, otherwise null. */
  readonly layout: $WireLayout | null;
  /** Variant layouts for `$WIRE_TAGGED_UNION`, otherwise null. */
  readonly variants: readonly $WireLayout[] | null;
}

export interface $WireLayout {
  readonly typeName: string;
  readonly tagID: number;
  readonly byteSize: number;
  readonly alignment: number;
  readonly fields: readonly $WireField[];
}

/** Mirrors the Go `FieldDecl`: a field name and its TypeScript type text. */
export interface $FieldDecl {
  readonly name: string;
  readonly typeText: string;
}

export type $WireType =
  | { readonly kind: "int32" }
  | { readonly kind: "float64" }
  | { readonly kind: "bool" }
  | { readonly kind: "string" }
  | { readonly kind: "int32-array" }
  | { readonly kind: "float64-array" }
  | { readonly kind: "struct"; readonly layout: $WireLayout }
  | { readonly kind: "tagged-union"; readonly variants: readonly $WireLayout[] };

export interface $WireFieldSpec {
  readonly name: string;
  readonly type: $WireType;
}

export type $WireValue = number | boolean | string | Int32Array | Float64Array | $WireStruct;

/** A decoded struct: its fields by name plus `$tag`, the layout's tag id. */
export interface $WireStruct {
  readonly $tag?: number;
  readonly [field: string]: $WireValue | undefined;
}

const $T_INT32: $WireType = { kind: "int32" };
const $T_FLOAT64: $WireType = { kind: "float64" };
const $T_BOOL: $WireType = { kind: "bool" };
const $T_STRING: $WireType = { kind: "string" };

/** Mirrors `wireSpecForTS` in contracts.go. Unknown type text maps to float64. */
export function $wireTypeForTS(typeText: string): $WireType {
  switch (typeText) {
    case "int32":
      return $T_INT32;
    case "boolean":
      return $T_BOOL;
    case "string":
      return $T_STRING;
    default:
      return $T_FLOAT64;
  }
}

function $alignUp(offset: number, alignment: number): number {
  const rem = offset % alignment;
  return rem === 0 ? offset : offset + alignment - rem;
}

function $makeField(name: string, type: $WireType, offset: number): $WireField {
  switch (type.kind) {
    case "int32":
      return { name, type: $WIRE_INT32, offset, size: 4, layout: null, variants: null };
    case "float64":
      return { name, type: $WIRE_FLOAT64, offset, size: 8, layout: null, variants: null };
    case "bool":
      return { name, type: $WIRE_BOOL, offset, size: 4, layout: null, variants: null };
    case "string":
      return { name, type: $WIRE_STRING, offset, size: 8, layout: null, variants: null };
    case "int32-array":
      return { name, type: $WIRE_INT32_ARRAY, offset, size: 8, layout: null, variants: null };
    case "float64-array":
      return { name, type: $WIRE_FLOAT64_ARRAY, offset, size: 8, layout: null, variants: null };
    case "struct":
      return { name, type: $WIRE_STRUCT, offset, size: type.layout.byteSize, layout: type.layout, variants: null };
    case "tagged-union":
      return {
        name,
        type: $WIRE_TAGGED_UNION,
        offset,
        size: $unionSize(type.variants),
        layout: null,
        variants: type.variants,
      };
  }
}

function $unionAlignment(variants: readonly $WireLayout[]): number {
  let alignment = 4;
  for (let i = 0; i < variants.length; i++) {
    if (variants[i]!.alignment > alignment) alignment = variants[i]!.alignment;
  }
  return alignment;
}

function $unionSize(variants: readonly $WireLayout[]): number {
  let size = 4;
  for (let i = 0; i < variants.length; i++) {
    if (variants[i]!.byteSize > size) size = variants[i]!.byteSize;
  }
  return $alignUp(size, $unionAlignment(variants));
}

function $alignmentOf(type: $WireType): number {
  switch (type.kind) {
    case "float64":
      return 8;
    case "struct":
      return type.layout.alignment;
    case "tagged-union":
      return $unionAlignment(type.variants);
    default:
      return 4;
  }
}

/**
 * Packs typed fields after the leading int32 tag. A nested struct is embedded
 * inline with its own leading tag. A tagged union reserves the size of its
 * largest variant; the variant's leading tag is the discriminant.
 */
export function $computeWireLayoutOf(typeName: string, tagID: number, fields: readonly $WireFieldSpec[]): $WireLayout {
  let alignment = 4;
  let offset = 4;
  const out: $WireField[] = [];
  for (let i = 0; i < fields.length; i++) {
    const spec = fields[i]!;
    const align = $alignmentOf(spec.type);
    if (align > alignment) alignment = align;
    offset = $alignUp(offset, align);
    const field = $makeField(spec.name, spec.type, offset);
    out.push(field);
    offset += field.size;
  }
  return { typeName, tagID, byteSize: $alignUp(offset, alignment), alignment, fields: out };
}

/** Exact port of `ComputeWireLayout` in contracts.go. */
export function $computeWireLayout(typeName: string, tagID: number, fields: readonly $FieldDecl[]): $WireLayout {
  const specs: $WireFieldSpec[] = [];
  for (let i = 0; i < fields.length; i++) {
    specs.push({ name: fields[i]!.name, type: $wireTypeForTS(fields[i]!.typeText) });
  }
  return $computeWireLayoutOf(typeName, tagID, specs);
}

export { $utf8ByteLength, $utf8Read, $utf8Write } from "./utf8.ts";

function $isStruct(value: $WireValue | undefined): value is $WireStruct {
  return typeof value === "object" && value !== null && !ArrayBuffer.isView(value);
}

function $fieldError(layout: $WireLayout, field: $WireField, expected: string): TypeError {
  return new TypeError(`${layout.typeName}.${field.name}: expected ${expected}`);
}

export class $SABCodec {
  readonly buffer: SharedArrayBuffer | ArrayBuffer;
  readonly view: DataView;
  readonly int32: Int32Array;
  readonly float64: Float64Array;
  readonly bytes: Uint8Array;
  /** First byte a variable-length read or write may touch. */
  readonly arenaStart: number;
  /** One past the last byte a variable-length read may touch. */
  readonly arenaEnd: number;
  /** Arena cursor used by `encode`. `setArena` places it at a window start. */
  arena: number;
  /** First byte a variable-length write may touch. */
  arenaFloor: number;
  /** One past the last byte a variable-length write may touch. */
  arenaLimit: number;

  /**
   * `arenaStart` and `arenaEnd` bound the readable arena. They default to the
   * whole buffer, which suits a standalone buffer with no control header.
   */
  constructor(buffer: SharedArrayBuffer | ArrayBuffer, arenaStart: number = 0, arenaEnd: number = buffer.byteLength) {
    if (!Number.isInteger(arenaStart) || !Number.isInteger(arenaEnd)) throw new RangeError("arena bounds must be integers");
    if (arenaStart < 0 || arenaEnd < arenaStart || arenaEnd > buffer.byteLength) {
      throw new RangeError(`arena [${arenaStart}, ${arenaEnd}) is outside the ${buffer.byteLength}-byte buffer`);
    }
    this.buffer = buffer;
    this.view = new DataView(buffer);
    this.int32 = new Int32Array(buffer, 0, buffer.byteLength >>> 2);
    this.float64 = new Float64Array(buffer, 0, buffer.byteLength >>> 3);
    this.bytes = new Uint8Array(buffer);
    this.arenaStart = arenaStart;
    this.arenaEnd = arenaEnd;
    this.arena = arenaStart;
    this.arenaFloor = arenaStart;
    this.arenaLimit = arenaEnd;
  }

  /**
   * Sets the write window to `[start, end)` and moves the cursor to `start`.
   * The window must lie inside the readable arena.
   */
  setArena(start: number, end: number): void {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < this.arenaStart || end < start || end > this.arenaEnd) {
      throw new RangeError(`arena window [${start}, ${end}) is outside [${this.arenaStart}, ${this.arenaEnd})`);
    }
    this.arena = start;
    this.arenaFloor = start;
    this.arenaLimit = end;
  }

  /** Throws unless `[start, start + byteLen)` lies inside the write window. */
  checkWrite(start: number, byteLen: number, what: string): void {
    if (byteLen === 0) return;
    if (!Number.isInteger(start) || start < this.arenaFloor || start + byteLen > this.arenaLimit) {
      const window = `[${this.arenaFloor}, ${this.arenaLimit})`;
      throw new RangeError(`${what} arena overflow: [${start}, ${start + byteLen}) is outside ${window}`);
    }
  }

  /**
   * Validates the signed (pointer, count) words of a slot against the
   * readable arena and returns the pointer. `width` is the element size.
   */
  checkRead(slotOffset: number, width: number, what: string): number {
    const slot = slotOffset >> 2;
    const ptr = this.int32[slot]!;
    const count = this.int32[slot + 1]!;
    if (count < 0 || ptr < this.arenaStart || ptr % width !== 0 || ptr + count * width > this.arenaEnd) {
      const arena = `[${this.arenaStart}, ${this.arenaEnd})`;
      throw new RangeError(`${what} slot at byte ${slotOffset} points at [${ptr}, ${ptr + count * width}), outside ${arena}`);
    }
    return ptr;
  }

  /** `offset` must be a multiple of 4. The value is stored as `v | 0`. */
  writeInt32(offset: number, v: number): void {
    this.int32[offset >> 2] = v;
  }

  readInt32(offset: number): number {
    return this.int32[offset >> 2]!;
  }

  writeFloat64(offset: number, v: number): void {
    this.view.setFloat64(offset, v, true);
  }

  readFloat64(offset: number): number {
    return this.view.getFloat64(offset, true);
  }

  writeBool(offset: number, v: boolean): void {
    this.int32[offset >> 2] = v ? 1 : 0;
  }

  readBool(offset: number): boolean {
    return this.int32[offset >> 2] !== 0;
  }

  /**
   * Writes `s` as UTF-8 at `arenaCursor`, stores (offset, byteLen) in the slot
   * and returns the next free arena offset.
   */
  writeString(slotOffset: number, arenaCursor: number, s: string): number {
    const worst = s.length * 3;
    this.checkWrite(arenaCursor, arenaCursor + worst > this.arenaLimit ? $utf8ByteLength(s) : worst, "string");
    const end = $utf8Write(this.bytes, arenaCursor, s);
    const slot = slotOffset >> 2;
    this.int32[slot] = arenaCursor;
    this.int32[slot + 1] = end - arenaCursor;
    return end;
  }

  readString(slotOffset: number): string {
    const byteLen = this.int32[(slotOffset >> 2) + 1]!;
    if (byteLen === 0) return "";
    return $utf8Read(this.bytes, this.checkRead(slotOffset, 1, "string"), byteLen);
  }

  /**
   * Copies `values` into the arena at the next 4-byte boundary, stores
   * (offset, element count) in the slot and returns the next free arena offset.
   */
  writeInt32Array(slotOffset: number, arenaCursor: number, values: Int32Array): number {
    const start = $alignUp(arenaCursor, 4);
    const end = start + values.length * 4;
    this.checkWrite(start, end - start, "int32 array");
    this.int32.set(values, start >> 2);
    const slot = slotOffset >> 2;
    this.int32[slot] = start;
    this.int32[slot + 1] = values.length;
    return end;
  }

  /** Returns a view into the buffer, not a copy. */
  readInt32Array(slotOffset: number): Int32Array {
    const count = this.int32[(slotOffset >> 2) + 1]!;
    if (count === 0) return this.int32.subarray(0, 0);
    const start = this.checkRead(slotOffset, 4, "int32 array") >> 2;
    return this.int32.subarray(start, start + count);
  }

  /**
   * Copies `values` into the arena at the next 8-byte boundary, stores
   * (offset, element count) in the slot and returns the next free arena offset.
   */
  writeFloat64Array(slotOffset: number, arenaCursor: number, values: Float64Array): number {
    const start = $alignUp(arenaCursor, 8);
    const end = start + values.length * 8;
    this.checkWrite(start, end - start, "float64 array");
    this.float64.set(values, start >> 3);
    const slot = slotOffset >> 2;
    this.int32[slot] = start;
    this.int32[slot + 1] = values.length;
    return end;
  }

  /** Returns a view into the buffer, not a copy. */
  readFloat64Array(slotOffset: number): Float64Array {
    const count = this.int32[(slotOffset >> 2) + 1]!;
    if (count === 0) return this.float64.subarray(0, 0);
    const start = this.checkRead(slotOffset, 8, "float64 array") >> 3;
    return this.float64.subarray(start, start + count);
  }

  /**
   * Encodes `value` at byte offset `base` following `layout`. Variable-length
   * fields are appended at `this.arena`, which advances.
   */
  encode(layout: $WireLayout, base: number, value: $WireStruct): void {
    this.int32[base >> 2] = layout.tagID;
    const fields = layout.fields;
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i]!;
      const at = base + field.offset;
      const v = value[field.name];
      switch (field.type) {
        case $WIRE_INT32:
          if (typeof v !== "number") throw $fieldError(layout, field, "int32");
          this.int32[at >> 2] = v;
          break;
        case $WIRE_FLOAT64:
          if (typeof v !== "number") throw $fieldError(layout, field, "float64");
          this.view.setFloat64(at, v, true);
          break;
        case $WIRE_BOOL:
          if (typeof v !== "boolean") throw $fieldError(layout, field, "boolean");
          this.int32[at >> 2] = v ? 1 : 0;
          break;
        case $WIRE_STRING:
          if (typeof v !== "string") throw $fieldError(layout, field, "string");
          this.arena = this.writeString(at, this.arena, v);
          break;
        case $WIRE_INT32_ARRAY:
          if (!(v instanceof Int32Array)) throw $fieldError(layout, field, "Int32Array");
          this.arena = this.writeInt32Array(at, this.arena, v);
          break;
        case $WIRE_FLOAT64_ARRAY:
          if (!(v instanceof Float64Array)) throw $fieldError(layout, field, "Float64Array");
          this.arena = this.writeFloat64Array(at, this.arena, v);
          break;
        case $WIRE_STRUCT:
          if (!$isStruct(v) || field.layout === null) throw $fieldError(layout, field, "struct");
          this.encode(field.layout, at, v);
          break;
        case $WIRE_TAGGED_UNION: {
          if (!$isStruct(v) || field.variants === null) throw $fieldError(layout, field, "tagged union");
          const variant = $findVariant(field.variants, v.$tag);
          if (variant === null) throw $fieldError(layout, field, "a `$tag` naming one of the union's variants");
          this.encode(variant, at, v);
          break;
        }
      }
    }
  }

  /**
   * Decodes the struct at byte offset `base`. Strings and arrays are copied
   * out, so the result stays valid after the buffer is reused.
   */
  decode(layout: $WireLayout, base: number): $WireStruct {
    const out: { [field: string]: $WireValue } = { $tag: layout.tagID };
    const fields = layout.fields;
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i]!;
      const at = base + field.offset;
      switch (field.type) {
        case $WIRE_INT32:
          out[field.name] = this.int32[at >> 2]!;
          break;
        case $WIRE_FLOAT64:
          out[field.name] = this.view.getFloat64(at, true);
          break;
        case $WIRE_BOOL:
          out[field.name] = this.int32[at >> 2] !== 0;
          break;
        case $WIRE_STRING:
          out[field.name] = this.readString(at);
          break;
        case $WIRE_INT32_ARRAY:
          out[field.name] = this.readInt32Array(at).slice();
          break;
        case $WIRE_FLOAT64_ARRAY:
          out[field.name] = this.readFloat64Array(at).slice();
          break;
        case $WIRE_STRUCT:
          if (field.layout === null) throw $fieldError(layout, field, "a nested layout");
          out[field.name] = this.decode(field.layout, at);
          break;
        case $WIRE_TAGGED_UNION: {
          const variant = field.variants === null ? null : $findVariant(field.variants, this.int32[at >> 2]);
          if (variant === null) throw $fieldError(layout, field, "a known discriminant tag");
          out[field.name] = this.decode(variant, at);
          break;
        }
      }
    }
    return out;
  }
}

function $findVariant(variants: readonly $WireLayout[], tag: number | undefined): $WireLayout | null {
  for (let i = 0; i < variants.length; i++) {
    if (variants[i]!.tagID === tag) return variants[i]!;
  }
  return null;
}
