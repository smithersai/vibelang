// The one masking scanner (design 6.1, D26). Total: never throws, never returns past text.length; not found is -1.
const PRE = new Set("(,=:[!&|?{};+-*%<>~^")
const WORDS = new Set(["return", "typeof", "case", "in", "of", "do", "else", "void", "throw", "yield", "await", "try", "instanceof", "new", "delete"])
const OPEN = "([{", CLOSE = ")]}"
const delta = (c) => OPEN.includes(c) - CLOSE.includes(c)
const eol = (t, i) => (t.indexOf("\n", i) + 1 || t.length + 1) - 1

// The block comment [start, end) that offset s of t is inside, or undefined: one forward scan per text, extended on
// demand. A nested ask past the scan, or inside a template it skipped (a `/` in a hole), is answered from the nearest
// `/*` before s and the first `*/` after it. The cache drops the least recently asked texts, never one mid-scan, so a
// line read on its own never restarts a scan.
const scans = new Map()
const span = (xs, s, lo = 0) => {
  for (let hi = xs.length, m; lo < hi; ) xs[(m = (lo + hi) >> 1)][0] < s ? (lo = m + 1) : (hi = m)
  return lo > 0 && xs[lo - 1][1] > s ? xs[lo - 1] : undefined
}
function blockAt(t, s) {
  const c = scans.get(t) ?? { at: 0, spans: [], tpl: [], busy: false }
  scans.delete(t), scans.set(t, c)
  for (const [k, v] of scans) scans.size > 8 && !v.busy && scans.delete(k)
  if (!c.busy && c.at <= s) {
    for (c.busy = true; c.at <= s; ) {
      const k = c.at, e = skipNonCode(t, k), xs = t[k] === "`" ? c.tpl : t.startsWith("/*", k) && c.spans
      if (e > k && xs) xs.push([k, e])
      c.at = Math.max(e, k + 1)
    }
    c.busy = false
  }
  if (s < c.at && !span(c.tpl, s)) return span(c.spans, s)
  const o = t.lastIndexOf("/*", s - 2), e = t.indexOf("*" + "/", o + 2) + 2 || t.length
  return o >= 0 && e > s ? [o, e] : undefined
}

// The last code character before i, across blanks, line breaks and comments (a line's `//` comment is found by
// scanning that line alone, from the end of a block comment it starts inside); -1 at the start. So `a\n / 2`
// divides, `return /* c */ /x/` is a regex, and a `*/` that ends a regex or sits in a line comment is no close.
function before(t, i) {
  for (let j = i - 1, b; j >= 0; j--) {
    const c = t[j]
    if (c === "/" && t[j - 1] === "*" && (b = blockAt(t, j))) j = b[0]
    else if (c === "\n") {
      const s = j > 0 ? t.lastIndexOf("\n", j - 1) + 1 : 0, line = t.slice(s, j)
      const from = line.includes("*" + "/") && (b = blockAt(t, s)) ? Math.min(b[1] - s, line.length) : 0
      j = s + from + splitTrailingComment(line.slice(from))[0].length
    } else if (!" \t\r\ufeff".includes(c)) return j
  }
  return -1
}

function regexAllowed(t, i) {
  let j = before(t, i), k = j
  const c = t[j]
  if (j < 0) return true
  // `a++ / 2` divides; after `)` only the condition of `if`, `while`, `for` or `with` starts a regex.
  if ("+-".includes(c) && t[j - 1] === c) return false
  if (c === ")") {
    for (let d = 0; k >= 0 && (d += (t[k] === ")") - (t[k] === "(")); ) k--
    return k > 0 && /(^|[^\w$.])(if|while|for|with)\s*$/.test(t.slice(Math.max(0, k - 12), k))
  }
  if (PRE.has(c)) return true
  while (k > 0 && /[\w$]/.test(t[k - 1])) k--
  return WORDS.has(t.slice(k, j + 1)) && t[k - 1] !== "."
}
function quoted(t, i, q) {
  for (let j = i + 1; j < t.length; j++) {
    if (t[j] === "\\") j++
    else if (t[j] === q) return j + 1
    else if (t[j] === "\n") return j
  }
  return t.length
}
function regex(t, i) {
  for (let j = i + 1, cls = false; j < t.length; j++) {
    const c = t[j]
    if (c === "\\") j++
    else if (c === "\n") return j
    else if (c === "[" || c === "]") cls = c === "["
    else if (c === "/" && !cls) {
      while (/[a-z]/.test(t[++j] ?? "")) {}
      return j
    }
  }
  return t.length
}
// Template holes recurse; past NEST nested templates the rest of the text is template, so the scan stays total.
let nest = 0
const NEST = 1000
function template(t, i, hole) {
  let end = t.length
  if (nest++ < NEST) for (let j = i + 1; j < t.length; j++) {
    if (t[j] === "\\") j++
    else if (t[j] === "`") {
      end = j + 1
      break
    } else if (t[j] === "$" && t[j + 1] === "{") {
      const close = matchClose(t, j + 1)
      hole?.(j + 2, close)
      if (close < 0) break
      j = close
    }
  }
  nest--
  return end
}

export function skipNonCode(t, i, dialect = "vibe") {
  const c = t[i], n = t[i + 1]
  if (c === undefined) return -1
  if (dialect === "python") {
    if (c === "#") return eol(t, i)
    if (c !== "\"" && c !== "'") return -1
    return t.startsWith(c + c + c, i) ? (t.indexOf(c + c + c, i + 3) + 1 || t.length - 2) + 2 : quoted(t, i, c)
  }
  if (c === "/" && n === "/") return eol(t, i)
  if (c === "/" && n === "*") return (t.indexOf("*" + "/", i + 2) + 1 || t.length - 1) + 1
  if (c === "\"" || c === "'") return quoted(t, i, c)
  if (dialect !== "vibe") return -1
  if (c === "`") return template(t, i)
  return c === "/" && regexAllowed(t, i) ? regex(t, i) : -1
}

function eachCode(t, from, dialect, visit) {
  for (let i = from; i < t.length; i++) {
    const skip = skipNonCode(t, i, dialect)
    if (skip >= 0) i = skip - 1
    else if (visit(i)) return i
  }
  return -1
}

export function matchClose(t, open, dialect = "vibe") {
  const stack = []
  let bad = false
  const at = eachCode(t, open, dialect, (i) => {
    if (OPEN.includes(t[i])) stack.push(CLOSE[OPEN.indexOf(t[i])])
    else if (CLOSE.includes(t[i])) return (bad = stack.pop() !== t[i]) || !stack.length
  })
  return bad ? -1 : at
}

export function openDepth(t, dialect = "vibe") {
  let d = 0
  eachCode(t, 0, dialect, (i) => void (d += delta(t[i])))
  return d
}

export function runs(t, dialect = "vibe") {
  const out = []
  const push = (start, end, kind) => {
    const last = out[out.length - 1]
    if (end <= start) return
    if (last?.kind === kind && last.end === start) last.end = end
    else out.push({ start, end, kind })
  }
  const walk = (start, end) => {
    let from = start
    for (let i = start; i < end; i++) {
      const skip = skipNonCode(t, i, dialect)
      if (skip < 0) continue
      push(from, i, "code")
      const c = t[i]
      if (c === "`" && dialect === "vibe") {
        let at = i
        template(t, i, (a, b) => (push(at, a, "template"), walk(a, (at = b < 0 ? t.length : b))))
        push(at, skip, "template")
      } else push(i, Math.min(skip, end), c === "#" || (c === "/" && "/*".includes(t[i + 1])) ? "comment" : c === "/" ? "regex" : "string")
      i = (from = Math.min(skip, end)) - 1
    }
    push(from, end, "code")
  }
  walk(0, t.length)
  return out
}

/** Start of a block comment at or after `from` that never closes (it hides the rest of `t`); -1 when there is none. */
export function unclosedComment(t, from = 0, dialect = "vibe") {
  const r = runs(t.slice(from), dialect).at(-1), s = from + (r?.start ?? 0)
  return r?.kind === "comment" && t[s] === "/" && t[s + 1] === "*" && t.indexOf("*" + "/", s + 2) < 0 ? s : -1
}

export function findTopLevel(t, from, find) {
  let d = 0
  const at = eachCode(t, Math.max(0, from), "vibe", (i) => (d === 0 && find(t, i)) || (d += delta(t[i])) < 0)
  return d < 0 ? -1 : at
}

export function splitTopLevel(t, sep, dialect = "vibe") {
  const parts = []
  let d = 0, from = 0
  eachCode(t, 0, dialect, (i) => {
    if (i < from) return
    if (d === 0 && sep && t.startsWith(sep, i)) (parts.push(t.slice(from, i)), (from = i + sep.length))
    else d += delta(t[i])
  })
  return [...parts, t.slice(from)]
}

export function splitTrailingComment(line) {
  for (let i = 0; i < line.length; i++) {
    const skip = skipNonCode(line, i)
    if (skip < 0) continue
    if (line.startsWith("//", i)) return [line.slice(0, i), line.slice(i)]
    i = skip - 1
  }
  return [line, ""]
}

// The one reader of a `code:params` island (reconcile-1), shared by the lowering and the declared graph. Code only;
// `<` opens type arguments in a type, and in a default only when a type list and `>(` follow (`make<A>(1)`).
export function parameters(source) {
  const t = source.trim(), s = t[0] === "(" && t.at(-1) === ")" ? t.slice(1, -1) : t, out = []
  let code = "", from = 0, depth = 0, angle = 0, eq = -1, colon = -1
  for (let i = 0, e; i < s.length; i = e < 0 ? i + 1 : e) code += (e = skipNonCode(s, i)) < 0 ? s[i] : s.slice(i, e).replace(/[^\n]/g, " ")
  for (let i = 0; i <= code.length; i++) {
    const c = code[i] ?? ","
    if (c === "," && !depth && !angle) {
      const at = from + code.slice(from, i).search(/\S/), m = /^(\.\.\.\s*)?([A-Za-z_$][\w$]*)\s*(\?)?/.exec(code.slice(at, i))
      const name = "{[".includes(code[at]) ? code.slice(at, matchClose(code, at) + 1).replace(/\s+/g, " ") : m?.[2]
      if (at >= from && name) out.push({ name, type: colon < 0 ? "unknown" : s.slice(colon + 1, eq < 0 ? i : eq).trim(), optional: !!m?.[3] || eq >= 0 })
      from = i + 1, angle = 0, eq = colon = -1
    } else if ("([{".includes(c)) depth++
    else if (")]}".includes(c)) depth--
    else if (depth) continue
    else if (c === ":" && colon < 0 && eq < 0) colon = i
    else if (c === "=" && !"=!<>".includes(code[i - 1]) && !"=>".includes(code[i + 1] || " ")) eq < 0 && (eq = i)
    else if (c === "<" && (eq < 0 || /^<[\w$\s,.<>[\]|&]*?>\s*\(/.test(code.slice(i)))) angle++
    else if (c === ">" && angle && code[i - 1] !== "=") angle--
  }
  return out
}

export const countNewlines = (t) => t.split("\n").length - 1
export const lineAt = (t, i) => countNewlines(t.slice(0, Math.max(0, i))) + 1
export const quote = (t) => JSON.stringify(String(t))
