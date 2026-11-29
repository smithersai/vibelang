// Runtime ABI v1 constants. Names and numeric values mirror
// typescript/tsc/internal/vibelangaot/spec/runtime-abi.d.ts and contracts.go
// exactly. `rt.ts` re-exports every name in this file.

export const $ABI_VERSION = 1 as const;

// SharedArrayBuffer control header: Int32Array[0..15], 64 bytes.
// Mirrors SABControlLayout in contracts.go.
export const $SAB_GEN = 0 as const;
export const $SAB_NEXT = 1 as const;
export const $SAB_TOTAL = 2 as const;
export const $SAB_CANCEL = 3 as const;
export const $SAB_DONE = 4 as const;
export const $SAB_KERNEL = 5 as const;
export const $SAB_READY = 6 as const;
export const $SAB_ERR_FLAG = 7 as const;
export const $SAB_ERR_TAG = 8 as const;
export const $SAB_PAYLOAD_BYTES = 9 as const;
export const $SAB_HEADER_BYTES = 64 as const;
export const $SAB_HEADER_WORDS = 16 as const;

// Long-form aliases named after the Go constants (SABWord*).
export const $SAB_WORD_GENERATION = $SAB_GEN;
export const $SAB_WORD_NEXT_TASK = $SAB_NEXT;
export const $SAB_WORD_TOTAL_TASKS = $SAB_TOTAL;
export const $SAB_WORD_CANCEL_FLAG = $SAB_CANCEL;
export const $SAB_WORD_COMPLETED_TASKS = $SAB_DONE;
export const $SAB_WORD_KERNEL_ID = $SAB_KERNEL;
export const $SAB_WORD_READY_WORKERS = $SAB_READY;
export const $SAB_WORD_ERROR_FLAG = $SAB_ERR_FLAG;
export const $SAB_WORD_ERROR_TAG = $SAB_ERR_TAG;
export const $SAB_WORD_PAYLOAD_BYTES = $SAB_PAYLOAD_BYTES;

/** Maximum synchronous direct-style recursion depth before heap trampolining. */
export const $MAX_SYNC_DEPTH = 256 as const;

/** `errTag` when the context has not failed. */
export const $ERR_NONE = 0 as const;
/** `errTag` when the dispatch reason is a defect. Typed catch never matches it. */
export const $ERR_TAG_DIE = -1 as const;
/** `errTag` when the dispatch reason is an interruption. Typed catch never matches it. */
export const $ERR_TAG_INTERRUPT = -2 as const;
/** `errTag` for a typed failure whose error object carries no numeric `$tag`. */
export const $ERR_TAG_UNTAGGED = 0x7fffffff as const;
/** `interruptorId` recorded when another thread set the shared cancel flag. */
export const $INTERRUPTOR_EXTERNAL = -1 as const;
