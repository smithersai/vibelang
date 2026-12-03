// The `.lang` parser: text -> LangDocument { languages: LanguageDefinition[], files: FileBinding[] } (lang-dsl-spec 2-4).
// Never throws. Diagnostics are LK06xx with spans; every IR path is located (`locate`) for later diagnostics.
import { lex, positionOf } from "./lex.mjs"

class Stop extends Error {}
const CODE = { expr: "code:expression", expression: "code:expression", block: "code:block", params: "code:params", foreign: "code:foreign" }
const SEVERITY = ["error", "warning", "suggestion", "off"]
const FIELD = ["key", "type", "list", "repeat", "required", "default", "pattern", "error", "doc", "as", "collect", "inBody", "loader", "dialect", "role"]
const CMP = { "==": "equals", "!=": "notEquals", ">": "gt", ">=": "gte", "<": "lt", "<=": "lte" }
/**
 * Each definition parseLang makes carries, under this non-enumerable key (so not part of the IR), a function from an
 * IR path to where it is written: { file?, line, column, start, end }. vibelang-lang's validateDefinition and
 * vibelang-lang-compose place their diagnostics with it.
 */
export const LOCATE = Symbol.for("vibelang.lang.locate")

export function parseLang(text, options = {}) {
  const { tokens, diagnostics: lexed } = lex(text)
  const diagnostics = [], spans = new Map()
  let p = 0
  const tok = (k = 0) => tokens[Math.min(p + k, tokens.length - 1)]
  const report = (code, s, e, msg) => {
    const a = positionOf(text, s), b = positionOf(text, e)
    diagnostics.push({ ...(options.file !== undefined && { file: options.file }), line: a.line, column: a.column, endLine: b.line, endColumn: b.column, start: s, end: e, category: "error", code, text: msg, origin: "kit" })
  }
  lexed.forEach((d) => report(d.code, d.start, d.end, d.text))
  const show = (t) => t.t === "eof" ? "the end of the file" : t.t === "str" ? JSON.stringify(t.v) : `\`${t.v}\``
  const fail = (what, t = tok()) => { report("LK0603", t.s, t.e, `Expected ${what}, found ${show(t)}.`); throw new Stop() }
  const is = (v, k = 0) => (tok(k).t === "op" || tok(k).t === "id") && tok(k).v === v
  const eat = (v) => is(v) && (p++, true)
  const want = (v) => eat(v) || fail(`\`${v}\``)
  const next = () => tokens[p++]
  const ended = () => { const t = tok(); return t.t === "eof" || t.nl || (t.t === "op" && [";", ",", "}"].includes(t.v)) }
  const name = (what = "a name") => tok().t === "id" ? next().v : fail(what)
  const str = (what = "a quoted string") => tok().t === "str" ? next().v : fail(what)
  const word = (what) => tok().t === "str" || tok().t === "id" ? next().v : fail(what)
  const bool = () => is("true") || is("false") ? next().v === "true" : fail("`true` or `false`")
  const num = () => tok().t === "num" ? next().v : fail("a number")
  const oneOf = (vals, what) => vals.includes(tok().v) && tok().t === "id" ? next().v : fail(`${what}: ${vals.map((v) => `\`${v}\``).join(", ")}`)
  const qname = () => { let n = name(); while (is(".") && tok(1).t === "id" && !tok(1).nl) p++, (n += `.${next().v}`); return n }
  const list = (item) => { const out = [item()]; while (is(",") && tok(1).t !== "eof") p++, out.push(item()); return out }
  const mark = (path, s, e = tokens[p - 1]?.e ?? s) => spans.set(path.join("\u0000"), { start: s, end: Math.max(e, s) })
  function skip() {
    let depth = 0
    while (tok().t !== "eof") {
      const t = tok()
      if (depth === 0 && p > 0 && (t.nl || (t.t === "op" && (t.v === ";" || t.v === "}")))) return
      if (t.t === "op" && "{[(".includes(t.v)) depth++
      if (t.t === "op" && "}])".includes(t.v)) depth--
      p++
      depth = Math.max(depth, 0)
    }
  }
  /** `{ stmt* }` with `;`, `,` or a line break between statements. Errors skip one statement. */
  function block(stmt) {
    want("{")
    for (;;) {
      while (eat(";") || eat(",")) {}
      if (eat("}")) return
      if (tok().t === "eof") return void fail("`}`")
      const at = p
      try {
        stmt()
        if (!ended()) fail("the end of the statement")
      } catch (e) {
        if (!(e instanceof Stop)) throw e
        if (p === at) p++
        skip()
      }
    }
  }
  /** One item inline, or a block of them. */
  const section = (stmt) => is("{") ? block(stmt) : stmt()
  function unknown(context, valid) {
    const t = tok()
    if (t.v === "uses") report("LK0608", t.s, t.e, "`uses` is not a keyword: a language names what it lowers into with `target <language>`.")
    else report("LK0604", t.s, t.e, `Unknown statement ${show(t)} in ${context}. Valid here: ${valid.join(", ")}.`)
    throw new Stop()
  }
  const dispatch = (context, table) => () => {
    const t = tok()
    const f = t.t === "id" && Object.hasOwn(table, t.v) ? table[t.v] : undefined
    if (!f) unknown(context, Object.keys(table))
    p++
    f(t)
  }
  const once = (obj, key, t, path, value) => {
    if (obj[key] !== undefined && path) report("LK0605", t.s, t.e, `\`${key}\` is given twice.`)
    obj[key] = value
    if (path) mark([...path, key], t.s)
  }
  const unique = (map, key, t, what) => {
    if (Object.hasOwn(map, key)) report("LK0605", t.s, t.e, `${what} \`${key}\` is declared twice.`)
  }
  /** Source text of the tokens up to the end of the statement (or a top-level comma). */
  function raw(stopAtComma) {
    const first = tok()
    let depth = 0, last
    while (tok().t !== "eof") {
      const t = tok()
      if (last && t.nl && depth === 0) break
      if (t.t === "op" && depth === 0 && (t.v === ";" || t.v === "}" || (stopAtComma && t.v === ","))) break
      if (t.t === "op" && "{[(<".includes(t.v)) depth++
      if (t.t === "op" && "}])>".includes(t.v) && !(t.v === ">" && depth === 0)) depth = Math.max(0, depth - 1)
      last = next()
    }
    return last ? text.slice(first.s, last.e) : fail("a value")
  }

  // ── literals, types, patterns, predicates ───────────────────────────────
  function literal() {
    const t = tok()
    if (t.t === "str" || t.t === "num") return next().v
    if (is("true") || is("false")) return bool()
    if (eat("[")) {
      const out = []
      while (!eat("]")) {
        out.push(literal())
        if (!is("]")) want(",")
      }
      return out
    }
    return fail("a literal (string, number, boolean or [list])")
  }
  function type() {
    if (is("[")) return literal()
    const n = name("a type")
    if (n === "code" && eat(":")) return `code:${name("a code kind")}`
    return CODE[n] ?? n
  }
  /** Pattern parts until a word in `stop` or the end of the statement. Bare words capture with no type. */
  function pattern(stop = []) {
    const parts = []
    while (!ended() && !(tok().t === "id" && stop.includes(tok().v)) && !is(")") && !is("|") && !is("->") && !is("{")) {
      const t = tok()
      if (t.t === "str") parts.push({ lit: next().v })
      else if (eat("(")) {
        const alts = [pattern(stop)]
        while (eat("|")) alts.push(pattern(stop))
        want(")")
        const inner = alts.length > 1 ? [{ oneOf: alts }] : alts[0]
        eat("?") ? parts.push({ optional: inner }) : parts.push(...inner)
      } else if (t.t === "id") {
        const n = next().v
        parts.push(eat(":") ? { name: n, type: type() } : { name: n })
      } else fail("a pattern part: \"literal\", name: type, ( ... ), ( ... | ... ) or ( ... )?")
    }
    return parts
  }
  function operand() {
    const t = tok()
    return t.t === "id" && !["true", "false"].includes(t.v) ? { path: qname() } : literal()
  }
  function pred() {
    const any = [and()]
    while (eat("or")) any.push(and())
    return any.length === 1 ? any[0] : { any }
  }
  function and() {
    const all = [unary()]
    while (eat("and")) all.push(unary())
    return all.length === 1 ? all[0] : { all }
  }
  function args() {
    want("(")
    const out = []
    while (!eat(")")) {
      out.push(pred())
      if (!is(")")) want(",")
    }
    return out
  }
  function unary() {
    if (eat("not")) return { not: unary() }
    if (eat("(")) {
      const inner = pred()
      want(")")
      return inner
    }
    if ((is("all") || is("any")) && is("(", 1)) return { [next().v]: args() }
    const path = qname(), t = tok()
    if (t.t === "op" && CMP[t.v]) return next(), { path, [CMP[t.v]]: operand() }
    if (eat("in")) {
      const v = literal()
      return { path, in: Array.isArray(v) ? v : fail("a [list]") }
    }
    if (eat("exists")) return { path, exists: true }
    if (eat("absent")) return { path, exists: false }
    if (eat("includes")) return { path, includes: literal() }
    if (eat("matches")) return { path, matches: str("a regular expression string") }
    if (is("some") || is("every")) {
      const k = next().v
      want("(")
      const inner = pred()
      want(")")
      return { path, [k]: inner }
    }
    if (eat("count")) {
      const count = {}
      do {
        const op = tok().v
        if (!["==", ">=", "<="].includes(op) || tok().t !== "op") fail("`==`, `>=` or `<=` after `count`")
        p++
        count[{ "==": "equals", ">=": "gte", "<=": "lte" }[op]] = num()
      } while (tok().t === "op" && ["==", ">=", "<="].includes(tok().v))
      return { path, count }
    }
    return fail("a comparison (==, !=, >, >=, <, <=, in, exists, absent, includes, matches, some, every, count)")
  }

  // ── fields ──────────────────────────────────────────────────────────────
  function fieldDefault() {
    if (eat("const")) return { const: name() }
    if (eat("keyword")) {
      const keyword = {}
      block(() => { const k = name(); want(":"); keyword[k] = literal() })
      return { keyword }
    }
    if (eat("when")) {
      const when = {}
      do { const k = name(); want("=="); when[k] = literal() } while (eat("and"))
      want("then")
      const then = literal()
      want("else")
      return { when, then, else: literal() }
    }
    return literal()
  }
  function fieldMod(f, path) {
    const t = tok()
    if (eat("=")) return once(f, "default", t, path, fieldDefault())
    const k = name("a field option")
    const set = (v) => once(f, k, t, path, v)
    switch (k) {
      case "list": case "repeat": case "required": case "inBody": return set(true)
      case "key":
        if (eat("none")) return set(false)
        if (is("[")) return set(literal())
        return set(((ks) => ks.length === 1 ? ks[0] : ks)(list(() => word("a key"))))
      case "role": case "loader": case "collect": return set(name())
      case "as": case "doc": case "error": return set(str())
      case "dialect": {
        if (!eat("by")) return set(name("a dialect"))
        const by = name(), of = {}
        block(() => { const k2 = name(); want(":"); of[k2] = name("a dialect") })
        return set({ by, of })
      }
    }
    p--
    unknown("a field", ["list", "repeat", "required", "inBody", "key", "= default", "role", "loader", "collect", "as", "doc", "error", "dialect"])
  }
  function field(fields, path) {
    const t = tok(), n = name("a field name"), f = {}
    unique(fields, n, t, "Field")
    const fp = [...path, n]
    if (eat(":")) {
      const tt = tok()
      if (eat("(")) {
        f.pattern = pattern()
        want(")")
        mark([...fp, "pattern"], tt.s)
      } else once(f, "type", tt, fp, type())
    }
    while (!ended() && !is("{")) fieldMod(f, fp)
    if (is("{")) block(() => fieldMod(f, fp))
    // Members in the order vibelang-lang's FieldDefinition lists them, whatever order the text gives.
    fields[n] = Object.fromEntries(Object.entries(f).sort(([a], [b]) => FIELD.indexOf(a) - FIELD.indexOf(b)))
    mark(fp, t.s)
  }

  // ── forms, monads, rewrite, ontology ───────────────────────────────────
  /** The spec's pattern header: `header name ("from" abi: file using solidity)? ("on" chain: Chain)?`. */
  function headerPattern(f, fp, h, parts) {
    const groups = pattern().map((x) => x.optional ?? [x])
    for (const g of groups) {
      const lead = g[0]?.lit, rest = lead === undefined ? g : g.slice(1), [cap, using, loader] = rest
      if (!cap?.name || !cap.type || (using && (using.name !== "using" || !loader?.name)) || rest.length > (using ? 3 : 1)) {
        report("LK0606", tok().s, tok().e, "A header part is `name: Type`, `\"lead\" name: Type` or `\"from\" name: file using <loader>`, each optionally in ( )?.")
        continue
      }
      const field = { key: false, type: cap.type === "file" ? "string" : cap.type, ...(loader && { loader: loader.name }) }
      ;(f.fields ??= {})[cap.name] ??= field
      mark([...fp, "fields", cap.name], tokens[p - 1].s)
      lead === "from" ? (h.from = cap.name) : lead === "inline" ? (h.inline = cap.name) : parts.push({ ...(lead !== undefined && { lead }), field: cap.name })
    }
    return parts.length ? { ...h, parts } : h
  }
  function form(L, path) {
    const t = tok(), id = name("a form name"), f = {}, fp = [...path, id]
    const set = (k, v, at) => once(f, k, at, fp, v)
    block(dispatch(`form \`${id}\``, {
      keywords: (k) => set("keywords", list(() => word("a keyword")), k),
      type: (k) => set("type", name("a type name"), k),
      doc: (k) => set("doc", str(), k),
      extern: (k) => set("extern", bool(), k),
      positional: (k) => set("positional", name(), k),
      body: (k) => set("body", oneOf(["required", "optional"], "body"), k),
      slot: (k) => set("slot", name("a slot"), k),
      header: (k) => {
        const h = {}, parts = []
        if (is("name") && is("(", 1) && !tok(1).nl) return p++, set("header", headerPattern(f, fp, h, parts), k)
        list(() => {
          if (eat("from")) h.from = name()
          else if (eat("inline")) h.inline = name()
          else if (tok().t === "str") parts.push({ lead: next().v, field: name() })
          else parts.push({ field: name() })
        })
        set("header", parts.length ? { ...h, parts } : h, k)
      },
      emit: (k) => {
        const mode = oneOf(["record", "call", "ontology", "hook"], "emit")
        if (mode === "record") return set("emit", "record", k)
        if (mode === "hook") return set("emit", { hook: name() }, k)
        const e = mode === "call" ? { call: str() } : { ontology: oneOf(["object", "action"], "emit ontology") }
        const opts = mode === "call" ? { meta: str, body: name, prefix: str } : { backing: str, lead: str }
        while (!ended()) {
          const o = name("an emit option")
          if (!opts[o]) p--, unknown("emit", Object.keys(opts))
          e[o] = opts[o]()
        }
        set("emit", e, k)
      },
      field: () => field((f.fields ??= {}), [...fp, "fields"]),
      syntax: (k) => set("syntax", pattern(), k),
      lower: (k) => { want("via"); set("lower", str("a module path"), k) },
    }))
    const target = f.syntax ? (L.syntaxForms ??= {}) : (L.forms ??= {})
    unique({ ...L.forms, ...L.syntaxForms }, id, t, "Form")
    if (f.syntax) {
      for (const k of Object.keys(f)) if (!["keywords", "syntax", "lower", "doc", "slot"].includes(k)) report("LK0606", t.s, t.e, `A \`syntax\` form takes keywords, syntax, lower, doc and slot only, not \`${k}\`.`)
    } else {
      f.fields ??= {}
      f.type ??= id[0].toUpperCase() + id.slice(1).replace(/-(\w)/g, (_, c) => c.toUpperCase())
    }
    target[id] = f
    mark([...path.slice(0, -1), f.syntax ? "syntaxForms" : "forms", id], t.s)
  }
  function monad(L) {
    const t = tok(), id = name("a monad name"), m = {}, path = ["monads", id]
    unique(L.monads ??= {}, id, t, "Monad")
    const set = (k, v, at) => once(m, k, at, path, v)
    block(dispatch(`monad \`${id}\``, {
      bind: (k) => set("bind", name(), k),
      doc: (k) => set("doc", str(), k),
      combinators: (k) => set("combinators", Object.fromEntries(list(() => { const c = name(); want("->"); return [c, raw(true)] })), k),
      throw: (k) => { want("->"); set("throw", raw(true), k) },
      type: (k) => set("type", raw(false), k),
      return: (k) => set("return", raw(false), k),
      lower: (k) => set("lower", Object.fromEntries(list(() => [oneOf(["run", "bind"], "lower"), raw(true)])), k),
      explicitColor: (k) => set("explicitColor", bool(), k),
      disallow: (k) => set("disallow", list(() => name()), k),
      diagnostics: (k) => {
        const d = {}
        block(() => {
          const at = tok(), key = name("a diagnostic name")
          unique(d, key, at, "Diagnostic")
          d[key] = { code: name("a code"), message: str("a message") }
        })
        set("diagnostics", d, k)
      },
    }))
    if (m.bind === undefined) report("LK0603", t.s, t.e, `Monad \`${id}\` needs \`bind <keyword>\`.`)
    L.monads[id] = m
    mark(path, t.s)
  }
  function rewrite(L) {
    const r = (L.rewrite ??= {}), t = tok(), kind = oneOf(["unit", "match", "stmt"], "rewrite")
    if (kind === "stmt") {
      const keyword = name("a statement keyword"), pat = pattern(["in"]), s = { keyword }
      if (eat("in")) s.forms = list(() => name())
      s.pattern = pat
      want("->")
      if (is("{")) {
        const open = next(), start = p
        let depth = 1
        while (tok().t !== "eof" && !(depth === 1 && is("}"))) depth += is("{") ? 1 : is("}") ? -1 : 0, p++
        const close = tok()
        want("}")
        s.as = text.slice(open.e, close.s).trim().split("\n").map((l) => l.trim()).join("\n")
        if (p - 1 === start) fail("a template")
      } else s.as = str("a template")
      ;(r.statements ??= []).push(s)
      return mark(["rewrite", "statements", r.statements.length - 1], t.s)
    }
    const lits = (r.literals ??= [])
    if (kind === "match") {
      const m = { kind: "match", id: name("a literal id") }
      m.match = str("a regular expression string")
      want("as")
      m.as = str("a template")
      if (eat("hook")) m.hook = name()
      lits.push(m)
    } else {
      const units = {}, u = { kind: "unit", type: oneOf(["bigint", "number"], "unit type"), units }
      block(() => {
        const at = tok(), n = name("a unit name")
        want("=")
        const nt = tok(), v = num(), src = text.slice(nt.s, nt.e)
        unique(units, n, at, "Unit")
        const m = /^1[eE]\+?(\d+)$/.exec(src)
        units[n] = m ? { decimals: Number(m[1]) } : Number.isInteger(v) && v > 0 ? { times: String(v) } : fail("`1eN` (N decimals) or a positive whole number", nt)
      })
      lits.push(u)
    }
    mark(["rewrite", "literals", lits.length - 1], t.s)
  }
  function rule(path, withName) {
    const r = {}, t = tok()
    const set = (k, v, at) => once(r, k, at, path, v)
    block(dispatch("a rule", {
      code: (k) => set("code", name("a code"), k),
      severity: (k) => set("severity", oneOf(SEVERITY, "severity"), k),
      when: (k) => set("when", pred(), k),
      require: (k) => set("require", pred(), k),
      at: (k) => set("at", qname(), k),
      message: (k) => set("message", str(), k),
      because: (k) => set("because", str(), k),
      fix: (k) => {
        want("replace")
        const fx = { replace: qname() }
        want("with")
        fx.with = str("the replacement text")
        if (eat("description")) fx.description = str()
        set("fix", fx, k)
      },
    }))
    for (const k of ["code", "require", "message"]) if (r[k] === undefined) report("LK0603", t.s, t.e, `${withName ? `Rule \`${withName}\`` : "The rule"} needs \`${k}\`.`)
    return r
  }
  function objectBody(o, path) {
    block(dispatch("an object", {
      key: (k) => once(o, "key", k, path, name()),
      title: (k) => once(o, "title", k, path, name()),
      doc: (k) => once(o, "doc", k, path, str()),
      field: () => field((o.fields ??= {}), [...path, "fields"]),
    }))
  }
  function ontology(L) {
    const O = (L.ontology ??= {})
    block(dispatch("ontology", {
      object: () => {
        const t = tok(), n = name("an object type"), o = {}
        unique(O.objects ??= {}, n, t, "Object type")
        if (is("{")) objectBody(o, ["ontology", "objects", n])
        O.objects[n] = o
        mark(["ontology", "objects", n], t.s)
      },
      extend: () => {
        want("object")
        const t = tok(), n = name("an object type"), o = {}
        unique(O.extensions ??= {}, n, t, "Extension of")
        objectBody(o, ["ontology", "extensions", n])
        O.extensions[n] = o
        mark(["ontology", "extensions", n], t.s)
      },
      rule: () => {
        const t = tok(), n = name("a rule id")
        unique(O.rules ??= {}, n, t, "Rule")
        want("on")
        const on = name("an object type"), path = ["ontology", "rules", n]
        O.rules[n] = { on, ...rule(path, n) }
        mark(path, t.s)
      },
      action: () => {
        const t = tok(), n = name("an action name"), a = {}, path = ["ontology", "actions", n]
        unique(O.actions ??= {}, n, t, "Action")
        want("on")
        a.on = name("an object type")
        if (is("{")) block(dispatch(`action \`${n}\``, {
          doc: (k) => once(a, "doc", k, path, str()),
          tier: (k) => once(a, "tier", k, path, oneOf(["sealed", "compensable", "irreversible"], "tier")),
          capabilities: (k) => once(a, "capabilities", k, path, literal()),
          effects: (k) => {
            const e = {}
            block(() => { const w = oneOf(["reads", "writes"], "effects"); e[w] = literal() })
            once(a, "effects", k, path, e)
          },
          allowedWhen: (k) => {
            const list = (a.allowedWhen ??= [])
            list.push(rule([...path, "allowedWhen", list.length]))
            mark([...path, "allowedWhen", list.length - 1], k.s)
          },
        }))
        O.actions[n] = a
        mark(path, t.s)
      },
      reserved: (k) => once(O, "reserved", k, ["ontology"], list(() => name())),
      constructors: (k) => {
        const c = {}
        block(() => { const from = name(); c[from] = name() })
        once(O, "constructors", k, ["ontology"], c)
      },
    }))
  }
  function bridge(L) {
    const b = (L.bridge ??= {})
    const add = (k, v, t) => ((b[k] ??= []).push(v), mark(["bridge", k, b[k].length - 1], t.s))
    block(() => {
      const t = tok(), start = p
      if (eat("rename")) { const from = qname(); want("->"); return add("rename", { from, to: name() }, t) }
      if (eat("scope")) { const n = qname(); want("inside"); return add("scope", { name: n, inside: qname() }, t) }
      if (eat("lift")) { const from = qname(); want("->"); const to = qname(); want("via"); return add("lift", { from, to, via: raw(false) }, t) }
      if (eat("disallow")) { const a = qname(); want("with"); return add("disallow", { a, b: qname() }, t) }
      if (tok().t === "id") {
        const monad = qname()
        if (eat("extends")) return add("extends", { monad, base: qname() }, t)
      }
      p = start
      unknown("bridge", ["rename A.x -> y", "scope A.x inside A.y", "A.m extends B.n", "lift A.m -> B.n via fn", "disallow A.m with B.n"])
    })
  }

  // ── language ────────────────────────────────────────────────────────────
  function language() {
    const t = tok(), n = name("a language name"), L = { kit: 1, name: n }
    const set = (k, v, at) => once(L, k, at, [], v)
    block(dispatch(`language \`${n}\``, {
      target: (k) => set("target", name("a language name"), k),
      codes: (k) => set("codes", str(), k),
      doc: (k) => set("doc", str(), k),
      compiler: (k) => set("compiler", str(), k),
      exportAll: (k) => set("exportAll", bool(), k),
      nameField: (k) => set("nameField", is("false") ? (p++, false) : word("a field name"), k),
      runtime: (k) => {
        const r = { module: str("the runtime module") }
        if (eat("dev")) r.dev = str("a path")
        set("runtime", r, k)
      },
      hooks: (k) => {
        if (tok().t === "str") return set("hooks", typeof L.hooks === "object" ? { ...L.hooks, module: str() } : str(), k)
        const h = typeof L.hooks === "string" ? { module: L.hooks } : { ...L.hooks }
        section(() => {
          const kind = oneOf(["lower", "exec", "check", "emit", "module"], "hooks")
          want("via")
          h[kind] = str("a module path")
        })
        L.hooks = h
        mark(["hooks"], k.s)
      },
      enum: (k) => {
        const e = (L.enums ??= {}), at = tok(), en = name("an enum name"), vals = []
        unique(e, en, at, "Enum")
        block(() => vals.push(name("an enum member")))
        e[en] = vals
        mark(["enums", en], k.s)
      },
      prelude: (k) => {
        const pre = (L.prelude ??= {})
        section(dispatch("prelude", {
          namespace: () => (pre.namespace = name()),
          values: () => (pre.values = list(() => name())),
          types: () => (pre.types = list(() => name())),
        }))
        mark(["prelude"], k.s)
      },
      loader: (k) => {
        const at = tok(), ln = name("a loader name"), l = {}
        unique(L.loaders ??= {}, ln, at, "Loader")
        if (tok().t === "str") l.module = str()
        l.hook = eat("hook") ? name() : ln
        want("version")
        l.version = str("a version string")
        if (eat("options")) {
          l.options = {}
          block(() => { const o = name(); want(":"); l.options[o] = literal() })
        }
        L.loaders[ln] = l
        mark(["loaders", ln], k.s)
      },
      rewrite: () => rewrite(L),
      form: () => form(L, ["forms"]),
      monad: () => monad(L),
      ontology: () => ontology(L),
      compose: (k) => set("compose", list(() => name("a language name")), k),
      bridge: () => bridge(L),
      run: (k) => {
        const r = (L.run ??= {})
        section(dispatch("run", {
          call: () => (r.call = name()),
          provide: () => (r.provide = name()),
          options: () => { r.options = {}; block(() => { const o = name(); want(":"); r.options[o] = oneOf(["string", "boolean", "number"], "option type") }) },
          provideOptions: () => {
            r.provideOptions = {}
            block(() => {
              const o = name()
              want(":")
              const po = { flag: name("a flag"), type: oneOf(["string", "boolean", "number"], "option type") }
              if (eat("negate")) po.negate = true
              r.provideOptions[o] = po
            })
          },
          effects: () => (r.effects = list(() => { const s = name(); return eat("schema") ? { service: s, schema: name() } : s })),
        }))
        mark(["run"], k.s)
      },
      skill: (k) => {
        const s = (L.skill ??= {})
        section(dispatch("skill", {
          budget: () => (s.budget = num()),
          dont: () => (s.donts ??= []).push(str()),
          example: () => { const f = name("a form id"); (s.examples ??= {})[f] = str() },
        }))
        mark(["skill"], k.s)
      },
      cli: (k) => {
        const c = (L.cli ??= {})
        section(dispatch("cli", {
          bin: () => (c.bin = word("a bin name")),
          command: () => {
            const cn = word("a command name"), cmd = { summary: str("a summary") }
            if (is("{")) block(dispatch(`command \`${cn}\``, {
              usage: () => (cmd.usage = str()),
              subcommands: () => (cmd.subcommands = list(() => word("a subcommand"))),
              flags: () => (cmd.flags = list(() => word("a flag"))),
            }))
            ;(c.commands ??= {})[cn] = cmd
          },
        }))
        mark(["cli"], k.s)
      },
    }))
    return { L, t }
  }

  // ── file bindings ───────────────────────────────────────────────────────
  function source() {
    const t = tok()
    if (eat("self")) return { self: true }
    if (eat("blocks")) { want("("); const tag = str("a block tag"); want(")"); return { blocks: tag } }
    if (eat("extract")) { want("("); const from = source(); want(","); const lang = word("a language"); want(")"); return { extract: lang, from } }
    return fail("`self`, `blocks(\"tag\")` or `extract(source, language)`", t)
  }
  function fileBinding() {
    const t = tok(), b = { glob: str("a glob such as \"*.vibe\"") }
    if (eat("when")) { want("directive"); b.directive = str("a directive such as \"@vibe\"") }
    b.virtuals = []
    block(() => {
      want("virtual")
      const v = { name: qname() }
      want("=")
      if (["self", "blocks", "extract"].includes(tok().v)) v.source = source()
      else { v.language = name("a language name"); want("("); v.source = source(); want(")") }
      if (eat("supplemental")) v.supplemental = true
      b.virtuals.push(v)
    })
    return { b, t }
  }

  const languages = [], files = [], starts = []
  while (tok().t !== "eof") {
    const at = p
    try {
      if (eat("language")) {
        const { L, t } = language()
        if (languages.some((x) => x.name === L.name)) report("LK0605", t.s, t.e, `Language \`${L.name}\` is declared twice.`)
        languages.push(L), starts.push(t.s)
      } else if (eat("file")) files.push(fileBinding().b)
      else unknown("a .lang file", ["language", "file"])
    } catch (e) {
      if (!(e instanceof Stop)) throw e
      if (p === at) p++
      skip()
      eat("}")
    }
  }
  // The kit's `extension`: the first plain `file "*.x"` binding whose main virtual is this language over `self`.
  for (const L of languages) {
    const b = files.find((f) => !f.directive && /^\*\.[\w.-]+$/.test(f.glob) && f.virtuals.some((v) => v.language === L.name && v.source.self && !v.supplemental))
    const ordered = { kit: 1, name: L.name, ...(b && { extension: b.glob.slice(1) }), ...L, forms: L.forms ?? {} }
    for (const k of Object.keys(L)) delete L[k]
    Object.assign(L, ordered)
  }
  const find = (path, s = starts[0] ?? 0) => {
    for (let n = path.length; n > 0; n--) {
      const at = spans.get(path.slice(0, n).join("\u0000"))
      if (at) return { ...positionOf(text, at.start), start: at.start, end: at.end }
    }
    return { ...positionOf(text, s), start: s, end: s }
  }
  const locate = (path) => find(path)
  languages.forEach((L, i) => Object.defineProperty(L, LOCATE, { value: (path) => ({ ...(options.file !== undefined && { file: options.file }), ...find(path, starts[i]) }) }))
  const all = diagnostics.sort((a, b) => a.start - b.start)
  return { document: { languages, files }, diagnostics: all, locate }
}
