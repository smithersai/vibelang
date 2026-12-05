import { describe, expect, spyOn, test } from "bun:test";
import {
  $computeWireLayout,
  $computeWireLayoutOf,
  $SABCodec,
  $utf8ByteLength,
  $utf8Read,
  $utf8Write,
  $WIRE_BOOL,
  $WIRE_FLOAT64,
  $WIRE_FLOAT64_ARRAY,
  $WIRE_INT32,
  $WIRE_INT32_ARRAY,
  $WIRE_STRING,
  $WIRE_STRUCT,
  $WIRE_TAGGED_UNION,
  $wireTypeForTS,
} from "../src/codec.ts";
import type { $WireLayout, $WireStruct } from "../src/codec.ts";

const INT32_MAX = 2147483647;
const INT32_MIN = -2147483648;

function sab(bytes: number): SharedArrayBuffer {
  return new SharedArrayBuffer(bytes);
}

function fieldTable(layout: $WireLayout): Array<[string, number, number, number]> {
  return layout.fields.map((f) => [f.name, f.type, f.offset, f.size]);
}

describe("wire layout parity with ComputeWireLayout (contracts.go)", () => {
  test("WireFieldType values match the Go enum order", () => {
    expect([$WIRE_INT32, $WIRE_FLOAT64, $WIRE_BOOL, $WIRE_STRING, $WIRE_STRUCT, $WIRE_INT32_ARRAY]).toEqual([
      1, 2, 3, 4, 5, 6,
    ]);
    expect([$WIRE_FLOAT64_ARRAY, $WIRE_TAGGED_UNION]).toEqual([7, 8]);
  });

  test("wireSpecForTS: int32, boolean, string, and float64 for anything else", () => {
    expect($wireTypeForTS("int32").kind).toBe("int32");
    expect($wireTypeForTS("boolean").kind).toBe("bool");
    expect($wireTypeForTS("string").kind).toBe("string");
    expect($wireTypeForTS("number").kind).toBe("float64");
    expect($wireTypeForTS("Whatever").kind).toBe("float64");
  });

  test("an empty struct is the 4-byte tag", () => {
    const layout = $computeWireLayout("Unit", 3, []);
    expect(layout).toEqual({ typeName: "Unit", tagID: 3, byteSize: 4, alignment: 4, fields: [] });
  });

  test("int32 fields pack at 4-byte steps after the tag", () => {
    const layout = $computeWireLayout("P", 1, [
      { name: "a", typeText: "int32" },
      { name: "b", typeText: "boolean" },
      { name: "c", typeText: "string" },
    ]);
    expect(fieldTable(layout)).toEqual([
      ["a", $WIRE_INT32, 4, 4],
      ["b", $WIRE_BOOL, 8, 4],
      ["c", $WIRE_STRING, 12, 8],
    ]);
    expect([layout.byteSize, layout.alignment]).toEqual([20, 4]);
  });

  test("a float64 aligns to 8 and pads the total size to 8", () => {
    const layout = $computeWireLayout("Q", 2, [
      { name: "x", typeText: "number" },
      { name: "n", typeText: "int32" },
    ]);
    expect(fieldTable(layout)).toEqual([
      ["x", $WIRE_FLOAT64, 8, 8],
      ["n", $WIRE_INT32, 16, 4],
    ]);
    expect([layout.byteSize, layout.alignment]).toEqual([24, 8]);
  });

  test("mixed fields insert padding before each float64", () => {
    const layout = $computeWireLayout("R", 9, [
      { name: "i", typeText: "int32" },
      { name: "f", typeText: "number" },
      { name: "b", typeText: "boolean" },
      { name: "s", typeText: "string" },
      { name: "g", typeText: "number" },
    ]);
    expect(fieldTable(layout)).toEqual([
      ["i", $WIRE_INT32, 4, 4],
      ["f", $WIRE_FLOAT64, 8, 8],
      ["b", $WIRE_BOOL, 16, 4],
      ["s", $WIRE_STRING, 20, 8],
      ["g", $WIRE_FLOAT64, 32, 8],
    ]);
    expect([layout.byteSize, layout.alignment]).toEqual([40, 8]);
  });

  test("a nested struct embeds inline at its own alignment and size", () => {
    const inner = $computeWireLayout("Inner", 7, [{ name: "v", typeText: "number" }]);
    expect([inner.byteSize, inner.alignment]).toEqual([16, 8]);
    const outer = $computeWireLayoutOf("Outer", 8, [
      { name: "n", type: { kind: "int32" } },
      { name: "inner", type: { kind: "struct", layout: inner } },
      { name: "flag", type: { kind: "bool" } },
    ]);
    expect(fieldTable(outer)).toEqual([
      ["n", $WIRE_INT32, 4, 4],
      ["inner", $WIRE_STRUCT, 8, 16],
      ["flag", $WIRE_BOOL, 24, 4],
    ]);
    expect([outer.byteSize, outer.alignment]).toEqual([32, 8]);
  });

  test("a tagged union reserves its largest variant", () => {
    const small = $computeWireLayout("Small", 1, [{ name: "n", typeText: "int32" }]);
    const big = $computeWireLayout("Big", 2, [
      { name: "x", typeText: "number" },
      { name: "y", typeText: "number" },
    ]);
    const holder = $computeWireLayoutOf("Holder", 5, [
      { name: "u", type: { kind: "tagged-union", variants: [small, big] } },
      { name: "after", type: { kind: "int32" } },
    ]);
    expect(fieldTable(holder)).toEqual([
      ["u", $WIRE_TAGGED_UNION, 8, 24],
      ["after", $WIRE_INT32, 32, 4],
    ]);
    expect([holder.byteSize, holder.alignment]).toEqual([40, 8]);
  });
});

describe("$SABCodec scalar access", () => {
  test("exposes view, int32 and bytes over the same buffer", () => {
    const buffer = sab(64);
    const codec = new $SABCodec(buffer);
    expect(codec.view.buffer).toBe(buffer);
    expect(codec.int32.buffer).toBe(buffer);
    expect(codec.bytes.buffer).toBe(buffer);
    codec.writeInt32(8, 0x01020304);
    expect(codec.bytes[8]).toBe(4);
    expect(codec.view.getInt32(8, true)).toBe(0x01020304);
  });

  test("int32 boundary values round-trip and out-of-range values wrap", () => {
    const codec = new $SABCodec(sab(64));
    for (const v of [0, 1, -1, INT32_MAX, INT32_MIN, 0x7fff, -0x8000, 123456789]) {
      codec.writeInt32(4, v);
      expect(codec.readInt32(4)).toBe(v);
    }
    codec.writeInt32(4, INT32_MAX + 1);
    expect(codec.readInt32(4)).toBe(INT32_MIN);
    codec.writeInt32(4, 3.9);
    expect(codec.readInt32(4)).toBe(3);
  });

  test("float64 boundary values round-trip bit-exactly", () => {
    const codec = new $SABCodec(sab(64));
    const values = [
      0,
      -0,
      1,
      -1,
      0.1,
      Math.PI,
      Number.MAX_VALUE,
      -Number.MAX_VALUE,
      Number.MIN_VALUE,
      Number.EPSILON,
      Number.MAX_SAFE_INTEGER,
      Number.MIN_SAFE_INTEGER,
      Infinity,
      -Infinity,
      NaN,
      2 ** 53 + 2,
      1e-310,
    ];
    for (const v of values) {
      codec.writeFloat64(8, v);
      expect(Object.is(codec.readFloat64(8), v)).toBe(true);
    }
  });

  test("float64 works at offsets that are not multiples of 8", () => {
    const codec = new $SABCodec(sab(64));
    codec.writeFloat64(12, -2.5e300);
    expect(codec.readFloat64(12)).toBe(-2.5e300);
  });

  test("bool stores 0 or 1 in an int32 word", () => {
    const codec = new $SABCodec(sab(64));
    codec.writeBool(4, true);
    expect(codec.readBool(4)).toBe(true);
    expect(codec.readInt32(4)).toBe(1);
    codec.writeBool(4, false);
    expect(codec.readBool(4)).toBe(false);
    expect(codec.readInt32(4)).toBe(0);
  });

  test("works over a plain ArrayBuffer whose size is not a multiple of 8", () => {
    const codec = new $SABCodec(new ArrayBuffer(52));
    codec.writeInt32(48, 5);
    codec.writeFloat64(40, 1.5);
    expect(codec.readInt32(48)).toBe(5);
    expect(codec.readFloat64(40)).toBe(1.5);
  });
});

describe("$SABCodec strings", () => {
  const samples = [
    "",
    "a",
    "hello, world",
    "\u0000",
    "\u007f",
    "\u0080",
    "߿",
    "ࠀ",
    "￿",
    "\u{10000}",
    "\u{10ffff}",
    "\u{1f600}",
    "ascii + éè + 中文 + \u{1f680}\u{1f9ea}",
    "퟿",
    "tab\tnewline\nquote\"backslash\\",
  ];

  test("every UTF-8 width boundary round-trips and matches TextEncoder byte for byte", () => {
    const codec = new $SABCodec(sab(1024));
    const encoder = new TextEncoder();
    for (const s of samples) {
      const next = codec.writeString(8, 64, s);
      const expected = encoder.encode(s);
      expect(next - 64).toBe(expected.length);
      expect($utf8ByteLength(s)).toBe(expected.length);
      expect(Array.from(codec.bytes.subarray(64, next))).toEqual(Array.from(expected));
      expect(codec.readInt32(8)).toBe(64);
      expect(codec.readInt32(12)).toBe(expected.length);
      expect(codec.readString(8)).toBe(s);
    }
  });

  test("lone surrogates encode as U+FFFD, like TextEncoder", () => {
    const codec = new $SABCodec(sab(256));
    const encoder = new TextEncoder();
    for (const s of ["\ud800", "\udc00", "a\ud83dz", "\udc00\ud800", "x\udfff"]) {
      const next = codec.writeString(8, 64, s);
      const expected = encoder.encode(s);
      expect(Array.from(codec.bytes.subarray(64, next))).toEqual(Array.from(expected));
      expect($utf8ByteLength(s)).toBe(expected.length);
      expect(codec.readString(8)).toBe(new TextDecoder().decode(expected));
    }
  });

  test("consecutive strings pack back to back in the arena", () => {
    const codec = new $SABCodec(sab(256));
    let cursor = 100;
    cursor = codec.writeString(8, cursor, "abc");
    expect(cursor).toBe(103);
    cursor = codec.writeString(16, cursor, "é");
    expect(cursor).toBe(105);
    cursor = codec.writeString(24, cursor, "");
    expect(cursor).toBe(105);
    expect([codec.readString(8), codec.readString(16), codec.readString(24)]).toEqual(["abc", "é", ""]);
  });

  test("a long string crosses the decoder chunk boundary intact", () => {
    const codec = new $SABCodec(sab(64 + 200_000));
    const s = "xé中\u{1f600}".repeat(10_000);
    const next = codec.writeString(8, 64, s);
    expect(next - 64).toBe(10_000 * 10);
    expect(codec.readString(8)).toBe(s);
  });

  test("a string that does not fit throws instead of writing out of bounds", () => {
    const codec = new $SABCodec(sab(72));
    expect(() => codec.writeString(8, 64, "123456789")).toThrow(RangeError);
    expect(codec.writeString(8, 64, "12345678")).toBe(72);
    expect(codec.readString(8)).toBe("12345678");
  });

  test("malformed bytes decode to U+FFFD instead of throwing", () => {
    const bytes = new Uint8Array([0x61, 0xff, 0x62, 0xe4]);
    expect($utf8Read(bytes, 0, 4)).toBe("a�b�");
    const out = new Uint8Array(8);
    expect($utf8Write(out, 2, "hi")).toBe(4);
    expect(Array.from(out)).toEqual([0, 0, 0x68, 0x69, 0, 0, 0, 0]);
  });
});

describe("$SABCodec numeric arrays", () => {
  test("int32 arrays round-trip, 4-byte aligned, including boundary values and empty", () => {
    const codec = new $SABCodec(sab(512));
    const values = new Int32Array([0, 1, -1, INT32_MAX, INT32_MIN, 42]);
    const next = codec.writeInt32Array(8, 101, values);
    expect(codec.readInt32(8)).toBe(104);
    expect(codec.readInt32(12)).toBe(6);
    expect(next).toBe(104 + 24);
    expect(Array.from(codec.readInt32Array(8))).toEqual(Array.from(values));
    const after = codec.writeInt32Array(16, next, new Int32Array(0));
    expect(after).toBe(next);
    expect(codec.readInt32Array(16).length).toBe(0);
  });

  test("float64 arrays round-trip, 8-byte aligned, bit-exactly", () => {
    const codec = new $SABCodec(sab(512));
    const values = new Float64Array([0, -0, NaN, Infinity, -Infinity, Number.MIN_VALUE, Number.MAX_VALUE, 0.1]);
    const next = codec.writeFloat64Array(8, 99, values);
    expect(codec.readInt32(8)).toBe(104);
    expect(codec.readInt32(12)).toBe(8);
    expect(next).toBe(104 + 64);
    const back = codec.readFloat64Array(8);
    expect(back.length).toBe(values.length);
    for (let i = 0; i < values.length; i++) expect(Object.is(back[i], values[i])).toBe(true);
  });

  test("the low-level readers return views into the buffer, not copies", () => {
    const codec = new $SABCodec(sab(256));
    codec.writeInt32Array(8, 64, new Int32Array([1, 2, 3]));
    const viewed = codec.readInt32Array(8);
    codec.writeInt32(68, 99);
    expect(viewed[1]).toBe(99);
    expect(viewed.buffer).toBe(codec.buffer);
  });

  test("arrays that do not fit throw", () => {
    const codec = new $SABCodec(sab(80));
    expect(() => codec.writeInt32Array(8, 64, new Int32Array(5))).toThrow(RangeError);
    expect(() => codec.writeFloat64Array(8, 64, new Float64Array(3))).toThrow(RangeError);
    expect(codec.writeFloat64Array(8, 64, new Float64Array(2))).toBe(80);
  });
});

describe("$SABCodec layout-driven encode/decode", () => {
  const point = $computeWireLayout("Point", 10, [
    { name: "x", typeText: "number" },
    { name: "y", typeText: "number" },
  ]);
  const circle = $computeWireLayoutOf("Circle", 21, [
    { name: "center", type: { kind: "struct", layout: point } },
    { name: "radius", type: { kind: "float64" } },
  ]);
  const label = $computeWireLayoutOf("Label", 22, [
    { name: "text", type: { kind: "string" } },
    { name: "size", type: { kind: "int32" } },
  ]);
  const empty = $computeWireLayout("Empty", 23, []);
  const everything = $computeWireLayoutOf("Everything", 30, [
    { name: "i", type: { kind: "int32" } },
    { name: "f", type: { kind: "float64" } },
    { name: "b", type: { kind: "bool" } },
    { name: "s", type: { kind: "string" } },
    { name: "ia", type: { kind: "int32-array" } },
    { name: "fa", type: { kind: "float64-array" } },
    { name: "p", type: { kind: "struct", layout: point } },
    { name: "shape", type: { kind: "tagged-union", variants: [circle, label, empty] } },
    { name: "tail", type: { kind: "int32" } },
  ]);

  function roundTrip(codec: $SABCodec, layout: $WireLayout, base: number, value: $WireStruct): $WireStruct {
    codec.encode(layout, base, value);
    return codec.decode(layout, base);
  }

  test("every WireFieldType round-trips in one struct, with a nested struct and a nested-struct union variant", () => {
    const codec = new $SABCodec(sab(1024));
    codec.arena = 512;
    const value: $WireStruct = {
      i: INT32_MIN,
      f: -Number.MAX_VALUE,
      b: true,
      s: "naïve \u{1f600}",
      ia: new Int32Array([INT32_MAX, INT32_MIN, 0]),
      fa: new Float64Array([Infinity, -0, 1e-320]),
      p: { x: 1.5, y: -2.5 },
      shape: { $tag: 21, center: { x: 3, y: 4 }, radius: 5 },
      tail: INT32_MAX,
    };
    const back = roundTrip(codec, everything, 64, value);
    expect(back).toEqual({
      $tag: 30,
      i: INT32_MIN,
      f: -Number.MAX_VALUE,
      b: true,
      s: "naïve \u{1f600}",
      ia: new Int32Array([INT32_MAX, INT32_MIN, 0]),
      fa: new Float64Array([Infinity, -0, 1e-320]),
      p: { $tag: 10, x: 1.5, y: -2.5 },
      shape: { $tag: 21, center: { $tag: 10, x: 3, y: 4 }, radius: 5 },
      tail: INT32_MAX,
    });
    expect(codec.readInt32(64)).toBe(30);
    expect(codec.arena).toBeGreaterThan(512);
  });

  test("each union variant round-trips and the discriminant is the variant's leading tag", () => {
    const codec = new $SABCodec(sab(1024));
    const shapeField = everything.fields.find((f) => f.name === "shape")!;
    const base = { i: 0, f: 0, b: false, s: "", ia: new Int32Array(0), fa: new Float64Array(0), p: { x: 0, y: 0 }, tail: 7 };
    const variants: $WireStruct[] = [
      { $tag: 21, center: { x: -1, y: 1 }, radius: 0.5 },
      { $tag: 22, text: "label 中", size: 12 },
      { $tag: 23 },
    ];
    for (const shape of variants) {
      codec.arena = 512;
      const back = roundTrip(codec, everything, 64, { ...base, shape });
      expect(codec.readInt32(64 + shapeField.offset)).toBe(shape.$tag!);
      expect((back["shape"] as $WireStruct).$tag).toBe(shape.$tag!);
      expect(back["tail"]).toBe(7);
    }
    codec.arena = 512;
    const labelled = roundTrip(codec, everything, 64, { ...base, shape: variants[1]! });
    expect(labelled["shape"]).toEqual({ $tag: 22, text: "label 中", size: 12 });
    codec.arena = 512;
    const unit = roundTrip(codec, everything, 64, { ...base, shape: variants[2]! });
    expect(unit["shape"]).toEqual({ $tag: 23 });
  });

  test("structs nest three levels deep", () => {
    const leaf = $computeWireLayoutOf("Leaf", 1, [{ name: "name", type: { kind: "string" } }]);
    const mid = $computeWireLayoutOf("Mid", 2, [
      { name: "leaf", type: { kind: "struct", layout: leaf } },
      { name: "weight", type: { kind: "float64" } },
    ]);
    const top = $computeWireLayoutOf("Top", 3, [
      { name: "ok", type: { kind: "bool" } },
      { name: "mid", type: { kind: "struct", layout: mid } },
      { name: "choice", type: { kind: "tagged-union", variants: [mid, leaf] } },
    ]);
    const codec = new $SABCodec(sab(512));
    codec.arena = 256;
    const back = roundTrip(codec, top, 0, {
      ok: false,
      mid: { leaf: { name: "deep" }, weight: 0.25 },
      choice: { $tag: 2, leaf: { name: "inside union" }, weight: -1 },
    });
    expect(back).toEqual({
      $tag: 3,
      ok: false,
      mid: { $tag: 2, leaf: { $tag: 1, name: "deep" }, weight: 0.25 },
      choice: { $tag: 2, leaf: { $tag: 1, name: "inside union" }, weight: -1 },
    });
  });

  test("fixed-stride tasks do not overlap", () => {
    const codec = new $SABCodec(sab(64 + point.byteSize * 100));
    for (let i = 0; i < 100; i++) codec.encode(point, 64 + i * point.byteSize, { x: i, y: -i });
    for (let i = 0; i < 100; i++) {
      expect(codec.decode(point, 64 + i * point.byteSize)).toEqual({ $tag: 10, x: i, y: -i });
    }
  });

  test("decoded strings and arrays are copies that survive buffer reuse", () => {
    const layout = $computeWireLayoutOf("Msg", 4, [
      { name: "s", type: { kind: "string" } },
      { name: "ia", type: { kind: "int32-array" } },
    ]);
    const codec = new $SABCodec(sab(256));
    codec.arena = 64;
    const first = roundTrip(codec, layout, 0, { s: "first", ia: new Int32Array([1, 2]) });
    codec.arena = 64;
    roundTrip(codec, layout, 0, { s: "other", ia: new Int32Array([9, 9]) });
    expect(first).toEqual({ $tag: 4, s: "first", ia: new Int32Array([1, 2]) });
  });

  test("a wrong field type or unknown union tag is rejected with the field's name", () => {
    const codec = new $SABCodec(sab(1024));
    codec.arena = 512;
    expect(() => codec.encode(point, 0, { x: 1, y: "no" })).toThrow("Point.y: expected float64");
    expect(() => codec.encode(point, 0, { x: 1 })).toThrow("Point.y");
    expect(() => codec.encode(label, 0, { text: 5, size: 1 })).toThrow("Label.text: expected string");
    const holder = $computeWireLayoutOf("H", 1, [{ name: "u", type: { kind: "tagged-union", variants: [circle, label] } }]);
    expect(() => codec.encode(holder, 0, { u: { $tag: 999 } })).toThrow("H.u");
    codec.writeInt32(holder.fields[0]!.offset, 999);
    expect(() => codec.decode(holder, 0)).toThrow("H.u");
  });

  test("encode and decode never call JSON.stringify or JSON.parse", () => {
    const stringify = spyOn(JSON, "stringify");
    const parse = spyOn(JSON, "parse");
    try {
      const codec = new $SABCodec(sab(1024));
      codec.arena = 512;
      roundTrip(codec, everything, 64, {
        i: 1,
        f: 2,
        b: false,
        s: "s",
        ia: new Int32Array([1]),
        fa: new Float64Array([1]),
        p: { x: 1, y: 2 },
        shape: { $tag: 22, text: "t", size: 1 },
        tail: 0,
      });
      codec.writeInt32(0, 1);
      codec.writeFloat64(8, 1);
      codec.writeBool(16, true);
      codec.writeString(24, 600, "x");
      expect(stringify).toHaveBeenCalledTimes(0);
      expect(parse).toHaveBeenCalledTimes(0);
    } finally {
      stringify.mockRestore();
      parse.mockRestore();
    }
  });

  test("two codecs over one SharedArrayBuffer see each other's writes", () => {
    const buffer = sab(256);
    const writer = new $SABCodec(buffer);
    const reader = new $SABCodec(buffer);
    writer.arena = 128;
    writer.encode(label, 64, { text: "shared", size: 3 });
    expect(reader.decode(label, 64)).toEqual({ $tag: 22, text: "shared", size: 3 });
  });

  test("malformed UTF-8 decodes with the conforming replacement rules", () => {
    const overlong = new Uint8Array([0xc0, 0x80]);
    expect($utf8Read(overlong, 0, 2)).toBe("\ufffd\ufffd");
    expect($utf8Read(overlong, 0, 2)).not.toContain("\u0000");
    // An overlong "/" (E0 80 AF), an encoded surrogate (ED A0 80) and a truncated 4-byte lead.
    expect($utf8Read(new Uint8Array([0xe0, 0x80, 0xaf]), 0, 3)).toBe("\ufffd\ufffd\ufffd");
    expect($utf8Read(new Uint8Array([0xed, 0xa0, 0x80]), 0, 3)).toBe("\ufffd\ufffd\ufffd");
    expect($utf8Read(new Uint8Array([0x61, 0xf0, 0x9f]), 0, 3)).toBe("a\ufffd");
    // Code points above U+10FFFF are not decoded.
    expect($utf8Read(new Uint8Array([0xf4, 0x90, 0x80, 0x80]), 0, 4)).toBe("\ufffd\ufffd\ufffd\ufffd");
    // A leading byte order mark is data, not a signature.
    expect($utf8Read(new Uint8Array([0xef, 0xbb, 0xbf, 0x61]), 0, 4)).toBe("\ufeffa");
    const buffer = sab(64);
    const codec = new $SABCodec(buffer);
    codec.bytes.set([0xc0, 0x80], 32);
    codec.writeInt32(0, 32);
    codec.writeInt32(4, 2);
    expect(codec.readString(0)).toBe("\ufffd\ufffd");
  });

  test("$utf8Read rejects a range outside the byte array", () => {
    const bytes = new Uint8Array(8);
    expect(() => $utf8Read(bytes, -1, 2)).toThrow(RangeError);
    expect(() => $utf8Read(bytes, 0, -1)).toThrow(RangeError);
    expect(() => $utf8Read(bytes, 4, 5)).toThrow(RangeError);
    expect(() => $utf8Read(bytes, 0.5, 1)).toThrow(RangeError);
    expect($utf8Read(bytes, 8, 0)).toBe("");
  });
});

describe("$SABCodec arena bounds", () => {
  const HEADER = 64;

  function bounded(): $SABCodec {
    return new $SABCodec(sab(256), 128, 256);
  }

  function point(codec: $SABCodec, slot: number, ptr: number, len: number): void {
    codec.writeInt32(slot, ptr);
    codec.writeInt32(slot + 4, len);
  }

  test("the constructor and setArena reject bounds outside the buffer", () => {
    expect(() => new $SABCodec(sab(64), -8, 64)).toThrow(RangeError);
    expect(() => new $SABCodec(sab(64), 32, 16)).toThrow(RangeError);
    expect(() => new $SABCodec(sab(64), 0, 72)).toThrow(RangeError);
    expect(() => new $SABCodec(sab(64), 0.5, 64)).toThrow(RangeError);
    const codec = bounded();
    expect(codec.arena).toBe(128);
    expect(codec.arenaLimit).toBe(256);
    expect(() => codec.setArena(120, 160)).toThrow(RangeError);
    expect(() => codec.setArena(160, 264)).toThrow(RangeError);
    expect(() => codec.setArena(200, 160)).toThrow(RangeError);
    expect(() => codec.setArena(Number.NaN, 160)).toThrow(RangeError);
    codec.setArena(160, 192);
    expect(codec.arena).toBe(160);
    expect(codec.arenaLimit).toBe(192);
  });

  test("readString rejects a pointer or length outside the arena", () => {
    const codec = bounded();
    const slot = HEADER;
    const cases: Array<[number, number]> = [
      [0, 4], // the control header
      [HEADER, 8], // a fixed-stride slot
      [127, 2], // straddles the arena start
      [-8, 4], // negative pointer
      [128, -1], // negative length
      [250, 7], // runs past the arena end
      [256, 1], // starts at the arena end
      [INT32_MAX, INT32_MAX], // pointer + length overflows int32
    ];
    for (const [ptr, len] of cases) {
      point(codec, slot, ptr, len);
      expect(() => codec.readString(slot)).toThrow(RangeError);
    }
    point(codec, slot, 250, 6);
    expect(codec.readString(slot)).toBe("\0".repeat(6));
    point(codec, slot, 0, 0);
    expect(codec.readString(slot)).toBe("");
  });

  test("array reads reject out-of-arena and misaligned pointers", () => {
    const codec = bounded();
    const slot = HEADER;
    for (const [ptr, len] of [
      [0, 4],
      [128, -1],
      [130, 1],
      [252, 2],
      [-4, 1],
    ] as Array<[number, number]>) {
      point(codec, slot, ptr, len);
      expect(() => codec.readInt32Array(slot)).toThrow(RangeError);
    }
    for (const [ptr, len] of [
      [0, 2],
      [132, 1],
      [248, 2],
      [128, -3],
    ] as Array<[number, number]>) {
      point(codec, slot, ptr, len);
      expect(() => codec.readFloat64Array(slot)).toThrow(RangeError);
    }
    point(codec, slot, 248, 2);
    expect(Array.from(codec.readInt32Array(slot))).toEqual([0, 0]);
    point(codec, slot, 0, 0);
    expect(codec.readInt32Array(slot).length).toBe(0);
    expect(codec.readFloat64Array(slot).length).toBe(0);
  });

  test("writes outside the write window throw and leave the bytes alone", () => {
    const codec = bounded();
    codec.setArena(160, 176);
    const before = codec.bytes.slice();
    expect(() => codec.writeString(HEADER, 0, "header")).toThrow(RangeError);
    expect(() => codec.writeString(HEADER, 152, "below the window")).toThrow(RangeError);
    expect(() => codec.writeString(HEADER, 168, "123456789")).toThrow(RangeError);
    expect(() => codec.writeString(HEADER, 176, "x")).toThrow(RangeError);
    expect(() => codec.writeInt32Array(HEADER, 168, new Int32Array(3))).toThrow(RangeError);
    expect(() => codec.writeFloat64Array(HEADER, 160, new Float64Array(3))).toThrow(RangeError);
    expect(() => codec.writeString(HEADER, 174, "\u20ac")).toThrow(RangeError);
    expect(codec.bytes).toEqual(before);
    expect(codec.writeString(HEADER, 168, "12345678")).toBe(176);
    expect(codec.readString(HEADER)).toBe("12345678");
    expect(codec.writeString(HEADER, 173, "\u20ac")).toBe(176);
    expect(codec.readString(HEADER)).toBe("\u20ac");
  });

  test("two task windows over one buffer stay disjoint", () => {
    const buffer = sab(256);
    const a = new $SABCodec(buffer, 128, 256);
    const b = new $SABCodec(buffer, 128, 256);
    a.setArena(128, 160);
    b.setArena(160, 192);
    a.arena = a.writeString(64, a.arena, "a".repeat(32));
    b.arena = b.writeString(72, b.arena, "b".repeat(32));
    expect(() => a.writeString(80, a.arena, "!")).toThrow(RangeError);
    expect(() => b.writeString(80, 128, "!")).toThrow(RangeError);
    expect(() => b.writeString(80, b.arena, "!")).toThrow(RangeError);
    expect(a.readString(72)).toBe("b".repeat(32));
    expect(b.readString(64)).toBe("a".repeat(32));
  });

  test("encode confines variable-width fields to the window", () => {
    const layout = $computeWireLayoutOf("Msg", 5, [{ name: "text", type: { kind: "string" } }]);
    const codec = bounded();
    codec.setArena(128, 136);
    expect(() => codec.encode(layout, HEADER, { text: "123456789" })).toThrow(RangeError);
    codec.encode(layout, HEADER, { text: "12345678" });
    expect(codec.decode(layout, HEADER)).toEqual({ $tag: 5, text: "12345678" });
    codec.writeInt32(HEADER + 4, 0);
    codec.writeInt32(HEADER + 8, 16);
    expect(() => codec.decode(layout, HEADER)).toThrow(RangeError);
  });
});
