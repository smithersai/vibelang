import { expect, test } from "bun:test"
import fc from "fast-check"
import { computeStructLayout, createStructCodec } from "../dist/ffi/layout.js"

// VIP-81: a struct codec built for a 4-byte-pointer target must use that
// target's C ABI. i386 System V aligns i64, u64 and f64 to 4 bytes; 32-bit
// Windows and 32-bit ARM align them to 8. The tables below are written out
// from the ABI documents, not derived from the layout code.

type Entry = readonly [size: number, align: number]
const NARROW: Record<string, Entry> = {
  bool: [1, 1], i8: [1, 1], u8: [1, 1], i16: [2, 2], u16: [2, 2], i32: [4, 4], u32: [4, 4], f32: [4, 4]
}
const ABIS = {
  lp64: { pointerSize: 8, wideScalarAlign: 8, table: { ...NARROW, i64: [8, 8], u64: [8, 8], f64: [8, 8], isize: [8, 8], usize: [8, 8], "ptr<u8>": [8, 8], "slice<u8>": [16, 8] } },
  i386: { pointerSize: 4, wideScalarAlign: 4, table: { ...NARROW, i64: [8, 4], u64: [8, 4], f64: [8, 4], isize: [4, 4], usize: [4, 4], "ptr<u8>": [4, 4], "slice<u8>": [8, 4] } },
  ilp32wide: { pointerSize: 4, wideScalarAlign: 8, table: { ...NARROW, i64: [8, 8], u64: [8, 8], f64: [8, 8], isize: [4, 4], usize: [4, 4], "ptr<u8>": [4, 4], "slice<u8>": [8, 4] } }
} as const satisfies Record<string, { pointerSize: 4 | 8; wideScalarAlign: 4 | 8; table: Record<string, Entry> }>

const TYPES = Object.keys(ABIS.lp64.table)

const oracle = (table: Record<string, Entry>, types: ReadonlyArray<string>) => {
  let size = 0
  let align = 1
  const offsets: Array<number> = []
  for (const type of types) {
    const [fieldSize, fieldAlign] = table[type]!
    while (size % fieldAlign !== 0) size++
    offsets.push(size)
    size += fieldSize
    if (fieldAlign > align) align = fieldAlign
  }
  while (size % align !== 0) size++
  return { offsets, size: types.length === 0 ? 0 : size, align }
}

const specOf = (types: ReadonlyArray<string>) =>
  Object.fromEntries(types.map((type, i) => [`f${i}`, type])) as Parameters<typeof computeStructLayout>[0]

test("u8 then u64 sits at offset 4, size 12 on i386 System V", () => {
  const layout = computeStructLayout({ tag: "u8", value: "u64" }, 4, 4)
  expect([layout.offsets.value, layout.size, layout.align]).toEqual([4, 12, 4])
  const windows = computeStructLayout({ tag: "u8", value: "u64" }, 4, 8)
  expect([windows.offsets.value, windows.size, windows.align]).toEqual([8, 16, 8])
})

test("a 4-byte-pointer codec without a stated 8-byte scalar alignment is rejected", () => {
  expect(() => createStructCodec({ tag: "u8", value: "u64" }, { pointerSize: 4 })).toThrow(/wideScalarAlign/)
  expect(() => computeStructLayout({ tag: "u8" }, 4)).toThrow(/wideScalarAlign/)
  expect(() => computeStructLayout({ tag: "u8" }, 8, 4)).toThrow(RangeError)
})

test("property: every generated struct matches the target's C ABI table", () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...(Object.keys(ABIS) as Array<keyof typeof ABIS>)),
      fc.array(fc.constantFrom(...TYPES), { maxLength: 12 }),
      (abiName, types) => {
        const abi = ABIS[abiName]
        const want = oracle(abi.table, types)
        const got = computeStructLayout(specOf(types), abi.pointerSize, abi.wideScalarAlign)
        expect(got.fields.map((f) => f.offset)).toEqual(want.offsets)
        expect([got.size, got.align]).toEqual([want.size, want.align])
        const codec = createStructCodec(specOf(types), { pointerSize: abi.pointerSize, wideScalarAlign: abi.wideScalarAlign })
        expect([codec.size, codec.align]).toEqual([want.size, want.align])
      }
    ),
    { seed: 20261201, numRuns: 500 }
  )
})
