// Vibe-Prime (Clanker v2): Benchmark-Evolved LLM-Optimized VibeLang Dialect
// Engineered directly from Round 1 empirical failure taxonomy + BPE anatomy:
// 1. Eliminates EK0301: `A!B | C` auto-parenthesizes to `A!(B | C)` (saves 2 tokens + 0% EK0301)
// 2. Eliminates EK0106 / TS17019: `ef f(): string` and `svc` methods auto-append `!!` if no `!` present; `string!` -> `string!!`
// 3. Eliminates EK0502 / EK0505: `try expr catch ...` and `try (expr catch ...)` auto-normalize (zero try/catch double-run errors!)
// 4. Keeps 100% familiar TS/JS expressions + braces (zero thinking-token / indentation penalty!)
// 5. Adds TOON-style grouped `err A(x:string) | B(y:number)`, positional `fail`/`Enum.Var`, compact `match`, and `catch e =>` / `catch _ =>`!

import { transpileVibeMicro } from "./vibe-micro.mjs"

function expandGroupedErrors(src) {
  // Expand single-line `err A(x: string) | B(y: number) | C` into separate `err ...` lines
  return src.split("\n").map(line => {
    const m = line.match(/^(\s*)err\s+(.+)$/)
    if (!m) return line
    const [, indent, rest] = m
    // Split on top-level `|` (outside () {} <>)
    const parts = []
    let dp = 0, dc = 0, da = 0, cur = ""
    for (let i = 0; i < rest.length; i++) {
      const ch = rest[i]
      if (ch === "(") dp++
      else if (ch === ")") dp--
      else if (ch === "{") dc++
      else if (ch === "}") dc--
      else if (ch === "<") da++
      else if (ch === ">") da = Math.max(0, da - 1)
      if (ch === "|" && dp === 0 && dc === 0 && da === 0) {
        parts.push(cur.trim()); cur = ""
      } else cur += ch
    }
    if (cur.trim()) parts.push(cur.trim())
    if (parts.length <= 1) return line
    return parts.map(p => `${indent}err ${p}`).join("\n")
  }).join("\n")
}

function normalizeShorthandCatch(src) {
  // `catch! _ =>` -> `catch! () =>`, `catch! e =>` -> `catch! (e) =>`
  // `catch _ =>` -> `catch () =>`, `catch e =>` -> `catch (e) =>`
  let s = src
  s = s.replace(/\bcatch!\s+_\s*=>/g, "catch! () =>")
  s = s.replace(/\bcatch!\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=>/g, "catch! ($1) =>")
  s = s.replace(/\bcatch\s+_\s*=>/g, "catch () =>")
  s = s.replace(/\bcatch\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=>/g, "catch ($1) =>")
  return s
}

function fixEffectReturnType(retRaw) {
  let r = retRaw.trim()
  if (!r || r.startsWith("Effect.Effect<")) return r
  // Trailing single `!` like `string!` -> `string!!`
  if (r.endsWith("!") && !r.endsWith("!!")) r = r + "!"
  if (!r.includes("!")) return `${r}!!`
  // Split top-level `!` slots (respecting <> () {} [])
  const slots = []
  let dp = 0, db = 0, dc = 0, da = 0, cur = ""
  for (let i = 0; i < r.length; i++) {
    const ch = r[i]
    if (ch === "(") dp++; else if (ch === ")") dp--
    else if (ch === "[") db++; else if (ch === "]") db--
    else if (ch === "{") dc++; else if (ch === "}") dc--
    else if (ch === "<") da++; else if (ch === ">" && r[i - 1] !== "=") da = Math.max(0, da - 1)
    if (ch === "!" && dp === 0 && db === 0 && dc === 0 && da === 0) {
      slots.push(cur.trim()); cur = ""
    } else cur += ch
  }
  slots.push(cur.trim())
  const wrapUnion = (slot) => {
    if (!slot) return ""
    // Check if top-level `|` or `&` exists
    let p = 0, b = 0, c = 0, a = 0, hasOp = false
    for (let i = 0; i < slot.length; i++) {
      const ch = slot[i]
      if (ch === "(") p++; else if (ch === ")") p--
      else if (ch === "[") b++; else if (ch === "]") b--
      else if (ch === "{") c++; else if (ch === "}") c--
      else if (ch === "<") a++; else if (ch === ">" && slot[i - 1] !== "=") a = Math.max(0, a - 1)
      if ((ch === "|" || ch === "&") && p === 0 && b === 0 && c === 0 && a === 0) { hasOp = true; break }
    }
    if (hasOp && !(slot.startsWith("(") && slot.endsWith(")"))) return `(${slot})`
    return slot
  }
  return slots.map(wrapUnion).join("!")
}

function fixEffectSignaturesInVibe(vibeSrc) {
  // 1. Fix `effect function name(...): Ret {` return types (eliminates EK0106, EK0301, TS17019)
  let s = vibeSrc.replace(/(\beffect\s+function\s+[A-Za-z_$][\w$]*\s*(?:<[^>]+>)?\s*\([^)]*\)\s*:\s*)([^{\n]+?)(\s*\{)/g,
    (_, pre, ret, post) => `${pre}${fixEffectReturnType(ret)}${post}`
  )
  // 2. Fix `service Name { ... }` method return types (only methods `foo(...): Ret`, NOT readonly properties!)
  s = s.replace(/(\bservice\s+[A-Za-z_$][\w$]*\s*\{)([\s\S]*?)(\})/g, (_, open, body, close) => {
    const fixedBody = body.replace(/([A-Za-z_$][\w$]*\s*\([^)]*\)\s*:\s*)([^;\n}]+)/g,
      (m, pre, ret) => `${pre}${fixEffectReturnType(ret)}`
    )
    return `${open}${fixedBody}${close}`
  })
  // 3. Fix `try expr catch` and `try (expr catch ...)` (eliminates EK0502 & EK0505!)
  // Safe lexical-ish pass: strip `try ` directly before an expression that contains top-level ` catch ` on the same line/balanced parens
  s = s.replace(/\btry\s+\(([^;\n]+?\s+catch(?:\s+effect)?\s+\([^)]*\)\s*=>[^\n;]+)\)/g, "($1)")
  s = s.replace(/\btry\s+(?=(?:[A-Za-z_$][\w$.]*\([^;\n]*\)|effect\s*\{[^}]*\})\s+catch(?:\s+effect)?\s+)/g, "")
  return s
}

export function transpileVibePrime(source) {
  const step1 = expandGroupedErrors(source)
  const step2 = normalizeShorthandCatch(step1)
  const vibe = transpileVibeMicro(step2)
  return fixEffectSignaturesInVibe(vibe)
}
