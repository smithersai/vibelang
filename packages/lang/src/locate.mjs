// Positions in a definition's source (design 8.1): where a key path of the definition value is written.
import { positionAt } from "vibelang-lang-syntax"
import { skipNonCode } from "vibelang-lang-syntax/scan"

/** `text` with what the scanner calls non-code blanked (newlines kept), and its string literals. */
export function codeOf(text) {
  let code = ""
  const strings = []
  for (let i = 0; i < text.length;) {
    const end = skipNonCode(text, i)
    if (end < 0) {
      code += text[i++]
      continue
    }
    if (text[i] === "\"" || text[i] === "'") strings.push({ start: i, end, value: text.slice(i + 1, end - 1) })
    code += text.slice(i, end).replace(/[^\n]/g, " ")
    i = end
  }
  return { code, strings }
}

const OPEN = "{[(", CLOSE = "}])"
const depth = (code, from, to) => {
  let d = 0
  for (let j = from; j < to; j++) d += OPEN.includes(code[j]) ? 1 : CLOSE.includes(code[j]) ? -1 : 0
  return d
}
// The end of the value written at `i`: past its closing bracket, or `i` for a scalar.
const valueEnd = (code, i) => {
  if (!OPEN.includes(code[i])) return i
  for (let d = 0, j = i; j < code.length; j++) if (OPEN.includes(code[j])) d++
  else if (CLOSE.includes(code[j]) && !--d) return j + 1
  return code.length
}

/**
 * Where the value at the key path `keys` (names, and numbers for array elements) is written in the source of an object
 * literal or JSON: each step is looked for inside the value of the one before, at the least depth. When a step is not
 * written, the deepest key found; then, with `value`, the first string literal equal to it inside. Else 1:1.
 */
export function locateKeys(text, keys, value) {
  const { code: blank, strings } = codeOf(text), chars = [...blank]
  for (const s of strings) chars[s.start] = "\""
  const code = chars.join("")
  const named = [...[...code.matchAll(/(?<![\w$.])([\w$]+)\s*:/g)].map((m) => ({ start: m.index, end: m.index + m[1].length, value: m[1] })), ...strings.filter((s) => /^\s*:/.test(code.slice(s.end, s.end + 99)))]
  let at = 0, end = code.length, found = 0
  for (const [i, k] of keys.entries()) {
    let hit, start
    if (typeof k === "number") {
      if (code[at] !== "[") break
      for (let j = at + 1, d = 0, n = -1, next = true; j < end - 1 && hit === undefined; j++) {
        if (!d && code[j] === ",") next = true
        else if (!d && next && /\S/.test(code[j]) && ((next = false), ++n === k)) hit = start = j
        d += OPEN.includes(code[j]) ? 1 : CLOSE.includes(code[j]) ? -1 : 0
      }
    } else {
      const key = named.filter((s) => s.start >= at && s.start < end && s.value === k).map((s) => [depth(code, at, s.start), s]).sort((a, b) => a[0] - b[0])[0]?.[1]
      if (key) start = key.start, hit = key.end + code.slice(key.end).search(/[^\s:]/)
    }
    if (hit === undefined) break
    found = i === keys.length - 1 ? hit : start
    at = hit, end = valueEnd(code, hit)
  }
  const inside = value === undefined ? undefined : strings.find((s) => s.start >= at && s.start < Math.max(end, at + 1) && s.value === value)
  return positionAt(text, inside?.start ?? found)
}
