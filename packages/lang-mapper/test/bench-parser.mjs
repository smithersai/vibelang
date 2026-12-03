#!/usr/bin/env node
// Host-parser measurements behind the parser choice: per-stage scan + keyword mask + AST for the
// `typescript` 6 JS API in process, against TypeScript 7's sync API (createSourceFile through tsgo over IPC).
//   node test/bench-parser.mjs [lines...]
import { performance } from "node:perf_hooks"
import { findKeywords, mask, parse, scanTokens } from "vibelang-lang-lower"

const unit = "brand Positive = number where (n) => n > 0\nexport function f(xs: number[]) {\n  // a comment with brand X = y\n  return xs.filter((n) => n is Positive).map(n => `${n}`)\n}\n"
const sizes = process.argv.slice(2).map(Number).filter(Boolean)
const best = (fn, runs = 7) => { let min = Infinity; for (let i = 0; i < runs; i++) { const t = performance.now(); fn(); min = Math.min(min, performance.now() - t) } return min }
let ts7
try {
  const { API } = await import("typescript7/sync")
  ts7 = new API({})
} catch (error) { console.log(`typescript 7 sync API unavailable: ${error.message}`) }
import ts6 from "typescript"
const walk6 = node => { let n = 1; ts6.forEachChild(node, c => { n += walk6(c) }); return n }
const walk7 = node => { let n = 1; node.forEachChild(c => { n += walk7(c) }); return n }
console.log("lines\tbytes\tscan ms\tmask ms\tts6 AST ms\tts6 AST+walk ms\tts7 AST ms\tts7 AST+walk ms")
for (const lines of sizes.length ? sizes : [100, 1000, 10000]) {
  const text = unit.repeat(Math.ceil(lines / 5))
  const scan = best(() => scanTokens(text, false))
  const tokens = scanTokens(text, false)
  const masked = best(() => mask(text, findKeywords(tokens, [{ word: "brand", slot: "declaration" }])))
  const ts6 = best(() => parse("/bench.ts", text, false))
  const ts6walk = best(() => walk6(parse("/bench.ts", text, false)))
  let n = 0
  const ts7ms = ts7 ? best(() => { ts7.createSourceFile(`/bench${n++}.ts`, text).dispose() }) : NaN
  const ts7walk = ts7 ? best(() => { const f = ts7.createSourceFile(`/bench${n++}.ts`, text); walk7(f.sourceFile); f.dispose() }) : NaN
  console.log([lines, text.length, scan, masked, ts6, ts6walk, ts7ms, ts7walk].map((v, i) => i < 2 ? v : v.toFixed(2)).join("\t"))
}
ts7?.close?.()
