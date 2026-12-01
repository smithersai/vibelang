// VIP-81: the struct layout `vibelang-runtime/ffi` computes (layout.ts) is
// the one the C compiler computes. A fixed-seed generator writes structs over
// every Vibe ABI v1 field type, including nested structs, and one C program
// prints sizeof, alignof and offsetof for each.
import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { FFI, type StructCodec, type StructFieldSpec, type StructFieldsSpec } from "../dist/ffi/index.js"

const C_TYPES = {
  bool: "bool",
  i8: "int8_t",
  u8: "uint8_t",
  i16: "int16_t",
  u16: "uint16_t",
  i32: "int32_t",
  u32: "uint32_t",
  i64: "int64_t",
  u64: "uint64_t",
  isize: "ptrdiff_t",
  usize: "size_t",
  f32: "float",
  f64: "double",
  cstring: "const char*",
  "ptr<u8>": "const uint8_t*",
  "mut ptr<u8>": "uint8_t*",
  "slice<u8>": "VibeSlice",
  "mut slice<u16>": "VibeSlice"
} as const
type Primitive = keyof typeof C_TYPES
const PRIMITIVES = Object.keys(C_TYPES) as ReadonlyArray<Primitive>

// A small deterministic generator (mulberry32), so a failure reproduces.
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

interface Generated {
  readonly name: string
  readonly codec: StructCodec<StructFieldsSpec>
  readonly fields: ReadonlyArray<readonly [string, string]>
}

const generate = (count: number): ReadonlyArray<Generated> => {
  const next = random(0x81c0de)
  const structs: Array<Generated> = []
  for (let s = 0; s < count; s++) {
    const spec: Record<string, StructFieldSpec> = {}
    const fields: Array<readonly [string, string]> = []
    const width = 1 + Math.floor(next() * 9)
    for (let f = 0; f < width; f++) {
      const name = `f${f}`
      // One field in five nests an earlier struct by value.
      if (structs.length > 0 && next() < 0.2) {
        const inner = structs[Math.floor(next() * structs.length)]!
        spec[name] = inner.codec as StructFieldSpec
        fields.push([name, inner.name])
      } else {
        const primitive = PRIMITIVES[Math.floor(next() * PRIMITIVES.length)]!
        spec[name] = primitive
        fields.push([name, C_TYPES[primitive]])
      }
    }
    structs.push({ name: `S${s}`, codec: FFI.struct(spec), fields })
  }
  return structs
}

test("layout.ts matches cc for sizeof, alignof and offsetof over 200 generated structs", () => {
  const structs = generate(200)
  const want = structs.map(({ name, codec, fields }) =>
    [name, codec.size, codec.align, ...fields.map(([field]) => codec.offsets[field])].join(",")
  ).join("\n") + "\n"

  const source = [
    "#include <stdio.h>", "#include <stdint.h>", "#include <stdbool.h>", "#include <stddef.h>", "#include <stdalign.h>",
    "typedef struct { const void* ptr; size_t len; } VibeSlice;",
    ...structs.map(({ name, fields }) => `typedef struct { ${fields.map(([field, type]) => `${type} ${field};`).join(" ")} } ${name};`),
    "int main(void) {",
    ...structs.map(({ name, fields }) =>
      `  printf("${name},%zu,%zu${fields.map(() => ",%zu").join("")}\\n", sizeof(${name}), alignof(${name})${
        fields.map(([field]) => `, offsetof(${name}, ${field})`).join("")
      });`
    ),
    "  return 0;",
    "}"
  ].join("\n")

  const dir = mkdtempSync(join(tmpdir(), "vibe-ffi-layout-"))
  try {
    writeFileSync(join(dir, "probe.c"), source)
    execFileSync("cc", ["-std=c11", join(dir, "probe.c"), "-o", join(dir, "probe")])
    expect(execFileSync(join(dir, "probe"), { encoding: "utf8" })).toBe(want)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  // The generator reached every field type and nested at least one struct.
  const used = new Set(structs.flatMap(({ fields }) => fields.map(([, type]) => type)))
  for (const type of Object.values(C_TYPES)) expect(used.has(type)).toBe(true)
  expect([...used].some((type) => /^S\d+$/.test(type))).toBe(true)
})
