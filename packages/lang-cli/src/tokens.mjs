// Token counts: js-tiktoken 1.0.21, o200k_base, exact text (the tokenizer of docs/tools/token-counts.ts).
import { getEncoding } from "js-tiktoken"

let encoding
export function countTokens(text) {
  encoding ??= getEncoding("o200k_base")
  return encoding.encode(text).length
}
