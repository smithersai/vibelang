# Calling native code

> **Open proposal ([VIP-81](https://vibelang.sh/vips/0081-native-ffi)).** Will has not accepted it. The syntax, the runtime API and the codes on this page may change. Today the runtime calls native code under Bun, and under Node started with `--experimental-ffi`.

A `foreign` block declares the functions of a C-ABI shared library, and a `@repr("C") schema` declares a struct with C layout. The compiler checks every signature, and the runtime loads the library and calls it with no N-API, no `node-gyp` and no npm dependency. Use it to call C, Zig, Rust or Go code that exports C functions.

## Declare a struct and a library

```vibe
// image.vibe
import { Capability } from "vibelang-runtime/ffi"

error ImageDecodeError {
  code: number
}

@repr("C")
export schema ImageHeader {
  readonly width: u32
  readonly height: u32
  readonly channels: u8
}

export foreign "c" from "libimage" {
  pure fn image_pixel_count(hdr: ptr<ImageHeader>): u64

  effect fn image_decode(
    input: slice<u8>,
    out_hdr: mut ptr<ImageHeader>,
    out_pixels: mut slice<u8>
  ): void ! ImageDecodeError
}

export effect function decode(input: Uint8Array) {
  const header = ImageHeader.alloc()
  const pixels = new Uint8Array(1024)
  try image_decode(input, header, pixels)
  return { header: ImageHeader.read(header), count: image_pixel_count(header) }
}

export effect function main(input: Uint8Array) {
  provide Capability.allowAll {
    return try decode(input)
  }
}
```

`ImageHeader` is both a type and a value. The value knows the layout the C compiler gives the struct: `ImageHeader.size` is `12`, `ImageHeader.align` is `4` and `ImageHeader.offsets.channels` is `8`. `ImageHeader.alloc(fields)` makes a zeroed buffer of that size, `ImageHeader.read(buffer)` reads the fields back, and `ImageHeader.write(buffer, fields)` sets them.

The library name gets the host's suffix, so `"libimage"` is `libimage.so` on Linux, `libimage.dylib` on macOS and `libimage.dll` on Windows. The runtime looks in the directories of the `VIBE_FFI_LIBRARY_PATH` environment variable first, then leaves the name to the system loader. The library loads on the first call and stays loaded.

## The types of a signature

| Vibe ABI type | C | In VibeLang |
| --- | --- | --- |
| `bool` | `bool` | `boolean` |
| `i8` `u8` `i16` `u16` `i32` `u32` `f32` `f64` | the fixed-width type | `number` |
| `i64` `u64` `isize` `usize` | the 64-bit type | `bigint` |
| `cstring` | `const char*` | `string` |
| `ptr<T>`, `mut ptr<T>` | `const T*`, `T*` | a `Uint8Array` over the memory, or an address |
| `slice<T>`, `mut slice<T>` | a pointer and a `size_t` length, two arguments | a `Uint8Array` |
| `void` | `void` | a result only |

A slice passes its pointer and its length together, so the native side never has to guess a size. A `mut` parameter needs a buffer you may write: passing a `Readonly<Uint8Array>` is `EK8105`. A `@repr("C") schema` crosses a signature behind `ptr<T>`, never by value.

## pure fn and effect fn

A `pure fn` is an ordinary synchronous call that returns its result. An `effect fn` returns an Effect: run it with `try`. It requires `Capability.Ffi` and can fail with `FfiCallError`, both from `vibelang-runtime/ffi`.

An `effect fn` may declare one error class after `!`. The native function then takes one more trailing argument, a pointer to `{ int32_t code; const uint8_t* msg_ptr; size_t msg_len; }`. When it sets a non-zero `code`, the call fails with that class, built from `{ code, message }`.

`Capability.allowAll`, `Capability.denyAll` and `Capability.allowPaths(globs)` are layers. Without a grant the library never loads and the call fails with code `5801`. A `pure fn` has no requirement to carry the capability, so every call checks the capability of the Effect it runs in. A library another fiber already loaded gives a caller without a grant no access.

## What the compiler checks

| Code | Mistake |
| --- | --- |
| `EK8101` | A type the ABI cannot pass, such as `Map<string, number>`, in a signature or a `@repr("C") schema`. |
| `EK8102` | A `@repr("C") schema` field that is recursive or has no fixed size. Use `ptr<T>` or `slice<T>`. |
| `EK8103` | A call of a function imported with `with { type: "ffi" }` that does not match the native source. |
| `EK8104` | A `pure fn` that declares an error with `!`. Only an `effect fn` has an error channel. |
| `EK8105` | An immutable buffer passed to a `mut slice<T>` or `mut ptr<T>` parameter. |

## Limits today

- Bun has a backend, and so does a Node that has the experimental `node:ffi` builtin and is started with `--experimental-ffi`. Under any other Node, Deno and `vibe run` a call fails with `FfiLoadError`, reason `"unsupported-runtime"`.
- An `effect fn` runs on the calling thread. The worker pool and the cancellation token of the proposal are not built.
- `import { f } from "./lib.c" with { type: "ffi" }` is checked against the C, Zig, Rust or Go source, but nothing builds or loads that source yet, so the import fails when the program runs. Declare a `foreign` block over a library you build yourself.
- Layout assumes a 64-bit target.
