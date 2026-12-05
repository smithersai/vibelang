// Deterministic transpiler: Vibe-SExpr (Typed Effect Lisp / S-Expressions) -> Human VibeLang (.vibe)

function parseSExpr(src) {
  let i = 0
  const n = src.length

  function skipWs() {
    while (i < n) {
      const ch = src[i]
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n" || ch === ",") { i++; continue }
      if (ch === ";" || (ch === "/" && src[i + 1] === "/")) {
        while (i < n && src[i] !== "\n") i++
        continue
      }
      break
    }
  }

  function readForm() {
    skipWs()
    if (i >= n) return null
    const ch = src[i]
    if (ch === "(") {
      i++
      const list = []
      while (true) {
        skipWs()
        if (i >= n) throw new Error("vibe-sexpr: unclosed '('")
        if (src[i] === ")") { i++; break }
        list.push(readForm())
      }
      return { kind: "list", items: list }
    }
    if (ch === "[") {
      i++
      const items = []
      while (true) {
        skipWs()
        if (i >= n) throw new Error("vibe-sexpr: unclosed '['")
        if (src[i] === "]") { i++; break }
        items.push(readForm())
      }
      return { kind: "vec", items }
    }
    if (ch === "{") {
      i++
      const items = []
      while (true) {
        skipWs()
        if (i >= n) throw new Error("vibe-sexpr: unclosed '{'")
        if (src[i] === "}") { i++; break }
        items.push(readForm())
      }
      return { kind: "map", items }
    }
    if (ch === '"' || ch === "'") {
      const q = ch
      let s = ch
      i++
      while (i < n && src[i] !== q) {
        if (src[i] === "\\") { s += src[i] + (src[i + 1] ?? ""); i += 2; continue }
        s += src[i++]
      }
      if (i < n) s += src[i++]
      return { kind: "str", value: s }
    }
    if (ch === "`") {
      let s = "`"
      i++
      let depth = 0
      while (i < n) {
        if (src[i] === "\\") { s += src[i] + (src[i + 1] ?? ""); i += 2; continue }
        if (src[i] === "$" && src[i + 1] === "{") { depth++; s += "${"; i += 2; continue }
        if (depth > 0 && src[i] === "{") { depth++; s += "{"; i++; continue }
        if (depth > 0 && src[i] === "}") { depth--; s += "}"; i++; continue }
        if (depth === 0 && src[i] === "`") { s += "`"; i++; break }
        s += src[i++]
      }
      return { kind: "tpl", value: s }
    }
    // Regex literal #/.../
    if (ch === "#" && src[i + 1] === "/") {
      i++ // skip #
      let s = "/"
      i++ // skip /
      while (i < n && src[i] !== "/") {
        if (src[i] === "\\") { s += src[i] + (src[i + 1] ?? ""); i += 2; continue }
        s += src[i++]
      }
      if (i < n) s += src[i++]
      while (i < n && /[a-z]/i.test(src[i])) s += src[i++]
      return { kind: "regex", value: s }
    }
    // Atom (stops at whitespace or delimiters; only treats <...> as generic if preceded by identifier char)
    let start = i
    let angle = 0
    while (i < n) {
      const c = src[i]
      if (c === "<" && i > start && /[A-Za-z0-9_$]/.test(src[i - 1])) { angle++; i++; continue }
      if (c === ">" && angle > 0) { angle--; i++; continue }
      if (c === "[" && src[i + 1] === "]") { i += 2; continue }
      if (angle === 0 && /[\s()[\]{};,]/.test(c)) break
      i++
    }
    const val = src.slice(start, i)
    if (!val) throw new Error(`vibe-sexpr: unexpected char '${src[i]}' at ${i}`)
    return { kind: "atom", value: val }
  }

  const forms = []
  while (true) {
    skipWs()
    if (i >= n) break
    forms.push(readForm())
  }
  return forms
}

export function transpileVibeSExpr(source) {
  const forms = parseSExpr(source)
  const errorFields = new Map()
  const enumVariants = new Map()
  const allVariantFields = new Map()

  // Pass 1: collect errors and enums
  function prescan(list) {
    for (const f of list) {
      if (f.kind !== "list" || f.items.length === 0 || f.items[0].kind !== "atom") continue
      const head = f.items[0].value
      if (head === "err") {
        const name = f.items[1].value
        const fields = f.items.slice(2).map(fl => fl.items[0].value)
        errorFields.set(name, fields)
      } else if (head === "enum") {
        const name = f.items[1].value
        const vMap = new Map()
        for (const v of f.items.slice(2)) {
          if (v.kind === "atom") {
            vMap.set(v.value, [])
            allVariantFields.set(v.value, [])
          } else if (v.kind === "list") {
            const vName = v.items[0].value
            const fields = v.items.slice(1).map(fl => fl.items[0].value)
            vMap.set(vName, fields)
            allVariantFields.set(vName, fields)
          }
        }
        enumVariants.set(name, vMap)
      }
    }
  }
  prescan(forms)

  function emitType(node) {
    if (!node) return ""
    if (node.kind === "atom") return node.value
    if (node.kind === "str") return node.value
    if (node.kind === "list" && node.items.length > 0 && node.items[0].kind === "atom") {
      const h = node.items[0].value
      if (h === "!" || h === "eff") {
        const a = emitType(node.items[1])
        const e = node.items[2] ? emitType(node.items[2]) : ""
        const r = node.items[3] ? emitType(node.items[3]) : ""
        if (r) return `${a}!${e}!${r}`
        if (e) return `${a}!${e}`
        return `${a}!!`
      }
      if (h === "|" || h === "union") return `(${node.items.slice(1).map(emitType).join(" | ")})`
      if (h === "ro") return `readonly ${emitType(node.items[1])}`
      if (h === "arr") return `${emitType(node.items[1])}[]`
      if (h === "ro-arr") return `readonly ${emitType(node.items[1])}[]`
      if (h === "obj") {
        const fields = node.items.slice(1).map(fl => {
          if (fl.items[0].value === "ro") return `readonly ${fl.items[1].value}: ${emitType(fl.items[2])}`
          return `${fl.items[0].value}: ${emitType(fl.items[1])}`
        })
        return `{ ${fields.join("; ")} }`
      }
      if (h === "fn") {
        const ps = node.items[1].items.map(p => `${p.items[0].value}: ${emitType(p.items[1])}`).join(", ")
        return `(${ps}) => ${emitType(node.items[2])}`
      }
      if (h === "Promise") return `Promise<${emitType(node.items[1])}>`
      return `${h}<${node.items.slice(1).map(emitType).join(", ")}>`
    }
    return ""
  }

  function emitParams(node) {
    if (!node || (node.kind !== "list" && node.kind !== "vec")) return ""
    return node.items.map(p => {
      if (p.kind === "atom") return p.value
      if (p.kind === "list" && p.items.length >= 2) {
        return `${p.items[0].value}: ${emitType(p.items[1])}`
      }
      return emitExpr(p)
    }).join(", ")
  }

  function isStmtForm(node) {
    if (node.kind !== "list" || !node.items.length || node.items[0].kind !== "atom") return false
    return ["let", "var", "set", "inc", "dec", "add=", "sub=", "for-of", "for-range", "for-par", "for-try", "provide", "unint", "restore", "yield", "continue", "break", "ret", "err", "svc", "rec", "enum", "type", "ef", "pub", "gen", "fn", "mod", "import"].includes(node.items[0].value)
  }

  function emitBody(items, indent, wantReturn) {
    const pad = " ".repeat(indent)
    const lines = []
    for (let idx = 0; idx < items.length; idx++) {
      const it = items[idx]
      const isLast = idx === items.length - 1
      lines.push(emitStmt(it, indent, wantReturn && isLast))
    }
    return lines.join("\n")
  }

  function emitMatch(exprNode, armNodes, indent) {
    const pad = " ".repeat(indent)
    const subj = emitExpr(exprNode)
    const arms = armNodes.map(arm => {
      const patNode = arm.items[0]
      const bodyNodes = arm.items.slice(1)
      const bodyExpr = bodyNodes.length === 1 && !isStmtForm(bodyNodes[0])
        ? emitExpr(bodyNodes[0])
        : `do {\n${emitBody(bodyNodes, indent + 4, true)}\n${pad}  }`
      if (patNode.kind === "atom") {
        const p = patNode.value
        if (p === "_" || p === "default") return `${pad}  default: ${bodyExpr};`
        if (p === "Exit.Failure" || p === "Exit.Success") return `${pad}  when ${p}: ${bodyExpr};`
        if (errorFields.has(p)) return `${pad}  when ${p}: ${bodyExpr};`
        if (/^[A-Z]/.test(p)) return `${pad}  when { _tag: "${p}" }: ${bodyExpr};`
        return `${pad}  when ${p}: ${bodyExpr};`
      }
      if (patNode.kind === "str") {
        return `${pad}  when ${patNode.value}: ${bodyExpr};`
      }
      if (patNode.kind === "list") {
        const tag = patNode.items[0].value
        const binds = patNode.items.slice(1).map(b => b.value)
        if (tag === "Exit.Success" || tag === "Exit.Failure") {
          return `${pad}  when ${tag}(${binds.map(b => `let ${b}`).join(", ")}): ${bodyExpr};`
        }
        const known = allVariantFields.get(tag) ?? []
        const bindStr = binds.map((b, idx) => {
          const fn = known[idx]
          return (!fn || fn === b) ? `let ${b}` : `${fn}: let ${b}`
        }).join(", ")
        return `${pad}  when { _tag: "${tag}", ${bindStr} }: ${bodyExpr};`
      }
      return `${pad}  default: ${bodyExpr};`
    })
    return `match (${subj}) {\n${arms.join("\n")}\n${pad}}`
  }

  function emitStmt(node, indent, wantReturn) {
    const pad = " ".repeat(indent)
    if (node.kind !== "list" || node.items.length === 0 || node.items[0].kind !== "atom") {
      const e = emitExpr(node)
      return `${pad}${wantReturn ? "return " : ""}${e}`
    }
    const h = node.items[0].value
    const rest = node.items.slice(1)

    if (h === "err") {
      const name = rest[0].value
      const fields = rest.slice(1).map(fl => `${fl.items[0].value}: ${emitType(fl.items[1])}`).join("; ")
      return fields ? `${pad}error ${name} { ${fields} }` : `${pad}error ${name}`
    }
    if (h === "rec") {
      const name = rest[0].value
      const fields = rest.slice(1).map(fl => `readonly ${fl.items[0].value}: ${emitType(fl.items[1])}`).join("; ")
      return `${pad}schema ${name} { ${fields} }`
    }
    if (h === "enum") {
      const name = rest[0].value
      const variants = rest.slice(1).map(v => {
        if (v.kind === "atom") return v.value
        const vName = v.items[0].value
        const fields = v.items.slice(1).map(fl => `${fl.items[0].value}: ${emitType(fl.items[1])}`).join("; ")
        return fields ? `${vName} { ${fields} }` : vName
      })
      return `${pad}data ${name} {\n${variants.map(v => `${pad}  ${v}`).join("\n")}\n${pad}}`
    }
    if (h === "svc") {
      const name = rest[0].value
      const members = rest.slice(1).map(m => {
        const mh = m.items[0].value
        if (mh === "ro") return `${pad}  readonly ${m.items[1].value}: ${emitType(m.items[2])}`
        if (mh === "default") return `${pad}  static readonly defaultValue = ${emitExpr(m.items[1])}`
        if (mh === "key") return `${pad}  static readonly key = ${emitExpr(m.items[1])}`
        // Method: (mName ((p T) ...) Ret)
        return `${pad}  ${mh}(${emitParams(m.items[1])}): ${emitType(m.items[2])}`
      })
      return `${pad}service ${name} {\n${members.join("\n")}\n${pad}}`
    }
    if (h === "type") {
      return `${pad}type ${rest[0].value} = ${emitType(rest[1])}`
    }
    if (h === "import") {
      const names = rest[0].items.map(x => x.value).join(", ")
      const from = rest[1].kind === "str" ? rest[1].value : rest[1].value
      return `${pad}import { ${names} } from ${from}`
    }
    if (h === "mod") {
      const name = rest[0].value
      const body = rest.slice(1).map(m => {
        if (m.kind === "list" && m.items[0].value === "throws-fn") {
          const [, errT, fnName, params, retT, ...b] = m.items
          return `${pad}  /** @throws {${emitType(errT)}} */\n${pad}  export function ${fnName.value}(${emitParams(params)}): ${emitType(retT)} {\n${emitBody(b, indent + 4, true)}\n${pad}  }`
        }
        return emitStmt(m, indent + 2, false)
      }).join("\n")
      return `${pad}module ${name} {\n${body}\n${pad}}`
    }
    if (h === "ef" || h === "pub" || h === "fn" || h === "gen") {
      const name = rest[0].value
      const params = emitParams(rest[1])
      // Check if rest[2] is a return type annotation or start of body:
      // Convention: if rest.length >= 4 and rest[2] is atom or type-list (not a stmt/call) OR explicit `-> Type`!
      let retAnn = ""
      let bodyStart = 2
      if (rest[2] && rest[2].kind === "atom" && rest[2].value === "->") {
        retAnn = `: ${emitType(rest[3])}`
        bodyStart = 4
      } else if (rest.length >= 4 && rest[2].kind === "atom" && (rest[2].value.includes("!") || rest[2].value.endsWith("[]") || ["string", "number", "boolean", "unknown", "void"].includes(rest[2].value) || /^[A-Z]/.test(rest[2].value))) {
        retAnn = `: ${emitType(rest[2])}`
        bodyStart = 3
      } else if (rest.length >= 4 && rest[2].kind === "list" && ["!", "eff", "ro", "arr", "ro-arr", "|", "union", "Promise", "obj"].includes(rest[2].items[0]?.value)) {
        retAnn = `: ${emitType(rest[2])}`
        bodyStart = 3
      }
      const kw =
        h === "pub" ? "export effect function" :
        h === "ef" ? "effect function" :
        h === "gen" ? "effect function*" : "function"
      const bodyStr = emitBody(rest.slice(bodyStart), indent + 2, h !== "gen")
      return `${pad}${kw} ${name}(${params})${retAnn} {\n${bodyStr}\n${pad}}`
    }
    if (h === "let" || h === "var") {
      const kw = h === "let" ? "const" : "let"
      const target = rest[0]
      const val = emitExpr(rest[1])
      if (target.kind === "vec") {
        return `${pad}${kw} [${target.items.map(x => x.value).join(", ")}] = ${val};`
      }
      if (target.kind === "list") {
        return `${pad}${kw} ${target.items[0].value}: ${emitType(target.items[1])} = ${val};`
      }
      return `${pad}${kw} ${target.value} = ${val};`
    }
    if (h === "set") return `${pad}${emitExpr(rest[0])} = ${emitExpr(rest[1])};`
    if (h === "inc") return `${pad}${emitExpr(rest[0])}++;`
    if (h === "dec") return `${pad}${emitExpr(rest[0])}--;`
    if (h === "add=") return `${pad}${emitExpr(rest[0])} += ${emitExpr(rest[1])};`
    if (h === "sub=") return `${pad}${emitExpr(rest[0])} -= ${emitExpr(rest[1])};`
    if (h === "ret") return `${pad}return ${rest[0] ? emitExpr(rest[0]) : ""}`
    if (h === "yield") return `${pad}yield ${emitExpr(rest[0])}`
    if (h === "continue") return `${pad}continue`
    if (h === "break") return `${pad}break`
    if (h === "provide") {
      const target = rest[0]
      let pExpr
      if (target.kind === "list" && target.items[0]?.value === "=") {
        pExpr = `${emitExpr(target.items[1])} = ${emitExpr(target.items[2])}`
      } else {
        pExpr = emitExpr(target)
      }
      return `${pad}provide ${pExpr} {\n${emitBody(rest.slice(1), indent + 2, wantReturn)}\n${pad}}`
    }
    if (h === "unint") return `${pad}uninterruptible {\n${emitBody(rest, indent + 2, false)}\n${pad}}`
    if (h === "restore") return `${pad}restore {\n${emitBody(rest, indent + 2, false)}\n${pad}}`
    if (h === "for-of") {
      const v = rest[0].value
      const xs = emitExpr(rest[1])
      return `${pad}for (const ${v} of ${xs}) {\n${emitBody(rest.slice(2), indent + 2, false)}\n${pad}}`
    }
    if (h === "for-range") {
      const v = rest[0].value
      const lo = emitExpr(rest[1])
      const hi = emitExpr(rest[2])
      return `${pad}for (let ${v} = ${lo}; ${v} <= ${hi}; ${v}++) {\n${emitBody(rest.slice(3), indent + 2, false)}\n${pad}}`
    }
    if (h === "for-par") {
      const bound = rest[0].value === "_" ? "" : `(${emitExpr(rest[0])})`
      const v = rest[1].value
      const xs = emitExpr(rest[2])
      return `${pad}for concurrent${bound} (const ${v} of ${xs}) {\n${emitBody(rest.slice(3), indent + 2, false)}\n${pad}}`
    }
    if (h === "for-try") {
      const v = rest[0].value
      const stream = emitExpr(rest[1])
      return `${pad}for try (const ${v} of ${stream}) {\n${emitBody(rest.slice(2), indent + 2, false)}\n${pad}}`
    }
    if (h === "if") {
      const cond = emitExpr(rest[0])
      if (rest.length === 2) {
        const thenS = emitStmt(rest[1], indent + 2, false).trim()
        return `${pad}if (${cond}) ${thenS}`
      }
      if (wantReturn && !isStmtForm(rest[1]) && !isStmtForm(rest[2])) {
        return `${pad}return (${cond}) ? (${emitExpr(rest[1])}) : (${emitExpr(rest[2])})`
      }
      const thenS = emitStmt(rest[1], indent + 2, wantReturn)
      const elseS = emitStmt(rest[2], indent + 2, wantReturn)
      return `${pad}if (${cond}) {\n${thenS}\n${pad}} else {\n${elseS}\n${pad}}`
    }
    if (h === "fail") {
      return `${pad}${emitFail(rest)}`
    }
    if (h === "match") {
      return `${pad}${wantReturn ? "return " : ""}${emitMatch(rest[0], rest.slice(1), indent)}`
    }
    if (h === "do") {
      return emitBody(rest, indent, wantReturn)
    }

    // Expression statement
    const e = emitExpr(node, indent)
    // Don't implicitly return void push/mutate calls (only if outermost call is .push)
    if (wantReturn && !/^[A-Za-z0-9_$.]+\.push\s*\(/.test(e)) {
      return `${pad}return ${e};`
    }
    return `${pad}${e};`
  }

  function emitFail(rest) {
    if (rest.length === 1 && !errorFields.has(rest[0].value)) {
      return `throw ${emitExpr(rest[0])}`
    }
    const errName = rest[0].value
    const fNames = errorFields.get(errName) ?? []
    const args = rest.slice(1)
    if (args.length === 0) return `throw new ${errName}()`
    if (args.length === 1 && args[0].kind === "map") return `throw new ${errName}(${emitExpr(args[0])})`
    const pairs = args.map((a, idx) => {
      const v = emitExpr(a)
      const fn = fNames[idx] ?? `arg${idx}`
      return v === fn ? fn : `${fn}: ${v}`
    })
    return `throw new ${errName}({ ${pairs.join(", ")} })`
  }

  function emitExpr(node, indent = 0) {
    if (node.kind === "atom" || node.kind === "str" || node.kind === "tpl" || node.kind === "regex") {
      return node.value
    }
    if (node.kind === "vec") {
      return `[${node.items.map(x => emitExpr(x, indent)).join(", ")}]`
    }
    if (node.kind === "map") {
      // Supports `{a b}` (shorthand if 1 or `:k v` pairs or `k: v`)
      const its = node.items
      const pairs = []
      let k = 0
      while (k < its.length) {
        const cur = its[k]
        if (cur.kind === "atom" && cur.value.endsWith(":")) {
          const key = cur.value.slice(0, -1)
          const val = emitExpr(its[k + 1], indent)
          pairs.push(`${key}: ${val}`)
          k += 2
        } else if (cur.kind === "atom" && cur.value.startsWith(":")) {
          const key = cur.value.slice(1)
          const val = emitExpr(its[k + 1], indent)
          pairs.push(`${key}: ${val}`)
          k += 2
        } else if (cur.kind === "atom" && cur.value.startsWith("...")) {
          pairs.push(cur.value)
          k += 1
        } else {
          pairs.push(emitExpr(cur, indent))
          k += 1
        }
      }
      return `({ ${pairs.join(", ")} })`
    }
    if (node.kind === "list") {
      if (node.items.length === 0) return "()"
      const h = node.items[0].kind === "atom" ? node.items[0].value : null
      const rest = node.items.slice(1)

      if (h === "!" || h === "try") return `(try ${emitExpr(rest[0], indent)})`
      if (h === "all") return `try.all [${rest.map(x => emitExpr(x, indent)).join(", ")}]`
      if (h === "race") return `try.race [${rest.map(x => emitExpr(x, indent)).join(", ")}]`
      if (h === "any") return `try.any [${rest.map(x => emitExpr(x, indent)).join(", ")}]`
      if (h === "settled") return `try.allSettled [${rest.map(x => emitExpr(x, indent)).join(", ")}]`
      if (h === "fork") return `fork ${emitExpr(rest[0], indent)}`
      if (h === "join") return `join ${emitExpr(rest[0], indent)}`
      if (h === "fail") return emitFail(rest)
      if (h === "eblock" || h === "ef-block") {
        return `effect {\n${emitBody(rest, indent + 2, true)}\n${" ".repeat(indent)}}`
      }
      if (h === "scoped") {
        return `scoped(effect {\n${emitBody(rest, indent + 2, true)}\n${" ".repeat(indent)}})`
      }
      if (h === "efn") {
        const params = emitParams(rest[0])
        const b = rest.slice(1)
        if (b.length === 1 && !isStmtForm(b[0]) && !(b[0].kind === "list" && b[0].items[0]?.value === "fail")) {
          return `effect (${params}) => ${emitExpr(b[0], indent)}`
        }
        return `effect (${params}) => {\n${emitBody(b, indent + 2, true)}\n${" ".repeat(indent)}}`
      }
      if (h === "lam") {
        const params = emitParams(rest[0])
        const b = rest.slice(1)
        if (b.length === 1 && !isStmtForm(b[0])) {
          return `(${params}) => ${emitExpr(b[0], indent)}`
        }
        return `(${params}) => {\n${emitBody(b, indent + 2, false)}\n${" ".repeat(indent)}}`
      }
      if (h === "catch") {
        const rawT = emitExpr(rest[0], indent)
        const target = rawT.startsWith("effect {") ? `(${rawT})` : rawT
        const param = rest[1].kind === "atom"
          ? (rest[1].value === "_" ? "()" : `(${rest[1].value})`)
          : `(${emitParams(rest[1])})`
        const body = emitExpr(rest[2], indent)
        return `(${target} catch ${param} => ${body})`
      }
      if (h === "catch!") {
        const rawT = emitExpr(rest[0], indent)
        const target = rawT.startsWith("effect {") ? `(${rawT})` : rawT
        const param = rest[1].kind === "atom"
          ? (rest[1].value === "_" ? "()" : `(${rest[1].value})`)
          : `(${emitParams(rest[1])})`
        const b = rest.slice(2)
        if (b.length === 1 && !isStmtForm(b[0]) && !(b[0].kind === "list" && b[0].items[0]?.value === "fail")) {
          return `(${target} catch effect ${param} => ${emitExpr(b[0], indent)})`
        }
        return `(${target} catch effect ${param} => {\n${emitBody(b, indent + 2, true)}\n${" ".repeat(indent)}})`
      }
      if (h === "match") {
        return emitMatch(rest[0], rest.slice(1), indent)
      }
      if (h === "try-sync") {
        return `Effect.try({ try: ${emitExpr(rest[0], indent)}, catch: ${emitExpr(rest[1], indent)} })`
      }
      if (h === "try-prom") {
        return `tryPromise({ try: ${emitExpr(rest[0], indent)}, catch: ${emitExpr(rest[1], indent)} })`
      }
      if (h === "obj") {
        const pairs = []
        let k = 0
        while (k < rest.length) {
          if (rest[k].kind === "atom" && rest[k].value.startsWith(":")) {
            pairs.push(`${rest[k].value.slice(1)}: ${emitExpr(rest[k + 1], indent)}`)
            k += 2
          } else if (rest[k].kind === "atom" && rest[k].value.startsWith("...")) {
            pairs.push(rest[k].value)
            k += 1
          } else {
            pairs.push(emitExpr(rest[k], indent))
            k += 1
          }
        }
        return `({ ${pairs.join(", ")} })`
      }
      if (h === "spread") {
        const base = emitExpr(rest[0], indent)
        const pairs = [`...${base}`]
        for (let k = 1; k < rest.length; k += 2) {
          const key = rest[k].value.replace(/^:/, "").replace(/:$/, "")
          const val = rest[k + 1] ? emitExpr(rest[k + 1], indent) : key
          pairs.push(val === key ? key : `${key}: ${val}`)
        }
        return `({ ${pairs.join(", ")} })`
      }
      if (h === "cat") {
        return `[...${emitExpr(rest[0], indent)}, ${rest.slice(1).map(x => emitExpr(x, indent)).join(", ")}]`
      }
      if (h === "as") return `(${emitExpr(rest[0], indent)} as ${emitType(rest[1])})`
      if (h === "new") return `new ${rest[0].value}(${rest.slice(1).map(x => emitExpr(x, indent)).join(", ")})`
      if (h === "get") return `(${emitExpr(rest[0], indent)}).${rest[1].value}`
      // Method call shorthand: (.method target arg1 arg2)
      if (h && h.startsWith(".") && h.length > 1) {
        return `(${emitExpr(rest[0], indent)})${h}(${rest.slice(1).map(x => emitExpr(x, indent)).join(", ")})`
      }
      if (h === "if") return `((${emitExpr(rest[0], indent)}) ? (${emitExpr(rest[1], indent)}) : (${emitExpr(rest[2], indent)}))`
      if (h === "not") return `(!(${emitExpr(rest[0], indent)}))`
      if (h === "is") return `(${emitExpr(rest[0], indent)} instanceof ${rest[1].value})`

      // Binary operators
      const binOps = {
        "==": "===", "!=": "!==", "===": "===", "!==": "!==",
        "<": "<", "<=": "<=", ">": ">", ">=": ">=",
        "+": "+", "-": "-", "*": "*", "/": "/", "%": "%",
        "&&": "&&", "||": "||", "??": "??",
      }
      if (h && binOps[h]) {
        return `(${rest.map(x => emitExpr(x, indent)).join(` ${binOps[h]} `)})`
      }

      // Positional Enum.Variant call: (UploadStatus.Done "/files/a.png")
      if (h && h.includes(".")) {
        const [eName, vName] = h.split(".")
        if (enumVariants.has(eName) && enumVariants.get(eName).has(vName)) {
          const fNames = enumVariants.get(eName).get(vName)
          if (rest.length === 0) return `${eName}.${vName}()`
          if (rest.length === 1 && rest[0].kind === "map") return `${eName}.${vName}(${emitExpr(rest[0], indent)})`
          const pairs = rest.map((a, idx) => {
            const v = emitExpr(a, indent)
            const fn = fNames[idx] ?? `arg${idx}`
            return v === fn ? fn : `${fn}: ${v}`
          })
          return `${eName}.${vName}({ ${pairs.join(", ")} })`
        }
      }

      // Generic call: (fnName<T> arg1 arg2) or ((expr) arg1)
      const callee = emitExpr(node.items[0], indent)
      return `${callee}(${rest.map(x => emitExpr(x, indent)).join(", ")})`
    }
    return ""
  }

  return forms.map(f => emitStmt(f, 0, false)).join("\n\n") + "\n"
}
