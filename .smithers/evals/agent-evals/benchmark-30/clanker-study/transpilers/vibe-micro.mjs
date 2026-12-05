// Deterministic transpiler: Vibe-Micro -> Human VibeLang (.vibe)
// Preserves TypeScript/Vibe expressions while eliminating high-token ceremony.

function tokenize(src) {
  const tokens = []
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]
    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      let j = i + 1
      while (j < n && (src[j] === " " || src[j] === "\t" || src[j] === "\r" || src[j] === "\n")) j++
      tokens.push({ type: "ws", value: src.slice(i, j), start: i, end: j })
      i = j
      continue
    }
    // Line comment
    if (ch === "/" && src[i + 1] === "/") {
      let j = i + 2
      while (j < n && src[j] !== "\n") j++
      tokens.push({ type: "comment", value: src.slice(i, j), start: i, end: j })
      i = j
      continue
    }
    // Block comment
    if (ch === "/" && src[i + 1] === "*") {
      let j = i + 2
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) j++
      j = Math.min(n, j + 2)
      tokens.push({ type: "comment", value: src.slice(i, j), start: i, end: j })
      i = j
      continue
    }
    // Strings
    if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < n && src[j] !== ch) {
        if (src[j] === "\\") j++
        j++
      }
      j = Math.min(n, j + 1)
      tokens.push({ type: "str", value: src.slice(i, j), start: i, end: j })
      i = j
      continue
    }
    // Template literals (handles nested ${...})
    if (ch === "`") {
      let j = i + 1
      let depth = 0
      while (j < n) {
        if (src[j] === "\\") { j += 2; continue }
        if (src[j] === "$" && src[j + 1] === "{") { depth++; j += 2; continue }
        if (depth > 0 && src[j] === "{") { depth++; j++; continue }
        if (depth > 0 && src[j] === "}") { depth--; j++; continue }
        if (depth === 0 && src[j] === "`") { j++; break }
        j++
      }
      tokens.push({ type: "tpl", value: src.slice(i, j), start: i, end: j })
      i = j
      continue
    }
    // Regex literal heuristic: `/` after operator/keyword/start
    if (ch === "/") {
      let prev = null
      for (let k = tokens.length - 1; k >= 0; k--) {
        if (tokens[k].type !== "ws" && tokens[k].type !== "comment") { prev = tokens[k]; break }
      }
      const allowRegex = !prev ||
        ["(", "[", "{", ",", ";", ":", "=", "!", "?", "&&", "||", "=>", "return", "throw", "fail"].includes(prev.value)
      if (allowRegex) {
        let j = i + 1
        let inClass = false
        let valid = false
        while (j < n && src[j] !== "\n") {
          if (src[j] === "\\") { j += 2; continue }
          if (src[j] === "[") inClass = true
          else if (src[j] === "]") inClass = false
          else if (src[j] === "/" && !inClass) {
            j++
            while (j < n && /[a-z]/i.test(src[j])) j++
            valid = true
            break
          }
          j++
        }
        if (valid) {
          tokens.push({ type: "regex", value: src.slice(i, j), start: i, end: j })
          i = j
          continue
        }
      }
    }
    // Multi-char operators
    const three = src.slice(i, i + 3)
    if (three === "===" || three === "!==" || three === "..." || three === ">>>") {
      tokens.push({ type: "punct", value: three, start: i, end: i + 3 })
      i += 3
      continue
    }
    const two = src.slice(i, i + 2)
    if (["=>", "==", "!=", "<=", ">=", "&&", "||", "??", "|>", "++", "--", "+=", "-=", "*=", "/=", "?.", "::"].includes(two)) {
      tokens.push({ type: "punct", value: two, start: i, end: i + 2 })
      i += 2
      continue
    }
    // Identifiers / numbers
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++
      tokens.push({ type: "id", value: src.slice(i, j), start: i, end: j })
      i = j
      continue
    }
    if (/[0-9]/.test(ch)) {
      let j = i + 1
      while (j < n && /[0-9_n.eE]/.test(src[j])) j++
      tokens.push({ type: "num", value: src.slice(i, j), start: i, end: j })
      i = j
      continue
    }
    tokens.push({ type: "punct", value: ch, start: i, end: i + 1 })
    i++
  }
  return tokens
}

function nextSig(tokens, idx) {
  let k = idx
  while (k < tokens.length && (tokens[k].type === "ws" || tokens[k].type === "comment")) k++
  return k < tokens.length ? k : -1
}

function findMatching(tokens, openIdx, openCh, closeCh) {
  let depth = 0
  for (let i = openIdx; i < tokens.length; i++) {
    if (tokens[i].type === "punct") {
      if (tokens[i].value === openCh) depth++
      else if (tokens[i].value === closeCh) {
        depth--
        if (depth === 0) return i
      }
    }
  }
  throw new Error(`vibe-micro: unmatched '${openCh}' at offset ${tokens[openIdx]?.start}`)
}

function sliceRaw(src, tokens, startIdx, endIdx) {
  if (startIdx > endIdx) return ""
  return src.slice(tokens[startIdx].start, tokens[endIdx].end)
}

function splitTopLevel(src, tokens, startIdx, endIdx, sep) {
  const parts = []
  let depthP = 0, depthB = 0, depthC = 0, depthA = 0
  let curStart = startIdx
  for (let i = startIdx; i <= endIdx; i++) {
    const t = tokens[i]
    if (t.type === "punct") {
      if (t.value === "(") depthP++
      else if (t.value === ")") depthP--
      else if (t.value === "[") depthB++
      else if (t.value === "]") depthB--
      else if (t.value === "{") depthC++
      else if (t.value === "}") depthC--
      else if (t.value === "<") depthA++
      else if (t.value === ">") depthA = Math.max(0, depthA - 1)
      else if (t.value === sep && depthP === 0 && depthB === 0 && depthC === 0 && depthA === 0) {
        parts.push({ start: curStart, end: i - 1 })
        curStart = i + 1
      }
    }
  }
  if (curStart <= endIdx) parts.push({ start: curStart, end: endIdx })
  return parts.filter(p => sliceRaw(src, tokens, p.start, p.end).trim().length > 0)
}

function parseFieldList(text) {
  // Parses "id: string, count: number" or "id: string; count: number"
  const toks = tokenize(text)
  if (!toks.length) return []
  const parts = []
  let depthP = 0, depthB = 0, depthC = 0, depthA = 0
  let curStart = 0
  for (let i = 0; i < toks.length; i++) {
    const v = toks[i].value
    if (toks[i].type === "punct") {
      if (v === "(") depthP++
      else if (v === ")") depthP--
      else if (v === "[") depthB++
      else if (v === "]") depthB--
      else if (v === "{") depthC++
      else if (v === "}") depthC--
      else if (v === "<") depthA++
      else if (v === ">") depthA = Math.max(0, depthA - 1)
      else if ((v === "," || v === ";") && depthP === 0 && depthB === 0 && depthC === 0 && depthA === 0) {
        parts.push(text.slice(toks[curStart].start, toks[i].start).trim())
        curStart = i + 1
      }
    }
  }
  if (curStart < toks.length) parts.push(text.slice(toks[curStart].start).trim())
  const fields = []
  for (const p of parts) {
    if (!p) continue
    const m = p.match(/^(?:readonly\s+)?([A-Za-z_$][A-Za-z0-9_$]*)(\??)\s*:\s*([\s\S]+)$/)
    if (m) fields.push({ name: m[1], opt: m[2], type: m[3].trim() })
  }
  return fields
}

function expandFieldTypes(t) {
  // Keep full types untouched; no cryptic rewriting needed unless aliases used
  return t
}

export function transpileVibeMicro(source) {
  // Pass 1: collect error and enum field schemas
  const errorFields = new Map() // Name -> [fieldNames]
  const enumVariants = new Map() // EnumName -> Map(VariantName -> [fieldNames])
  const allVariantNames = new Map() // VariantName -> [fieldNames]

  function collectSchemas(src) {
    const tokens = tokenize(src)
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i]
      if (t.type !== "id") continue
      if (t.value === "err" || t.value === "error") {
        const nameIdx = nextSig(tokens, i + 1)
        if (nameIdx < 0 || tokens[nameIdx].type !== "id") continue
        const name = tokens[nameIdx].value
        const nextIdx = nextSig(tokens, nameIdx + 1)
        if (nextIdx >= 0 && tokens[nextIdx].value === "(") {
          const closeIdx = findMatching(tokens, nextIdx, "(", ")")
          const inner = sliceRaw(src, tokens, nextIdx + 1, closeIdx - 1)
          const fields = parseFieldList(inner)
          errorFields.set(name, fields.map(f => f.name))
          i = closeIdx
        } else if (nextIdx >= 0 && tokens[nextIdx].value === "{") {
          const closeIdx = findMatching(tokens, nextIdx, "{", "}")
          const inner = sliceRaw(src, tokens, nextIdx + 1, closeIdx - 1)
          const fields = parseFieldList(inner.replace(/\n/g, ";"))
          errorFields.set(name, fields.map(f => f.name))
          i = closeIdx
        } else {
          errorFields.set(name, [])
        }
      } else if (t.value === "enum" || t.value === "data") {
        const nameIdx = nextSig(tokens, i + 1)
        if (nameIdx < 0 || tokens[nameIdx].type !== "id") continue
        const name = tokens[nameIdx].value
        let braceIdx = nextSig(tokens, nameIdx + 1)
        if (braceIdx >= 0 && tokens[braceIdx].value === "<") {
          braceIdx = findMatching(tokens, braceIdx, "<", ">")
          braceIdx = nextSig(tokens, braceIdx + 1)
        }
        if (braceIdx < 0 || tokens[braceIdx].value !== "{") continue
        const closeIdx = findMatching(tokens, braceIdx, "{", "}")
        const vMap = new Map()
        let j = braceIdx + 1
        while (j < closeIdx) {
          const tj = tokens[j]
          if (tj.type === "id") {
            const vName = tj.value
            const after = nextSig(tokens, j + 1)
            if (after >= 0 && after < closeIdx && (tokens[after].value === "(" || tokens[after].value === "{")) {
              const openCh = tokens[after].value
              const closeCh = openCh === "(" ? ")" : "}"
              const vClose = findMatching(tokens, after, openCh, closeCh)
              const inner = sliceRaw(src, tokens, after + 1, vClose - 1)
              const fields = parseFieldList(inner.replace(/\n/g, ";"))
              const fNames = fields.map(f => f.name)
              vMap.set(vName, fNames)
              allVariantNames.set(vName, fNames)
              j = vClose + 1
              continue
            } else {
              vMap.set(vName, [])
              allVariantNames.set(vName, [])
            }
          }
          j++
        }
        enumVariants.set(name, vMap)
        i = closeIdx
      }
    }
  }

  collectSchemas(source)

  function transformRange(src, startOffset = 0, endOffset = src.length) {
    const sub = src.slice(startOffset, endOffset)
    const tokens = tokenize(sub)
    let out = ""
    let i = 0
    while (i < tokens.length) {
      const t = tokens[i]
      if (t.type === "ws" || t.type === "comment" || t.type === "str" || t.type === "tpl" || t.type === "regex" || t.type === "num") {
        out += t.value
        i++
        continue
      }

      // Skip inside `module Name { ... }` unchanged
      if (t.type === "id" && t.value === "module") {
        const nIdx = nextSig(tokens, i + 1)
        const bIdx = nIdx >= 0 ? nextSig(tokens, nIdx + 1) : -1
        if (bIdx >= 0 && tokens[bIdx].value === "{") {
          const cIdx = findMatching(tokens, bIdx, "{", "}")
          out += sliceRaw(sub, tokens, i, cIdx)
          i = cIdx + 1
          continue
        }
      }

      // pub -> export
      if (t.type === "id" && t.value === "pub") {
        const nIdx = nextSig(tokens, i + 1)
        if (nIdx >= 0 && tokens[nIdx].type === "id" && ["ef", "fn", "err", "svc", "rec", "enum", "effect", "function", "const", "type", "error", "service", "schema", "data"].includes(tokens[nIdx].value)) {
          out += "export"
          i++
          continue
        }
      }

      // ef* / ef / fn
      if (t.type === "id" && t.value === "ef") {
        const nIdx = nextSig(tokens, i + 1)
        if (nIdx >= 0 && tokens[nIdx].value === "*") {
          out += "effect function*"
          i = nIdx + 1
          continue
        }
        if (nIdx >= 0 && tokens[nIdx].type === "id") {
          // Check if inside object literal method or top-level function?
          // If followed by `name(` -> check previous non-ws token: if `{` or `,` and inside object literal it could be `effect name(`.
          // Safest: at statement start or after `export` -> `effect function`; after `{` or `,` in object literal -> `effect`.
          // Actually in VibeLang: inside object literal, `effect find(id) {` works; outside, `effect function find(id) {` is required.
          let prevSig = null
          for (let k = i - 1; k >= 0; k--) {
            if (tokens[k].type !== "ws" && tokens[k].type !== "comment") { prevSig = tokens[k]; break }
          }
          const isObjMethod = prevSig && (prevSig.value === "," || (prevSig.value === "{" && (() => {
            // Look before `{` to see if it's `(`, `=`, `:`, `return`
            let p2 = null
            for (let k = i - 2; k >= 0; k--) {
              if (tokens[k].type !== "ws" && tokens[k].type !== "comment") { p2 = tokens[k]; break }
            }
            return p2 && ["(", "=", ":", ","].includes(p2.value)
          })()))
          out += isObjMethod ? "effect" : "effect function"
          i++
          continue
        }
        // `ef (` or `ef {`
        out += "effect"
        i++
        continue
      }

      if (t.type === "id" && t.value === "fn") {
        const nIdx = nextSig(tokens, i + 1)
        if (nIdx >= 0 && tokens[nIdx].type === "id") {
          out += "function"
          i++
          continue
        }
      }

      // svc -> service
      if (t.type === "id" && t.value === "svc") {
        const nIdx = nextSig(tokens, i + 1)
        if (nIdx >= 0 && tokens[nIdx].type === "id") {
          out += "service"
          i++
          continue
        }
      }

      // unint -> uninterruptible
      if (t.type === "id" && t.value === "unint") {
        const nIdx = nextSig(tokens, i + 1)
        if (nIdx >= 0 && tokens[nIdx].value === "{") {
          out += "uninterruptible"
          i++
          continue
        }
      }

      // for par -> for concurrent
      if (t.type === "id" && t.value === "for") {
        const nIdx = nextSig(tokens, i + 1)
        if (nIdx >= 0 && tokens[nIdx].type === "id" && tokens[nIdx].value === "par") {
          out += "for concurrent"
          i = nIdx + 1
          continue
        }
      }

      // err Name(f1: T1, f2: T2) -> error Name { f1: T1; f2: T2 }
      if (t.type === "id" && t.value === "err") {
        const nIdx = nextSig(tokens, i + 1)
        if (nIdx >= 0 && tokens[nIdx].type === "id") {
          const name = tokens[nIdx].value
          const aIdx = nextSig(tokens, nIdx + 1)
          if (aIdx >= 0 && tokens[aIdx].value === "(") {
            const cIdx = findMatching(tokens, aIdx, "(", ")")
            const inner = sliceRaw(sub, tokens, aIdx + 1, cIdx - 1)
            const fields = parseFieldList(inner)
            const body = fields.map(f => `${f.name}${f.opt}: ${expandFieldTypes(f.type)}`).join("; ")
            out += body ? `error ${name} { ${body} }` : `error ${name}`
            i = cIdx + 1
            continue
          }
          out += `error ${name}`
          i = nIdx + 1
          continue
        }
      }

      // rec Name { ... } -> schema Name { readonly ... }
      if (t.type === "id" && t.value === "rec") {
        const nIdx = nextSig(tokens, i + 1)
        const bIdx = nIdx >= 0 ? nextSig(tokens, nIdx + 1) : -1
        if (nIdx >= 0 && tokens[nIdx].type === "id" && bIdx >= 0 && (tokens[bIdx].value === "{" || tokens[bIdx].value === "(")) {
          const openCh = tokens[bIdx].value
          const closeCh = openCh === "{" ? "}" : ")"
          const cIdx = findMatching(tokens, bIdx, openCh, closeCh)
          const inner = sliceRaw(sub, tokens, bIdx + 1, cIdx - 1)
          const fields = parseFieldList(inner.replace(/\n/g, ";"))
          const body = fields.map(f => `readonly ${f.name}${f.opt}: ${f.type}`).join("; ")
          out += `schema ${tokens[nIdx].value} { ${body} }`
          i = cIdx + 1
          continue
        }
      }

      // enum Name { A; B(x: T) } -> data Name { A; B { x: T } }
      if (t.type === "id" && t.value === "enum") {
        const nIdx = nextSig(tokens, i + 1)
        let bIdx = nIdx >= 0 ? nextSig(tokens, nIdx + 1) : -1
        let generics = ""
        if (bIdx >= 0 && tokens[bIdx].value === "<") {
          const gClose = findMatching(tokens, bIdx, "<", ">")
          generics = sliceRaw(sub, tokens, bIdx, gClose)
          bIdx = nextSig(tokens, gClose + 1)
        }
        if (nIdx >= 0 && tokens[nIdx].type === "id" && bIdx >= 0 && tokens[bIdx].value === "{") {
          const cIdx = findMatching(tokens, bIdx, "{", "}")
          const variants = []
          let j = bIdx + 1
          while (j < cIdx) {
            if (tokens[j].type === "id") {
              const vName = tokens[j].value
              const after = nextSig(tokens, j + 1)
              if (after >= 0 && after < cIdx && (tokens[after].value === "(" || tokens[after].value === "{")) {
                const openCh = tokens[after].value
                const closeCh = openCh === "(" ? ")" : "}"
                const vClose = findMatching(tokens, after, openCh, closeCh)
                const inner = sliceRaw(sub, tokens, after + 1, vClose - 1)
                const fields = parseFieldList(inner.replace(/\n/g, ";"))
                const fStr = fields.map(f => `${f.name}${f.opt}: ${f.type}`).join("; ")
                variants.push(fStr ? `${vName} { ${fStr} }` : vName)
                j = vClose + 1
                continue
              } else {
                variants.push(vName)
              }
            }
            j++
          }
          out += `data ${tokens[nIdx].value}${generics} {\n  ${variants.join("\n  ")}\n}`
          i = cIdx + 1
          continue
        }
      }

      // fail Name(a, b) -> throw new Name({ f1: a, f2: b }) ; fail e -> throw e
      // Guard against parameter/variable named `fail` (e.g. `fail: boolean`, `if (fail)`, `obj.fail`)
      if (t.type === "id" && t.value === "fail") {
        let prevSig = null
        for (let k = i - 1; k >= 0; k--) {
          if (tokens[k].type !== "ws" && tokens[k].type !== "comment") { prevSig = tokens[k]; break }
        }
        const nIdx = nextSig(tokens, i + 1)
        const nextTok = nIdx >= 0 ? tokens[nIdx] : null
        const sameLine = nextTok && !sub.slice(t.end, nextTok.start).includes("\n")
        const isVarUse =
          (prevSig && (prevSig.value === "." || prevSig.value === "const" || prevSig.value === "let" || prevSig.value === "var")) ||
          !sameLine ||
          !nextTok ||
          [":", ",", ")", "]", "}", ";", "=", "==", "===", "!=", "!==", "?", "&&", "||", "."].includes(nextTok.value)
        if (!isVarUse) {
          if (nextTok.type === "id" && errorFields.has(nextTok.value)) {
            const errName = nextTok.value
            const pIdx = nextSig(tokens, nIdx + 1)
            if (pIdx >= 0 && tokens[pIdx].value === "(") {
              const cIdx = findMatching(tokens, pIdx, "(", ")")
              const argParts = splitTopLevel(sub, tokens, pIdx + 1, cIdx - 1, ",")
              const fNames = errorFields.get(errName)
              const firstArg = argParts.length === 1 ? sliceRaw(sub, tokens, argParts[0].start, argParts[0].end).trim() : ""
              if (argParts.length === 0) {
                out += `throw new ${errName}()`
              } else if (argParts.length === 1 && firstArg.startsWith("{")) {
                out += `throw new ${errName}(${transformRange(sub, tokens[argParts[0].start].start, tokens[argParts[0].end].end)})`
              } else {
                const pairs = argParts.map((ap, idx) => {
                  const val = transformRange(sub, tokens[ap.start].start, tokens[ap.end].end).trim()
                  const fn = fNames[idx] ?? `arg${idx}`
                  return val === fn ? fn : `${fn}: ${val}`
                })
                out += `throw new ${errName}({ ${pairs.join(", ")} })`
              }
              i = cIdx + 1
              continue
            }
          }
          out += "throw"
          i++
          continue
        }
      }

      // catch! -> catch effect
      if (t.type === "id" && t.value === "catch") {
        const nIdx = nextSig(tokens, i + 1)
        if (nIdx >= 0 && tokens[nIdx].value === "!") {
          out += "catch effect"
          i = nIdx + 1
          continue
        }
      }

      // try!(thunk, catchFn) -> Effect.try({ try: thunk, catch: catchFn })
      // tryP(thunk, catchFn) -> tryPromise({ try: thunk, catch: catchFn })
      if (t.type === "id" && (t.value === "try" || t.value === "tryP")) {
        const isTryBang = t.value === "try" && tokens[i + 1]?.value === "!"
        const isTryP = t.value === "tryP"
        if (isTryBang || isTryP) {
          const pIdx = nextSig(tokens, isTryBang ? i + 2 : i + 1)
          if (pIdx >= 0 && tokens[pIdx].value === "(") {
            const cIdx = findMatching(tokens, pIdx, "(", ")")
            const args = splitTopLevel(sub, tokens, pIdx + 1, cIdx - 1, ",")
            const fnName = isTryBang ? "Effect.try" : "tryPromise"
            if (args.length === 2) {
              const a0 = transformRange(sub, tokens[args[0].start].start, tokens[args[0].end].end).trim()
              const a1 = transformRange(sub, tokens[args[1].start].start, tokens[args[1].end].end).trim()
              out += `${fnName}({ try: ${a0}, catch: ${a1} })`
              i = cIdx + 1
              continue
            } else if (args.length === 1) {
              const a0 = transformRange(sub, tokens[args[0].start].start, tokens[args[0].end].end).trim()
              out += `${fnName}(${a0})`
              i = cIdx + 1
              continue
            }
          }
        }
      }

      // Positional Enum.Variant(a, b) -> Enum.Variant({ f1: a, f2: b })
      if (t.type === "id" && enumVariants.has(t.value)) {
        const dotIdx = nextSig(tokens, i + 1)
        const vIdx = dotIdx >= 0 && tokens[dotIdx].value === "." ? nextSig(tokens, dotIdx + 1) : -1
        const pIdx = vIdx >= 0 && tokens[vIdx].type === "id" ? nextSig(tokens, vIdx + 1) : -1
        if (pIdx >= 0 && tokens[pIdx].value === "(") {
          const vMap = enumVariants.get(t.value)
          const vName = tokens[vIdx].value
          if (vMap.has(vName)) {
            const cIdx = findMatching(tokens, pIdx, "(", ")")
            const argParts = splitTopLevel(sub, tokens, pIdx + 1, cIdx - 1, ",")
            const fNames = vMap.get(vName)
            const firstArg = argParts.length === 1 ? sliceRaw(sub, tokens, argParts[0].start, argParts[0].end).trim() : ""
            if (argParts.length === 0) {
              out += `${t.value}.${vName}()`
            } else if (argParts.length === 1 && firstArg.startsWith("{")) {
              out += `${t.value}.${vName}(${transformRange(sub, tokens[argParts[0].start].start, tokens[argParts[0].end].end)})`
            } else {
              const pairs = argParts.map((ap, idx) => {
                const val = transformRange(sub, tokens[ap.start].start, tokens[ap.end].end).trim()
                const fn = fNames[idx] ?? `arg${idx}`
                return val === fn ? fn : `${fn}: ${val}`
              })
              out += `${t.value}.${vName}({ ${pairs.join(", ")} })`
            }
            i = cIdx + 1
            continue
          }
        }
      }

      // Compact match: `match expr { Arm => body; ... }` (if body does NOT use `when `)
      if (t.type === "id" && t.value === "match") {
        // Find opening `{` of match arms (subject can be `(expr)` or bare `expr`)
        let subjStart = nextSig(tokens, i + 1)
        if (subjStart < 0) { out += t.value; i++; continue }
        let braceIdx = -1
        if (tokens[subjStart].value === "(") {
          const closeSubj = findMatching(tokens, subjStart, "(", ")")
          braceIdx = nextSig(tokens, closeSubj + 1)
        } else {
          // Scan until `{` at depth 0
          let dp = 0, db = 0
          for (let k = subjStart; k < tokens.length; k++) {
            if (tokens[k].value === "(") dp++
            else if (tokens[k].value === ")") dp--
            else if (tokens[k].value === "[") db++
            else if (tokens[k].value === "]") db--
            else if (tokens[k].value === "{" && dp === 0 && db === 0) { braceIdx = k; break }
          }
        }
        if (braceIdx >= 0 && tokens[braceIdx].value === "{") {
          const closeBrace = findMatching(tokens, braceIdx, "{", "}")
          const bodyRaw = sliceRaw(sub, tokens, braceIdx + 1, closeBrace - 1)
          const subjRaw = sliceRaw(sub, tokens, subjStart, braceIdx - 1).trim()
          const subjTrans = transformRange(subjRaw)
          const subjWrapped = subjTrans.startsWith("(") && subjTrans.endsWith(")") ? subjTrans : `(${subjTrans})`
          // If already uses `when `, just recursively transform inside
          if (/\bwhen\b/.test(bodyRaw)) {
            out += `match ${subjWrapped} {${transformRange(bodyRaw)}}`
            i = closeBrace + 1
            continue
          }
          // Parse compact arms separated by `;` or newline (when at depth 0)
          const armToks = tokenize(bodyRaw)
          const arms = []
          let dp = 0, db = 0, dc = 0
          let armStart = 0
          let sawArrow = false
          for (let k = 0; k < armToks.length; k++) {
            const tk = armToks[k]
            if (tk.type === "punct") {
              if (tk.value === "(") dp++
              else if (tk.value === ")") dp--
              else if (tk.value === "[") db++
              else if (tk.value === "]") db--
              else if (tk.value === "{") dc++
              else if (tk.value === "}") dc--
              else if (tk.value === "=>" && dp === 0 && db === 0 && dc === 0 && !sawArrow) {
                sawArrow = true
              } else if (tk.value === ";" && dp === 0 && db === 0 && dc === 0) {
                arms.push(bodyRaw.slice(armToks[armStart].start, tk.start).trim())
                armStart = k + 1
                sawArrow = false
              }
            } else if (tk.type === "ws" && tk.value.includes("\n") && dp === 0 && db === 0 && dc === 0 && sawArrow) {
              // Check if next significant token starts a new arm (not `.` or `?` or `:` continuation)
              const nk = nextSig(armToks, k + 1)
              if (nk >= 0 && ![".", "?", ":", "&&", "||", "+", "-", "|>"].includes(armToks[nk].value)) {
                arms.push(bodyRaw.slice(armToks[armStart].start, tk.start).trim())
                armStart = k + 1
                sawArrow = false
              }
            }
          }
          if (armStart < armToks.length) {
            const tail = bodyRaw.slice(armToks[armStart].start).trim()
            if (tail) arms.push(tail)
          }

          const emittedArms = arms.filter(Boolean).map(arm => {
            // Strip optional leading `|`
            const clean = arm.replace(/^\|\s*/, "")
            // Find first top-level `=>`
            const at = tokenize(clean)
            let p = 0, b = 0, c = 0, arrowIdx = -1
            for (let k = 0; k < at.length; k++) {
              const v = at[k].value
              if (at[k].type === "punct") {
                if (v === "(") p++; else if (v === ")") p--
                else if (v === "[") b++; else if (v === "]") b--
                else if (v === "{") c++; else if (v === "}") c--
                else if (v === "=>" && p === 0 && b === 0 && c === 0) { arrowIdx = k; break }
              }
            }
            if (arrowIdx < 0) return arm
            const pat = clean.slice(0, at[arrowIdx].start).trim()
            const rhs = transformRange(clean.slice(at[arrowIdx].end).trim())
            if (pat === "_" || pat === "default") return `default: ${rhs};`
            // Exit.Success(v) / Exit.Failure(c) / Exit.Failure
            const exitM = pat.match(/^(Exit\.(?:Success|Failure))(?:\(([^)]*)\))?$/)
            if (exitM) {
              const bind = exitM[2]?.trim()
              return bind ? `when ${exitM[1]}(let ${bind}): ${rhs};` : `when ${exitM[1]}: ${rhs};`
            }
            // Error class name
            if (errorFields.has(pat)) return `when ${pat}: ${rhs};`
            // Variant(a, b) or Variant
            const varM = pat.match(/^([A-Z][A-Za-z0-9_$]*)(?:\(([^)]*)\))?$/)
            if (varM) {
              const vName = varM[1]
              const binds = varM[2] ? varM[2].split(",").map(s => s.trim()).filter(Boolean) : []
              const knownFields = allVariantNames.get(vName) ?? []
              if (binds.length === 0) {
                return `when { _tag: "${vName}" }: ${rhs};`
              }
              const bindParts = binds.map((bName, idx) => {
                const fieldName = knownFields[idx]
                if (!fieldName || fieldName === bName) return `let ${bName}`
                return `${fieldName}: let ${bName}`
              })
              return `when { _tag: "${vName}", ${bindParts.join(", ")} }: ${rhs};`
            }
            return `when ${pat}: ${rhs};`
          })
          out += `match ${subjWrapped} {\n  ${emittedArms.join("\n  ")}\n}`
          i = closeBrace + 1
          continue
        }
      }

      out += t.value
      i++
    }
    return out
  }

  return transformRange(source)
}
