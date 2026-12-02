// Code islands of the Lark grammar (design 5.6, D26), read as the kit's scanner and parser read them: one
// right-linear rule per state; lark.json island holds the tokens, the transitions and what each state means.
import LARK from "./lark.json" with { type: "json" }

const { words: WORDS, terminals: T, step: STEP, foreign: FOREIGN, items: ITEMS } = LARK.island
const BASE = Object.fromEntries(Object.keys(STEP).filter((s) => !/^(S.|AR|PE)$/.test(s)).map((s) => [s, { RX: "D", RN: "N", RQ: "D" }[s] ?? s[0]]))
const at = (c) => c?.charCodeAt(0)
const ranges = (cs) => [...cs].reduce((o, c, i, a) => o + (at(a[i - 1]) === at(c) - 1 && at(a[i + 1]) === at(c) + 1 ? (o.endsWith("-") ? "" : "-") : c), "").replace("$", "\\$")
const CH = "$0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz"
/** Identifiers that are none of `words`, as a regex with no lookaround (lark and llguidance both read it). */
function notIn(words, p = "") {
  const kids = [...new Set(words.filter((w) => w.length > p.length && w.startsWith(p)).map((w) => w[p.length]))].sort()
  const other = [...(p ? CH : CH.replace(/\d/g, ""))].filter((c) => !kids.includes(c)).join("")
  const alts = [...(other ? [`[${ranges(other)}][A-Za-z0-9_$]*`] : []), ...kids.map((c) => c + notIn(words, p + c))]
  return `(?:${alts.join("|")})${p && !words.includes(p) ? "?" : ""}`
}

/** `island(kind)` adds an island's rules and names it. kind.k: g (code), gb (code in a block: braces hold statements),
 * sb/sn (block statements, top or nested), e (a code part ended by kind.stops/end), c/python; kind.st: keyword rules. */
export function islands(rules, use) {
  const made = new Map(), terms = new Set()
  const term = (n, re) => (terms.has(n) || (terms.add(n), rules.push(`${n}: ${re[0] === "/" ? re : `/${re}/`}`)), n)
  const words = (stops, n = `_IW${stops.join("_").toUpperCase()}`) => [term(n, notIn([...WORDS, ...stops])), term(`_IK${n.slice(3)}`, `(?:${WORDS.filter((w) => !stops.includes(w)).join("|")})`)]
  return function island(kind) {
    const key = JSON.stringify(kind), { k, stops = [], end, eq, st = [] } = kind, stmt = k[0] === "s", id = `_i${made.size}`, rule = (s) => `${id}_${s.toLowerCase()}`
    if (made.has(key)) return made.get(key)
    if (!made.size) (Object.entries(T).forEach(([n, re]) => term(n, re)), use("STRING"))
    if (FOREIGN[k]) return (made.set(key, `_f${k}`), rules.push(...FOREIGN[k]), `_f${k}`)
    made.set(key, rule(kind.start ?? (stmt ? "SX" : "X")))
    const inner = (kk) => island({ k: kk, ...(kk !== "g" && { st }) }), g = k === "g" || k === "e" ? "g" : "gb", [W, K] = words(stops)
    const items = { ...Object.fromEntries(Object.entries(ITEMS).map(([it, x]) => [it, x.replace("%g", inner(g)).replace("%g", inner(g)).replace("%b", inner(g === "g" ? g : "sn"))])), W, K,
      ...(stmt && { WS: words(st.map((r) => r.keyword))[0], ...Object.fromEntries(st.flatMap((r) => [[`kw:${r.keyword}`, JSON.stringify(r.keyword)], [`st:${r.keyword}`, r.rule]])) }) }
    const step = (s, it) => {
      if (s[0] === "I") return /^B[TR]$/.test(it) ? (s === "IXS" ? "IX" : s) : s === "IXS" && /^[=>]$/.test(it) ? undefined : step(s[1], it)
      if ((it === "NL" || it === ";") && BASE[s] && (stmt || k === "e")) return k === "e" ? undefined : it === "NL" ? `S${BASE[s]}` : "SX"
      if (k === "sb" && s[0] === "S" && /^(WD|STR|TPL|-)$/.test(it)) return
      return it === "=" && eq && BASE[s] && s !== "XQ" ? "PE" : STEP[s][it.replace(/:.*/, ":")]
    }
    const final = (s) => s[0] !== "I" && s !== "PE" && !(end === "lit" && s === "XQ") && !(end === "word" && /^(XW|DW|RX|RN)$/.test(s))
    const todo = [kind.start ?? (stmt ? "SX" : "X")], seen = new Set(todo)
    while (todo.length) {
      const s = todo.pop(), alts = []
      for (const [it, text] of Object.entries(items)) {
        const t = step(s, it)
        if (t === undefined) continue
        if (!seen.has(t)) (seen.add(t), todo.push(t))
        alts.push(`${text} ${rule(t)}`, ...(final(t) ? [text] : []))
      }
      rules.push(`${rule(s)}: ${alts.join(" | ")}`)
    }
    return made.get(key)
  }
}
