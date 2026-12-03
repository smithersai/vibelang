// Tokens of the `.lang` text format. No newline tokens: each token records whether a line break came before it
// (`nl`), which ends a statement. Words may hold inner hyphens (`publish-due`, `tweet-fixture`).
const WORD = /[A-Za-z_$][\w$]*(?:-[A-Za-z_$][\w$]*)*/y
const NUM = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const OPS = ["->", "==", "!=", ">=", "<=", "|>"]
const PUNCT = "{}[]():;,.=<>!?|*@%&+/-~^#"
const ESC = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", "\\": "\\", '"': '"', "/": "/", "'": "'" }

/** { tokens, diagnostics }. A token is { t: "id"|"str"|"num"|"op"|"eof", v, s, e, nl }. */
export function lex(text) {
  const tokens = [], diagnostics = []
  let i = 0, nl = true
  const report = (code, s, e, text) => diagnostics.push({ code, start: s, end: e, text })
  while (i < text.length) {
    const c = text[i]
    if (c === "\n") { nl = true, i++; continue }
    if (/\s/.test(c)) { i++; continue }
    if (text.startsWith("//", i)) { while (i < text.length && text[i] !== "\n") i++; continue }
    if (text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2)
      if (end < 0) { report("LK0602", i, text.length, "Unterminated block comment."); break }
      if (text.slice(i, end).includes("\n")) nl = true
      i = end + 2
      continue
    }
    const s = i
    const push = (t, v, e) => (tokens.push({ t, v, s, e, nl }), (nl = false), (i = e))
    if (c === '"' || c === "'") {
      let v = "", j = i + 1, ok = false
      while (j < text.length && text[j] !== "\n") {
        const ch = text[j]
        if (ch === c) { ok = true; break }
        if (ch === "\\" && c === '"') {
          const n = text[j + 1]
          if (n === "u" && /^[0-9a-fA-F]{4}$/.test(text.slice(j + 2, j + 6))) v += String.fromCharCode(parseInt(text.slice(j + 2, j + 6), 16)), (j += 6)
          else if (n in ESC) v += ESC[n], (j += 2)
          else { report("LK0601", j, j + 2, `Unknown escape \`\\${n ?? ""}\` in a string.`), (j += 2) }
          continue
        }
        v += ch, j++
      }
      if (!ok) report("LK0602", s, j, "Unterminated string: a string closes on the line it opens.")
      push("str", v, ok ? j + 1 : j)
      continue
    }
    for (const [re, t] of [[NUM, "num"], [WORD, "id"]]) {
      re.lastIndex = i
      const m = re.exec(text)
      if (m && (t === "id" || c !== "-" || !tokens.length || tokens.at(-1).t === "op")) { push(t, t === "num" ? Number(m[0]) : m[0], i + m[0].length); break }
    }
    if (i !== s) continue
    const op = OPS.find((o) => text.startsWith(o, i)) ?? (PUNCT.includes(c) ? c : undefined)
    if (op) { push("op", op, i + op.length); continue }
    report("LK0601", i, i + 1, `Unexpected character \`${c}\`.`)
    i++
  }
  tokens.push({ t: "eof", v: "", s: text.length, e: text.length, nl: true })
  return { tokens, diagnostics }
}

/** 1-based line and UTF-16 column of an offset. */
export function positionOf(text, offset) {
  let line = 1, start = 0
  for (let i = 0; i < offset && i < text.length; i++) if (text[i] === "\n") line++, (start = i + 1)
  return { line, column: offset - start + 1 }
}
