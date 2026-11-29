// Deterministic transpiler: Vibe-TOON (brace-free, indentation-structured, tabular ML/TOON) -> Human VibeLang (.vibe)
// Built on top of Vibe-Micro expression helpers for positional errors/enums/try!/tryP.
import { transpileVibeMicro } from "./vibe-micro.mjs"

function countIndent(line) {
  let n = 0
  for (let i = 0; i < line.length; i++) {
    if (line[i] === " ") n++
    else if (line[i] === "\t") n += 2
    else break
  }
  return n
}

function splitTopLevelStr(str, sep) {
  const parts = []
  let dp = 0, db = 0, dc = 0, da = 0
  let inStr = null, esc = false
  let cur = ""
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (esc) { cur += ch; esc = false; continue }
    if (inStr) {
      cur += ch
      if (ch === "\\") esc = true
      else if (ch === inStr) inStr = null
      continue
    }
    if (ch === '"' || ch === "'" || ch === "`") { inStr = ch; cur += ch; continue }
    if (ch === "(") dp++
    else if (ch === ")") dp--
    else if (ch === "[") db++
    else if (ch === "]") db--
    else if (ch === "{") dc++
    else if (ch === "}") dc--
    else if (ch === "<") da++
    else if (ch === ">" && str[i - 1] !== "=") da = Math.max(0, da - 1)
    if (ch === sep && dp === 0 && db === 0 && dc === 0 && da === 0) {
      parts.push(cur.trim())
      cur = ""
    } else {
      cur += ch
    }
  }
  if (cur.trim()) parts.push(cur.trim())
  return parts
}

function parseTree(source) {
  // Groups lines into { indent, text, children } respecting multi-line brackets () [] {}
  const rawLines = source.replace(/\r\n/g, "\n").split("\n")
  // First join explicit multi-line bracket continuations
  const logical = []
  let buf = null
  let openDepth = 0

  function bracketDelta(s) {
    let d = 0, inStr = null, esc = false
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      if (esc) { esc = false; continue }
      if (inStr) {
        if (ch === "\\") esc = true
        else if (ch === inStr) inStr = null
        continue
      }
      if (ch === "/" && s[i + 1] === "/") break
      if (ch === '"' || ch === "'" || ch === "`") { inStr = ch; continue }
      if (ch === "(" || ch === "[" || ch === "{") d++
      else if (ch === ")" || ch === "]" || ch === "}") d--
    }
    return d
  }

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i]
    const trimmed = line.trim()
    if (buf !== null) {
      buf.text += "\n" + line
      openDepth += bracketDelta(line)
      if (openDepth <= 0) {
        logical.push(buf)
        buf = null
        openDepth = 0
      }
      continue
    }
    if (!trimmed || trimmed.startsWith("//")) continue
    const indent = countIndent(line)
    const d = bracketDelta(trimmed)
    if (d > 0) {
      buf = { indent, text: trimmed }
      openDepth = d
    } else {
      logical.push({ indent, text: trimmed })
    }
  }
  if (buf) logical.push(buf)

  // Build indent tree
  const root = { indent: -1, text: "", children: [] }
  const stack = [root]
  for (const item of logical) {
    const node = { indent: item.indent, text: item.text, children: [] }
    while (stack.length > 1 && stack[stack.length - 1].indent >= node.indent) {
      stack.pop()
    }
    stack[stack.length - 1].children.push(node)
    stack.push(node)
  }
  return root.children
}

function collectMutatedVars(nodes, mutated = new Set()) {
  for (const n of nodes) {
    const t = n.text
    for (const m of t.matchAll(/\b([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:\+\+|--|\+=|-=|\*=|\/=)/g)) {
      mutated.add(m[1])
    }
    // Also catch inline assignments inside `if ...: x = ...` or `if (...) x = ...` or `{ x = ... }` or callbacks
    for (const m of t.matchAll(/(?:[:{;)]\s*)([A-Za-z_$][A-Za-z0-9_$]*)\s*=(?![>=])/g)) {
      mutated.add(m[1])
    }
    collectMutatedVars(n.children, mutated)
  }
  return mutated
}

function collectAssignedCounts(nodes, counts = new Map()) {
  for (const n of nodes) {
    const t = n.text
    const m = t.match(/^(?:let\s+|const\s+|var\s+)?([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:\s*[^=]+)?\s*=(?![>=])/)
    if (m && !t.startsWith("type ") && !t.startsWith("provide ") && !t.startsWith("if ") && !t.startsWith("for ")) {
      counts.set(m[1], (counts.get(m[1]) || 0) + 1)
    }
    collectAssignedCounts(n.children, counts)
  }
  return counts
}

function isNonReturnStmt(text) {
  return /^(?:if\b|for\b|while\b|provide\b|unint\b|uninterruptible\b|restore\b|interruptible\b|return\b|throw\b|fail\b|yield\b|continue\b|break\b|const\b|let\b|var\b|err\b|error\b|svc\b|service\b|rec\b|schema\b|enum\b|data\b|type\b|def\b|pub\b|pure\b|gen\b|fn\b|ef\b|function\b|effect\s+function\b|module\b|import\b)/.test(text)
}

function isAssignmentExpr(text) {
  // Check top-level `=` (not `==`, `===`, `=>`, `!=`, `<=`, `>=`) or `++`/`--`
  if (/^[A-Za-z_$][A-Za-z0-9_$.]*\s*(\+\+|--|\+=|-=|\*=|\/=)/.test(text)) return true
  if (/^(?:\[[^\]]+\]|\{[^}]+\}|[A-Za-z_$][A-Za-z0-9_$]*(?:\s*:\s*[^=]+)?)\s*=(?![>=])/.test(text)) return true
  // Also mutating `.push(...)` shouldn't be implicitly returned
  if (/^[A-Za-z_$][A-Za-z0-9_$.]*\.push\s*\(/.test(text)) return true
  return false
}

export function transpileVibeToon(source) {
  const roots = parseTree(source)

  // Track errors & enum variants for match arm compilation
  const errorNames = new Set()
  const variantFields = new Map()

  function parseDeclHeader(text) {
    // err A(x:string) | B(y:number) | C
    if (/^err\s+/.test(text)) {
      const rest = text.replace(/^err\s+/, "")
      const items = splitTopLevelStr(rest, "|")
      return items.map(it => {
        const m = it.match(/^([A-Za-z_$][A-Za-z0-9_$]*)(?:\(([\s\S]*)\)|\{([\s\S]*)\})?$/)
        if (!m) return `err ${it}`
        errorNames.add(m[1])
        const body = (m[2] ?? m[3] ?? "").trim()
        return body ? `err ${m[1]}(${body})` : `err ${m[1]}`
      })
    }
    return null
  }

  // Pre-scan all error and enum declarations
  function prescan(nodes) {
    for (const n of nodes) {
      if (/^err\s+/.test(n.text)) {
        const rest = n.text.replace(/^err\s+/, "")
        for (const it of splitTopLevelStr(rest, "|")) {
          const m = it.match(/^([A-Za-z_$][A-Za-z0-9_$]*)/)
          if (m) errorNames.add(m[1])
        }
      } else if (/^enum\s+/.test(n.text)) {
        const m = n.text.match(/^enum\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:<[^>]+>)?\s*:?(.*)$/)
        if (m) {
          const inline = m[2].trim()
          const rawVariants = inline
            ? splitTopLevelStr(inline, "|")
            : n.children.flatMap(c => splitTopLevelStr(c.text, "|"))
          for (const v of rawVariants) {
            const vm = v.match(/^([A-Za-z_$][A-Za-z0-9_$]*)(?:\(([\s\S]*)\)|\{([\s\S]*)\})?$/)
            if (vm) {
              const body = (vm[2] ?? vm[3] ?? "").trim()
              const fields = body ? splitTopLevelStr(body.replace(/;/g, ","), ",").map(f => f.split(":")[0].replace(/^readonly\s+/, "").replace(/\?$/, "").trim()).filter(Boolean) : []
              variantFields.set(vm[1], fields)
            }
          }
        }
      }
      prescan(n.children)
    }
  }
  prescan(roots)

  function rewriteInlineExpr(expr) {
    // Support inline `scoped:` or `ef:` rarely needed; mainly rewrite `catch! (e) =>` / `catch e =>`
    // Allow `expr catch e => body` without parens around single arg `e`!
    // Wait: VibeLang requires `catch (e) => body` or `catch () => body`!
    let s = expr
    // `catch! e =>` -> `catch! (e) =>`
    s = s.replace(/\bcatch!\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=>/g, (_, v) => v === "_" ? "catch! () =>" : `catch! (${v}) =>`)
    s = s.replace(/\bcatch!\s+_\s*=>/g, "catch! () =>")
    // `catch e =>` -> `catch (e) =>` (avoid matching `catch (`)
    s = s.replace(/\bcatch\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=>/g, (_, v) => v === "_" ? "catch () =>" : `catch (${v}) =>`)
    s = s.replace(/\bcatch\s+_\s*=>/g, "catch () =>")
    // `ef (x) =>` stays for vibe-micro, also `ef x =>` -> `ef (x) =>`
    s = s.replace(/\bef\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=>/g, "ef ($1) =>")
    return s
  }

  function emitMatchArms(children, indent) {
    const pad = " ".repeat(indent)
    const lines = []
    for (const c of children) {
      // Arm can be `Pat => expr`, `Pat: expr`, or `Pat:` with children
      let pat, body
      const arrowM = c.text.match(/^([\s\S]*?)\s*=>\s*([\s\S]*)$/)
      // Careful: don't match `=>` inside RHS if pattern uses `:`!
      // Check if `:` appears before any `=>` at top level
      const colonIdx = findTopLevelToken(c.text, ":")
      const arrowIdx = findTopLevelToken(c.text, "=>")
      if (colonIdx >= 0 && (arrowIdx < 0 || colonIdx < arrowIdx)) {
        pat = c.text.slice(0, colonIdx).trim().replace(/^\|\s*/, "")
        const rest = c.text.slice(colonIdx + 1).trim()
        if (rest) {
          body = rewriteInlineExpr(rest)
        } else if (c.children.length > 0) {
          body = `do {\n${emitBlock(c.children, indent + 2, new Set(), true)}\n${pad}}`
        } else {
          body = "undefined"
        }
      } else if (arrowM) {
        pat = arrowM[1].trim().replace(/^\|\s*/, "")
        body = rewriteInlineExpr(arrowM[2].trim())
      } else {
        lines.push(`${pad}${rewriteInlineExpr(c.text)}`)
        continue
      }
      lines.push(`${pad}${pat} => ${body};`)
    }
    return lines.join("\n")
  }

  function findTopLevelToken(str, tok) {
    let dp = 0, db = 0, dc = 0, inStr = null, esc = false
    for (let i = 0; i <= str.length - tok.length; i++) {
      const ch = str[i]
      if (esc) { esc = false; continue }
      if (inStr) {
        if (ch === "\\") esc = true
        else if (ch === inStr) inStr = null
        continue
      }
      if (ch === '"' || ch === "'" || ch === "`") { inStr = ch; continue }
      if (ch === "(") dp++
      else if (ch === ")") dp--
      else if (ch === "[") db++
      else if (ch === "]") db--
      else if (ch === "{") dc++
      else if (ch === "}") dc--
      if (dp === 0 && db === 0 && dc === 0 && str.slice(i, i + tok.length) === tok) {
        return i
      }
    }
    return -1
  }

  function emitBlock(nodes, indent, outerDeclared, implicitReturn) {
    const pad = " ".repeat(indent)
    const declared = new Set(outerDeclared)
    const mutated = collectMutatedVars(nodes)
    const counts = collectAssignedCounts(nodes)
    const out = []

    for (let idx = 0; idx < nodes.length; idx++) {
      const n = nodes[idx]
      const isLast = idx === nodes.length - 1
      const wantReturn = implicitReturn && isLast
      const t = n.text

      // Top-level declarations allowed anywhere
      if (/^err\s+/.test(t)) {
        for (const line of parseDeclHeader(t)) out.push(`${pad}${line}`)
        continue
      }
      if (/^type\s+/.test(t) || /^import\s+/.test(t)) {
        out.push(`${pad}${t}`)
        continue
      }
      if (/^module\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*:?$/.test(t)) {
        const name = t.match(/^module\s+([A-Za-z_$][A-Za-z0-9_$]*)/)[1]
        // Emit children as raw TS/JS (support `pub fn` / `export function` + `@throws`)
        const modLines = []
        for (const ch of n.children) {
          emitModuleNode(ch, indent + 2, modLines)
        }
        out.push(`${pad}module ${name} {\n${modLines.join("\n")}\n${pad}}`)
        continue
      }
      if (/^rec\s+/.test(t)) {
        const m = t.match(/^rec\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*:?(.*)$/)
        const name = m[1]
        const inline = m[2].trim()
        const fields = inline
          ? splitTopLevelStr(inline.replace(/;/g, ","), ",")
          : n.children.map(c => c.text.replace(/;$/, "").trim())
        out.push(`${pad}rec ${name} { ${fields.join("; ")} }`)
        continue
      }
      if (/^enum\s+/.test(t)) {
        const m = t.match(/^enum\s+([A-Za-z_$][A-Za-z0-9_$]*)(<[^>]+>)?\s*:?(.*)$/)
        const name = m[1]
        const gen = m[2] ?? ""
        const inline = m[3].trim()
        const variants = inline
          ? splitTopLevelStr(inline, "|")
          : n.children.flatMap(c => splitTopLevelStr(c.text, "|"))
        out.push(`${pad}enum ${name}${gen} { ${variants.join("; ")} }`)
        continue
      }
      if (/^svc\s+/.test(t)) {
        const m = t.match(/^svc\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*:?(.*)$/)
        const name = m[1]
        const inline = m[2].trim()
        const members = inline
          ? splitTopLevelStr(inline, ";")
          : n.children.map(c => {
              const dm = c.text.match(/^default\s*[:=]\s*([\s\S]+)$/)
              if (dm) return `static readonly defaultValue = ${rewriteInlineExpr(dm[1])}`
              const km = c.text.match(/^key\s*[:=]\s*([\s\S]+)$/)
              if (km) return `static readonly key = ${km[1]}`
              const rm = c.text.match(/^ro\s+([\s\S]+)$/)
              if (rm) return `readonly ${rm[1]}`
              return c.text
            })
        out.push(`${pad}svc ${name} {\n${members.map(m => `${pad}  ${m}`).join("\n")}\n${pad}}`)
        continue
      }

      // Function declarations: pub / def / gen / pure
      const fnM = t.match(/^(pub|def|gen|pure)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([\s\S]*?)\)(?:\s*:\s*([^=:]+?))?(?:\s*=>\s*([\s\S]+)|\s*:)?$/)
      if (fnM) {
        const [, kind, name, params, retType, inlineBody] = fnM
        const headerKw =
          kind === "pub" ? "pub ef" :
          kind === "def" ? "ef" :
          kind === "gen" ? "ef*" : "fn"
        const retAnn = retType ? `: ${retType.trim()}` : ""
        // Extract parameter names so assignments inside don't redeclare them
        const paramNames = new Set(declared)
        for (const p of splitTopLevelStr(params, ",")) {
          const pm = p.match(/^([A-Za-z_$][A-Za-z0-9_$]*)/)
          if (pm) paramNames.add(pm[1])
        }
        if (inlineBody !== undefined) {
          const expr = rewriteInlineExpr(inlineBody.trim())
          const stmt = isNonReturnStmt(expr) ? expr : `return ${expr}`
          out.push(`${pad}${headerKw} ${name}(${params})${retAnn} { ${stmt} }`)
        } else {
          const allowRet = kind !== "gen"
          const bodyStr = emitBlock(n.children, indent + 2, paramNames, allowRet)
          out.push(`${pad}${headerKw} ${name}(${params})${retAnn} {\n${bodyStr}\n${pad}}`)
        }
        continue
      }

      // `provide <expr>:`
      if (/^provide\s+/.test(t) && t.endsWith(":")) {
        const target = rewriteInlineExpr(t.slice(8, -1).trim())
        const bodyStr = emitBlock(n.children, indent + 2, declared, wantReturn)
        out.push(`${pad}provide ${target} {\n${bodyStr}\n${pad}}`)
        continue
      }

      // `unint:` / `restore:` / `interruptible:`
      if (/^(unint|uninterruptible|restore|interruptible)\s*:$/.test(t)) {
        const kw = t.replace(/\s*:$/, "")
        const bodyStr = emitBlock(n.children, indent + 2, declared, false)
        out.push(`${pad}${kw} {\n${bodyStr}\n${pad}}`)
        continue
      }

      // `try scoped:` or `scoped:` (as statement or return)
      if (/^(try\s+)?scoped\s*:$/.test(t)) {
        const prefix = wantReturn ? "return " : ""
        const hasTry = t.startsWith("try")
        const bodyStr = emitBlock(n.children, indent + 2, declared, true)
        out.push(`${pad}${prefix}${hasTry ? "try " : ""}scoped(ef {\n${bodyStr}\n${pad}})`)
        continue
      }

      // `match <expr>:`
      if (/^match\s+/.test(t) && t.endsWith(":")) {
        const subj = rewriteInlineExpr(t.slice(6, -1).trim())
        const arms = emitMatchArms(n.children, indent + 2)
        const prefix = wantReturn ? "return " : ""
        out.push(`${pad}${prefix}match (${subj}) {\n${arms}\n${pad}}`)
        continue
      }

      // `<expr> catch! <errVar>:` -> fused catch effect + match OR block!
      const catchBlockM = t.match(/^([\s\S]+?)\s+catch(!?)\s+([A-Za-z_$][A-Za-z0-9_$]*|\(\))\s*:$/)
      if (catchBlockM && n.children.length > 0) {
        const [, lhs, bang, errVar] = catchBlockM
        const lhsFixed = rewriteInlineExpr(lhs.trim())
        const prefix = wantReturn ? "return " : ""
        const param = (errVar === "_" || errVar === "()") ? "()" : `(${errVar})`
        // Check if children look like match arms (each has top-level `:` or `=>` and doesn't start with statement keywords)
        const looksLikeMatch = bang === "!" && errVar !== "_" && errVar !== "()" && n.children.every(ch => {
          if (/^(if|for|fail|throw|return|const|let|provide|unint)\b/.test(ch.text)) return false
          return findTopLevelToken(ch.text, ":") > 0 || findTopLevelToken(ch.text, "=>") > 0
        })
        if (looksLikeMatch) {
          const arms = emitMatchArms(n.children, indent + 2)
          out.push(`${pad}${prefix}${lhsFixed} catch! ${param} => match (${errVar}) {\n${arms}\n${pad}}`)
        } else {
          const innerDecl = new Set(declared)
          if (errVar !== "_" && errVar !== "()") innerDecl.add(errVar)
          const bodyStr = emitBlock(n.children, indent + 2, innerDecl, true)
          out.push(`${pad}${prefix}${lhsFixed} catch${bang} ${param} => {\n${bodyStr}\n${pad}}`)
        }
        continue
      }

      // `for par(N) x in xs:` or `for par x in xs:`
      const forParM = t.match(/^for\s+par(?:\(([^)]+)\))?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+in\s+([\s\S]+?)\s*:$/)
      if (forParM) {
        const [, bound, v, iter] = forParM
        const innerDecl = new Set(declared); innerDecl.add(v)
        const bodyStr = emitBlock(n.children, indent + 2, innerDecl, false)
        const bStr = bound ? `(${bound})` : ""
        out.push(`${pad}for par${bStr} (const ${v} of ${rewriteInlineExpr(iter)}) {\n${bodyStr}\n${pad}}`)
        continue
      }

      // `for try x in xs:`
      const forTryM = t.match(/^for\s+try\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+in\s+([\s\S]+?)\s*:$/)
      if (forTryM) {
        const [, v, iter] = forTryM
        const innerDecl = new Set(declared); innerDecl.add(v)
        const bodyStr = emitBlock(n.children, indent + 2, innerDecl, false)
        out.push(`${pad}for try (const ${v} of ${rewriteInlineExpr(iter)}) {\n${bodyStr}\n${pad}}`)
        continue
      }

      // `for i in a..b:` (inclusive range) or `for x in xs:`
      const forRangeM = t.match(/^for\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+in\s+([^.]+)\.\.(.+?)\s*:$/)
      if (forRangeM) {
        const [, v, lo, hi] = forRangeM
        const innerDecl = new Set(declared); innerDecl.add(v)
        const bodyStr = emitBlock(n.children, indent + 2, innerDecl, false)
        out.push(`${pad}for (let ${v} = ${lo.trim()}; ${v} <= ${hi.trim()}; ${v}++) {\n${bodyStr}\n${pad}}`)
        continue
      }
      const forInM = t.match(/^for\s+([A-Za-z_$][A-Za-z0-9_$]*)\s+in\s+([\s\S]+?)\s*:$/)
      if (forInM) {
        const [, v, iter] = forInM
        const innerDecl = new Set(declared); innerDecl.add(v)
        const bodyStr = emitBlock(n.children, indent + 2, innerDecl, false)
        out.push(`${pad}for (const ${v} of ${rewriteInlineExpr(iter)}) {\n${bodyStr}\n${pad}}`)
        continue
      }

      // `if cond: singleStmt` or `if cond:` + block
      const ifInlineM = t.match(/^if\s+([\s\S]+?)\s*:\s*([\s\S]+)$/)
      if (ifInlineM && n.children.length === 0) {
        const cond = rewriteInlineExpr(ifInlineM[1].trim())
        const body = rewriteInlineExpr(ifInlineM[2].trim())
        const condWrapped = cond.startsWith("(") && cond.endsWith(")") ? cond : `(${cond})`
        out.push(`${pad}if ${condWrapped} ${body}`)
        continue
      }
      const ifBlockM = t.match(/^if\s+([\s\S]+?)\s*:$/)
      if (ifBlockM) {
        const cond = rewriteInlineExpr(ifBlockM[1].trim())
        const condWrapped = cond.startsWith("(") && cond.endsWith(")") ? cond : `(${cond})`
        const bodyStr = emitBlock(n.children, indent + 2, declared, false)
        out.push(`${pad}if ${condWrapped} {\n${bodyStr}\n${pad}}`)
        continue
      }
      if (/^else\s*:$/.test(t)) {
        const bodyStr = emitBlock(n.children, indent + 2, declared, false)
        out.push(`${pad}else {\n${bodyStr}\n${pad}}`)
        continue
      }

      // Assignment to an indented block: `x = ef:`, `x = scoped:`, `x = Layer.effect(S, ef):`, `x = ensuring(ef):`
      const assignEfM = t.match(/^(?:(const|let)\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(ef|scoped)\s*:$/)
      if (assignEfM && n.children.length > 0) {
        const [, explKw, vName, blkKind] = assignEfM
        const bodyStr = emitBlock(n.children, indent + 2, declared, true)
        const rhs = blkKind === "scoped" ? `scoped(ef {\n${bodyStr}\n${pad}})` : `ef {\n${bodyStr}\n${pad}}`
        if (!declared.has(vName)) {
          declared.add(vName)
          const kw = explKw ?? ((mutated.has(vName) || (counts.get(vName) || 0) > 1) ? "let" : "const")
          out.push(`${pad}${kw} ${vName} = ${rhs}`)
        } else {
          out.push(`${pad}${vName} = ${rhs}`)
        }
        continue
      }

      // `x = (ef:` ... `) catch ...` or `x = Layer.effect(Name):`
      const layerEfM = t.match(/^(?:(const|let)\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*Layer\.effect\(([^)]+)\)\s*:$/)
      if (layerEfM && n.children.length > 0) {
        const [, explKw, vName, svcName] = layerEfM
        const bodyStr = emitBlock(n.children, indent + 2, declared, true)
        declared.add(vName)
        const kw = explKw ?? "const"
        out.push(`${pad}${kw} ${vName} = Layer.effect(${svcName.trim()}, ef {\n${bodyStr}\n${pad}})`)
        continue
      }

      // `x = match expr:`
      const assignMatchM = t.match(/^(?:(const|let)\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*match\s+([\s\S]+?)\s*:$/)
      if (assignMatchM && n.children.length > 0) {
        const [, explKw, vName, subj] = assignMatchM
        const arms = emitMatchArms(n.children, indent + 2)
        if (!declared.has(vName)) {
          declared.add(vName)
          const kw = explKw ?? ((mutated.has(vName) || (counts.get(vName) || 0) > 1) ? "let" : "const")
          out.push(`${pad}${kw} ${vName} = match (${rewriteInlineExpr(subj)}) {\n${arms}\n${pad}}`)
        } else {
          out.push(`${pad}${vName} = match (${rewriteInlineExpr(subj)}) {\n${arms}\n${pad}}`)
        }
        continue
      }

      // `x = expr catch! e:`
      const assignCatchM = t.match(/^(?:(const|let)\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([\s\S]+?)\s+catch(!?)\s+([A-Za-z_$][A-Za-z0-9_$]*|\(\))\s*:$/)
      if (assignCatchM && n.children.length > 0) {
        const [, explKw, vName, lhs, bang, errVar] = assignCatchM
        const param = (errVar === "_" || errVar === "()") ? "()" : `(${errVar})`
        const looksLikeMatch = bang === "!" && errVar !== "_" && errVar !== "()" && n.children.every(ch => {
          if (/^(if|for|fail|throw|return|const|let|provide|unint)\b/.test(ch.text)) return false
          return findTopLevelToken(ch.text, ":") > 0 || findTopLevelToken(ch.text, "=>") > 0
        })
        let rhs
        if (looksLikeMatch) {
          const arms = emitMatchArms(n.children, indent + 2)
          rhs = `${rewriteInlineExpr(lhs)} catch! ${param} => match (${errVar}) {\n${arms}\n${pad}}`
        } else {
          const innerDecl = new Set(declared)
          if (errVar !== "_" && errVar !== "()") innerDecl.add(errVar)
          const bodyStr = emitBlock(n.children, indent + 2, innerDecl, true)
          rhs = `${rewriteInlineExpr(lhs)} catch${bang} ${param} => {\n${bodyStr}\n${pad}}`
        }
        if (!declared.has(vName)) {
          declared.add(vName)
          const kw = explKw ?? ((mutated.has(vName) || (counts.get(vName) || 0) > 1) ? "let" : "const")
          out.push(`${pad}${kw} ${vName} = ${rhs}`)
        } else {
          out.push(`${pad}${vName} = ${rhs}`)
        }
        continue
      }

      // Destructuring assignment `[a, b] = expr`
      const destrM = t.match(/^(?:(const|let)\s+)?(\[[^\]]+\]|\{[^}]+\})\s*=\s*([\s\S]+)$/)
      if (destrM) {
        const [, explKw, pat, rhs] = destrM
        const kw = explKw ?? "const"
        for (const id of pat.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)) declared.add(id[0])
        out.push(`${pad}${kw} ${pat} = ${rewriteInlineExpr(rhs)}`)
        continue
      }

      // Simple variable declaration or reassignment: `x[: Type] = expr`
      const varM = t.match(/^(?:(const|let)\s+)?([A-Za-z_$][A-Za-z0-9_$]*)(\s*:\s*[^=]+)?\s*=(?![>=])\s*([\s\S]+)$/)
      if (varM && !isNonReturnStmt(t.replace(/^(const|let)\s+/, ""))) {
        const [, explKw, vName, typeAnn, rhs] = varM
        const fixedRhs = rewriteInlineExpr(rhs)
        if (!declared.has(vName) || explKw) {
          declared.add(vName)
          const kw = explKw ?? ((mutated.has(vName) || (counts.get(vName) || 0) > 1) ? "let" : "const")
          out.push(`${pad}${kw} ${vName}${typeAnn ?? ""} = ${fixedRhs}`)
        } else {
          out.push(`${pad}${vName} = ${fixedRhs}`)
        }
        continue
      }

      // Plain expression or statement
      const fixed = rewriteInlineExpr(t)
      if (wantReturn && !isNonReturnStmt(fixed) && !isAssignmentExpr(fixed)) {
        out.push(`${pad}return ${fixed}`)
      } else {
        out.push(`${pad}${fixed}`)
      }
    }
    return out.join("\n")
  }

  function emitModuleNode(n, indent, out) {
    const pad = " ".repeat(indent)
    const t = n.text
    if (t.startsWith("@throws")) {
      out.push(`${pad}/** ${t} */`)
      return
    }
    const fnM = t.match(/^(pub\s+)?(?:fn|pure|function)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(([\s\S]*?)\)(?:\s*:\s*([^:]+))?\s*:?$/)
    if (fnM) {
      const [, pub, name, params, ret] = fnM
      const bodyLines = []
      const declared = new Set()
      for (const p of splitTopLevelStr(params, ",")) {
        const pm = p.match(/^([A-Za-z_$][A-Za-z0-9_$]*)/)
        if (pm) declared.add(pm[1])
      }
      const bodyStr = emitBlock(n.children, indent + 2, declared, true)
      out.push(`${pad}${pub ? "export " : ""}function ${name}(${params})${ret ? `: ${ret.trim()}` : ""} {\n${bodyStr}\n${pad}}`)
      return
    }
    out.push(`${pad}${t}`)
  }

  const microCode = emitBlock(roots, 0, new Set(), false)
  return transpileVibeMicro(microCode)
}
