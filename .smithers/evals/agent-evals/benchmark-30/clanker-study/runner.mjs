// Live Cached-Skill Coding Benchmark Runner
// Supports Claude (`claude-rr`) and Codex (`codex-rr`) across all 5 languages:
//   effect-ts | vibe-human | vibe-micro | vibe-toon | vibe-sexpr
// Runs 5 language workers in parallel (each pinned to one account so prompt cache stays 100% warm!).
// Records Turn 1 (single-shot Pass@1) + Turn 2 (compiler-error repair Pass@2),
// exact output tokens, thinking/reasoning tokens, cached tokens, latency, compile time, and failure modes.

import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { isDeepStrictEqual } from "node:util"
import { resolveBenchmarkToolchain } from "../verify.mjs"
import { getEncoding } from "../../../../../docs/tools/node_modules/js-tiktoken/dist/index.js"
import { SKILLS } from "./skills.mjs"
import { BENCH_TASKS } from "./tasks-22.mjs"
import { transpileVibeMicro } from "./transpilers/vibe-micro.mjs"
import { transpileVibeToon } from "./transpilers/vibe-toon.mjs"
import { transpileVibeSExpr } from "./transpilers/vibe-sexpr.mjs"
import { transpileVibePrime } from "./transpilers/vibe-prime.mjs"

const o200k = getEncoding("o200k_base")
const toolchain = resolveBenchmarkToolchain()
const stripAnsi = (s) => String(s ?? "").replace(/\x1b\[[0-9;]*m/g, "")

export const ALL_LANGS = ["effect-ts", "vibe-human", "vibe-micro", "vibe-toon", "vibe-sexpr"]

// List pricing ($ per 1M tokens) for normalized cached-skill and native-weight cost comparison
const MODEL_PRICING = {
  "claude-haiku-5-5":  { in: 1.0,  cacheRead: 0.10, out: 5.0 },
  "claude-sonnet-5-5": { in: 3.0,  cacheRead: 0.30, out: 15.0 },
  "claude-opus-5-5":   { in: 5.0,  cacheRead: 0.50, out: 25.0 },
  "gpt-6.2-sol":       { in: 2.5,  cacheRead: 0.25, out: 15.0 },
}

function extractCode(text) {
  const s = String(text ?? "").trim()
  const fences = [...s.matchAll(/```[a-zA-Z0-9_-]*\n([\s\S]*?)```/g)]
  if (fences.length > 0) {
    // Pick the longest fenced block
    return fences.sort((a, b) => b[1].length - a[1].length)[0][1].trim() + "\n"
  }
  return s + "\n"
}

function gradeSubmission(lang, rawResponse, expectedOutput) {
  const code = extractCode(rawResponse)
  const codeTokens = o200k.encode(code).length
  const codeChars = code.length
  let targetSource = code
  const tTrans0 = Date.now()
  if (lang === "vibe-micro" || lang === "vibe-toon" || lang === "vibe-sexpr" || lang === "vibe-prime") {
    try {
      if (lang === "vibe-micro") targetSource = transpileVibeMicro(code)
      else if (lang === "vibe-toon") targetSource = transpileVibeToon(code)
      else if (lang === "vibe-sexpr") targetSource = transpileVibeSExpr(code)
      else if (lang === "vibe-prime") targetSource = transpileVibePrime(code)
    } catch (err) {
      return {
        pass: false, stage: "transpile", error: `Transpile error: ${err.message}`,
        code, transpiled: null, codeTokens, codeChars, transpileMs: Date.now() - tTrans0, compileMs: 0, runMs: 0,
      }
    }
  }
  const transpileMs = Date.now() - tTrans0

  const workdir = mkdtempSync(path.join(os.tmpdir(), `clanker-grade-${lang}-`))
  try {
    writeFileSync(path.join(workdir, "package.json"), JSON.stringify({ name: "grade", type: "module" }))
    const nm = path.join(workdir, "node_modules")
    mkdirSync(nm, { recursive: true })
    symlinkSync(path.join(toolchain.nodeModules, "effect"), path.join(nm, "effect"))
    if (existsSync(path.join(toolchain.nodeModules, "@effect"))) {
      symlinkSync(path.join(toolchain.nodeModules, "@effect"), path.join(nm, "@effect"))
    }
    symlinkSync(toolchain.runtimeDir, path.join(nm, "vibelang-runtime"))
    mkdirSync(path.join(workdir, "src"), { recursive: true })

    const isTs = lang === "effect-ts"
    const srcFile = isTs ? "src/task.ts" : "src/task.vibe"
    writeFileSync(path.join(workdir, srcFile), targetSource)
    writeFileSync(path.join(workdir, "tsconfig.json"), JSON.stringify({
      compilerOptions: {
        target: "ES2022", lib: ["ESNext"], module: "NodeNext", moduleResolution: "NodeNext",
        strict: true, types: [], skipLibCheck: true, rootDir: "src", outDir: "out",
      },
      include: [srcFile],
    }, null, 2))

    const tComp0 = Date.now()
    const comp = isTs
      ? spawnSync(process.execPath, [toolchain.tscBin, "-p", "tsconfig.json"], { cwd: workdir, encoding: "utf8", timeout: 25_000 })
      : spawnSync(toolchain.binary, ["-p", "tsconfig.json"], { cwd: workdir, encoding: "utf8", timeout: 25_000 })
    const compileMs = Date.now() - tComp0
    const compOut = stripAnsi(`${comp.stdout ?? ""}${comp.stderr ?? ""}`).trim()
    if (comp.status !== 0) {
      return {
        pass: false, stage: "compile", error: compOut.slice(0, 1400),
        code, transpiled: isTs ? null : targetSource, codeTokens, codeChars, transpileMs, compileMs, runMs: 0,
      }
    }

    // Execute in an isolated child process with 12s timeout
    const runnerScript = `
      import { Effect } from "effect";
      import * as mod from "./out/task.js";
      const eff = typeof mod.run === "function" ? mod.run() : mod.run;
      const val = await Effect.runPromise(eff);
      process.stdout.write("__RESULT_JSON__" + JSON.stringify(val));
    `
    writeFileSync(path.join(workdir, "exec.mjs"), runnerScript)
    const tRun0 = Date.now()
    const run = spawnSync(process.execPath, ["exec.mjs"], { cwd: workdir, encoding: "utf8", timeout: 12_000 })
    const runMs = Date.now() - tRun0
    if (run.error) {
      return {
        pass: false, stage: "runtime", error: `Runtime timeout/error: ${run.error.message}`,
        code, transpiled: isTs ? null : targetSource, codeTokens, codeChars, transpileMs, compileMs, runMs,
      }
    }
    if (run.status !== 0) {
      return {
        pass: false, stage: "runtime", error: stripAnsi(`${run.stderr ?? ""}${run.stdout ?? ""}`).trim().slice(0, 1000),
        code, transpiled: isTs ? null : targetSource, codeTokens, codeChars, transpileMs, compileMs, runMs,
      }
    }
    const marker = "__RESULT_JSON__"
    const idx = (run.stdout ?? "").indexOf(marker)
    if (idx < 0) {
      return {
        pass: false, stage: "runtime", error: `No output marker; stdout=${(run.stdout ?? "").slice(0, 300)}`,
        code, transpiled: isTs ? null : targetSource, codeTokens, codeChars, transpileMs, compileMs, runMs,
      }
    }
    let actual
    try {
      actual = JSON.parse(run.stdout.slice(idx + marker.length))
    } catch (e) {
      return {
        pass: false, stage: "runtime", error: `JSON parse error on output: ${e.message}`,
        code, transpiled: isTs ? null : targetSource, codeTokens, codeChars, transpileMs, compileMs, runMs,
      }
    }
    const ok = isDeepStrictEqual(actual, JSON.parse(JSON.stringify(expectedOutput)))
    return {
      pass: ok,
      stage: ok ? "ok" : "runtime-mismatch",
      error: ok ? null : `Expected ${JSON.stringify(expectedOutput)}, got ${JSON.stringify(actual)}`,
      code,
      transpiled: isTs ? null : targetSource,
      codeTokens,
      codeChars,
      transpileMs,
      compileMs,
      runMs,
    }
  } finally {
    rmSync(workdir, { recursive: true, force: true })
  }
}

function spawnAsync(cmd, args, opts) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const child = spawn(cmd, args, { ...opts, stdio: ["pipe", "pipe", "pipe"] })
    let stdout = "", stderr = ""
    child.stdout.on("data", (d) => { stdout += d.toString() })
    child.stderr.on("data", (d) => { stderr += d.toString() })
    if (opts.input) child.stdin.write(opts.input)
    child.stdin.end()
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL") } catch {}
    }, opts.timeout ?? 120_000)
    child.on("close", (code) => {
      clearTimeout(timer)
      resolve({ status: code ?? -1, stdout, stderr, wallMs: Date.now() - t0 })
    })
  })
}

async function callClaude({ model, systemPrompt, userPrompt, account }) {
  const args = [
    "-p", userPrompt,
    "--model", model,
    "--system-prompt", systemPrompt,
    "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
    "--setting-sources", "",
    "--tools", "",
    "--output-format", "json",
    "--no-session-persistence",
  ]
  const env = { ...process.env, RR_POOL: "ci", RR_PREFER: account }
  delete env.ANTHROPIC_API_KEY
  delete env.ANTHROPIC_AUTH_TOKEN
  const res = await spawnAsync("claude-rr", args, { env, timeout: 120_000 })
  if (res.status !== 0 || !res.stdout.trim()) {
    throw new Error(`claude-rr failed (exit=${res.status}): ${res.stderr.slice(0, 400)} | ${res.stdout.slice(0, 200)}`)
  }
  const data = JSON.parse(res.stdout)
  const muKey = Object.keys(data.modelUsage ?? {})[0] ?? model
  const mu = data.modelUsage?.[muKey] ?? {}
  const usage = data.usage ?? {}
  return {
    text: data.result ?? "",
    canonicalModel: mu.canonicalModel ?? muKey,
    inputTokens: usage.input_tokens ?? mu.inputTokens ?? 0,
    cacheReadTokens: usage.cache_read_input_tokens ?? mu.cacheReadInputTokens ?? 0,
    cacheCreateTokens: usage.cache_creation_input_tokens ?? mu.cacheCreationInputTokens ?? 0,
    outputTokens: usage.output_tokens ?? mu.outputTokens ?? 0,
    thinkingTokens: usage.output_tokens_details?.thinking_tokens ?? mu.thinkingTokens ?? 0,
    apiDurationMs: data.duration_ms ?? res.wallMs,
    ttftMs: data.ttft_ms ?? 0,
    wallMs: res.wallMs,
    reportedCostUsd: mu.costUSD ?? data.total_cost_usd ?? 0,
  }
}

async function callCodex({ model, systemPrompt, userPrompt, account }) {
  // Codex exec has no separate --system-prompt flag, so we keep the exact skill header
  // as an identical prefix of the prompt (OpenAI automatic prefix prompt caching!).
  const combined = `${systemPrompt}\n\n---\n\nTASK:\n${userPrompt}`
  const args = [
    "exec", "-m", model,
    "--json", "--skip-git-repo-check",
    "-c", "model_reasoning_effort=\"low\"",
    combined,
  ]
  const env = { ...process.env, RR_PREFER: account }
  const res = await spawnAsync("codex-rr", args, { env, timeout: 150_000 })
  let text = ""
  let usage = {}
  for (const line of res.stdout.split("\n")) {
    const t = line.trim()
    if (!t.startsWith("{")) continue
    try {
      const ev = JSON.parse(t)
      if (ev.type === "item.completed" && ev.item?.type === "agent_message") {
        text = ev.item.text ?? text
      } else if (ev.type === "turn.completed" && ev.usage) {
        usage = ev.usage
      }
    } catch {}
  }
  if (!text) {
    throw new Error(`codex-rr empty response (exit=${res.status}): ${res.stderr.slice(0, 400)}`)
  }
  return {
    text,
    canonicalModel: model,
    inputTokens: (usage.input_tokens ?? 0) - (usage.cached_input_tokens ?? 0),
    cacheReadTokens: usage.cached_input_tokens ?? 0,
    cacheCreateTokens: usage.cache_write_input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
    thinkingTokens: usage.reasoning_output_tokens ?? 0,
    apiDurationMs: res.wallMs,
    ttftMs: 0,
    wallMs: res.wallMs,
    reportedCostUsd: 0,
  }
}

function buildUserPrompt(lang, task) {
  return `Implement the following task in ${lang} according to your skill specification. Export \`run()\` returning the exact required output object/array. Output ONLY one fenced code block with the complete source code and no explanation.\n\nTask (${task.id}):\n${task.prompt}`
}

function buildRepairPrompt(lang, task, prevCode, grade) {
  return `Your previous ${lang} solution for task (${task.id}) failed at stage "${grade.stage}".

Error diagnostic:
${grade.error}

Previous code:
\`\`\`
${prevCode.trim()}
\`\`\`

Fix the issue and output ONLY the complete corrected ${lang} source code inside a single fenced code block (no explanation). Remember the exact task specification:
${task.prompt}`
}

function computeNormalizedCosts(canonicalModel, skillTokens, taskPromptTokens, outTokens, thinkTokens) {
  const p = MODEL_PRICING[canonicalModel] ?? { in: 3.0, cacheRead: 0.30, out: 15.0 }
  const totalOut = outTokens // Claude/OpenAI output_tokens already includes thinking/reasoning in billing; track separately too
  const cachedSkillCostUsd = (skillTokens * p.cacheRead + taskPromptTokens * p.in + totalOut * p.out) / 1e6
  const nativeWeightCostUsd = (taskPromptTokens * p.in + totalOut * p.out) / 1e6
  return { cachedSkillCostUsd, nativeWeightCostUsd }
}

// CLI execution
const args = process.argv.slice(2)
const provider = args.find(a => a.startsWith("--provider="))?.split("=")[1] ?? "claude"
const model = args.find(a => a.startsWith("--model="))?.split("=")[1] ?? "sonnet"
const langsArg = args.find(a => a.startsWith("--langs="))?.split("=")[1]
const langs = langsArg ? langsArg.split(",") : ALL_LANGS
const limitArg = Number(args.find(a => a.startsWith("--limit="))?.split("=")[1] ?? "0")
const taskIdsArg = args.find(a => a.startsWith("--tasks="))?.split("=")[1]
const maxTurns = Number(args.find(a => a.startsWith("--turns="))?.split("=")[1] ?? "2")
const outFile = args.find(a => a.startsWith("--out="))?.split("=")[1] ??
  path.join(os.tmpdir(), `clanker-results-${provider}-${model}.json`)

let selectedTasks = BENCH_TASKS
if (taskIdsArg) {
  const set = new Set(taskIdsArg.split(","))
  selectedTasks = BENCH_TASKS.filter(t => set.has(t.id))
} else if (limitArg > 0) {
  selectedTasks = BENCH_TASKS.slice(0, limitArg)
}

// Pin each language to a single account so prompt cache stays 100% hot per language!
const claudeAccounts = ["claude-5", "claude-3", "claude-5", "claude-3", "claude-5"]
const codexAccounts = ["codex-2", "codex-5", "codex-2", "codex-5", "codex-2"]

console.log(`=== CLANKER BENCHMARK: provider=${provider} model=${model} tasks=${selectedTasks.length} langs=${langs.join(",")} maxTurns=${maxTurns} ===`)
for (const l of langs) {
  console.log(`  skill[${l}]: ${o200k.encode(SKILLS[l]).length} o200k tokens`)
}

const startedAll = Date.now()

async function runLanguageWorker(lang, langIdx) {
  const account = provider === "claude"
    ? claudeAccounts[langIdx % claudeAccounts.length]
    : codexAccounts[langIdx % codexAccounts.length]
  const skill = SKILLS[lang]
  const skillTokens = o200k.encode(skill).length
  const records = []

  for (let ti = 0; ti < selectedTasks.length; ti++) {
    const task = selectedTasks[ti]
    const userPrompt = buildUserPrompt(lang, task)
    const taskTokens = o200k.encode(userPrompt).length
    const rec = {
      taskId: task.id,
      category: task.category,
      tier: task.tier,
      lang,
      provider,
      model,
      account,
      skillTokens,
      taskTokens,
      turns: [],
      passAt1: false,
      passAt2: false,
      totalOutputTokens: 0,
      totalThinkingTokens: 0,
      totalApiMs: 0,
      totalCompileMs: 0,
      totalRunMs: 0,
      finalCodeTokens: 0,
      finalStage: "error",
    }

    let prevCode = ""
    let prevGrade = null
    for (let turn = 1; turn <= maxTurns; turn++) {
      const prompt = turn === 1 ? userPrompt : buildRepairPrompt(lang, task, prevCode, prevGrade)
      let resp
      try {
        resp = provider === "claude"
          ? await callClaude({ model, systemPrompt: skill, userPrompt: prompt, account })
          : await callCodex({ model, systemPrompt: skill, userPrompt: prompt, account })
      } catch (err) {
        rec.turns.push({ turn, apiError: err.message })
        rec.finalStage = "api-error"
        break
      }
      const grade = gradeSubmission(lang, resp.text, task.expectedOutput)
      const norm = computeNormalizedCosts(
        resp.canonicalModel, skillTokens, o200k.encode(prompt).length, resp.outputTokens, resp.thinkingTokens
      )
      rec.turns.push({
        turn,
        canonicalModel: resp.canonicalModel,
        inputTokens: resp.inputTokens,
        cacheReadTokens: resp.cacheReadTokens,
        cacheCreateTokens: resp.cacheCreateTokens,
        outputTokens: resp.outputTokens,
        thinkingTokens: resp.thinkingTokens,
        apiDurationMs: resp.apiDurationMs,
        ttftMs: resp.ttftMs,
        wallMs: resp.wallMs,
        reportedCostUsd: resp.reportedCostUsd,
        cachedSkillCostUsd: norm.cachedSkillCostUsd,
        nativeWeightCostUsd: norm.nativeWeightCostUsd,
        pass: grade.pass,
        stage: grade.stage,
        error: grade.error,
        codeTokens: grade.codeTokens,
        codeChars: grade.codeChars,
        transpileMs: grade.transpileMs,
        compileMs: grade.compileMs,
        runMs: grade.runMs,
        code: grade.code,
      })
      rec.totalOutputTokens += resp.outputTokens
      rec.totalThinkingTokens += resp.thinkingTokens
      rec.totalApiMs += resp.apiDurationMs
      rec.totalCompileMs += grade.compileMs + grade.transpileMs
      rec.totalRunMs += grade.runMs
      rec.finalCodeTokens = grade.codeTokens
      rec.finalStage = grade.stage
      prevCode = grade.code
      prevGrade = grade

      if (grade.pass) {
        if (turn === 1) rec.passAt1 = true
        rec.passAt2 = true
        break
      }
    }

    const t1 = rec.turns[0]
    const mark = rec.passAt1 ? "PASS@1" : rec.passAt2 ? "PASS@2" : `FAIL(${rec.finalStage})`
    const cacheInfo = t1 ? `cacheR=${t1.cacheReadTokens}` : ""
    console.log(
      `  [${lang.padEnd(10)}] ${String(ti + 1).padStart(2)}/${selectedTasks.length} ${task.id.padEnd(32)} ${mark.padEnd(18)} ` +
      `out=${String(rec.totalOutputTokens).padStart(4)} code=${String(rec.finalCodeTokens).padStart(3)} ` +
      `api=${String(rec.totalApiMs).padStart(5)}ms comp=${String(rec.totalCompileMs).padStart(4)}ms ${cacheInfo}`
    )
    records.push(rec)
  }
  return records
}

const allBatches = await Promise.all(langs.map((l, idx) => runLanguageWorker(l, idx)))
const allRecords = allBatches.flat()

// Aggregate per-language summary
const summary = {}
for (const l of langs) {
  const rs = allRecords.filter(r => r.lang === l)
  const n = rs.length || 1
  const p1 = rs.filter(r => r.passAt1).length
  const p2 = rs.filter(r => r.passAt2).length
  const hardRs = rs.filter(r => r.tier === "hard")
  const hardP1 = hardRs.filter(r => r.passAt1).length
  const hardP2 = hardRs.filter(r => r.passAt2).length
  const sum = (fn) => rs.reduce((a, r) => a + fn(r), 0)
  const t1Out = sum(r => r.turns[0]?.outputTokens ?? 0)
  const totOut = sum(r => r.totalOutputTokens)
  const totThink = sum(r => r.totalThinkingTokens)
  const t1Code = sum(r => r.turns[0]?.codeTokens ?? 0)
  const t1ApiMs = sum(r => r.turns[0]?.apiDurationMs ?? 0)
  const totApiMs = sum(r => r.totalApiMs)
  const totCompMs = sum(r => r.totalCompileMs)
  const cachedCostT1 = sum(r => r.turns[0]?.cachedSkillCostUsd ?? 0)
  const cachedCostTot = sum(r => r.turns.reduce((x, t) => x + (t.cachedSkillCostUsd ?? 0), 0))
  const nativeCostTot = sum(r => r.turns.reduce((x, t) => x + (t.nativeWeightCostUsd ?? 0), 0))
  const cacheHits = rs.slice(1).filter(r => (r.turns[0]?.cacheReadTokens ?? 0) > 0).length
  const failStages = {}
  for (const r of rs) {
    if (!r.passAt1) {
      const st = r.turns[0]?.stage ?? "err"
      failStages[st] = (failStages[st] || 0) + 1
    }
  }
  summary[l] = {
    tasks: rs.length,
    passAt1: p1, passAt1Pct: Number(((p1 / n) * 100).toFixed(1)),
    passAt2: p2, passAt2Pct: Number(((p2 / n) * 100).toFixed(1)),
    hardTasks: hardRs.length, hardPassAt1: hardP1, hardPassAt2: hardP2,
    meanT1OutputTokens: Number((t1Out / n).toFixed(1)),
    meanTotalOutputTokens: Number((totOut / n).toFixed(1)),
    meanTotalThinkingTokens: Number((totThink / n).toFixed(1)),
    meanT1CodeTokens: Number((t1Code / n).toFixed(1)),
    meanT1ApiMs: Math.round(t1ApiMs / n),
    meanTotalApiMs: Math.round(totApiMs / n),
    meanCompileMs: Math.round(totCompMs / n),
    totalCachedCostUsd: Number(cachedCostTot.toFixed(5)),
    totalNativeCostUsd: Number(nativeCostTot.toFixed(5)),
    costPerPassCachedUsd: p2 > 0 ? Number((cachedCostTot / p2).toFixed(6)) : null,
    costPerPassNativeUsd: p2 > 0 ? Number((nativeCostTot / p2).toFixed(6)) : null,
    cacheHitsAfterWarmup: `${cacheHits}/${Math.max(0, rs.length - 1)}`,
    t1FailStages: failStages,
  }
}

console.log(`\n=== SUMMARY (${provider}/${model}, ${selectedTasks.length} tasks, elapsed ${((Date.now() - startedAll) / 1000).toFixed(1)}s) ===`)
for (const l of langs) {
  const s = summary[l]
  console.log(
    `  ${l.padEnd(10)} Pass@1=${String(s.passAt1).padStart(2)}/${s.tasks} (${String(s.passAt1Pct).padStart(5)}%) ` +
    `Pass@2=${String(s.passAt2).padStart(2)}/${s.tasks} (${String(s.passAt2Pct).padStart(5)}%) ` +
    `Hard=${s.hardPassAt1}->${s.hardPassAt2}/${s.hardTasks} | ` +
    `T1out=${String(s.meanT1OutputTokens).padStart(5)} TotOut=${String(s.meanTotalOutputTokens).padStart(5)} Code=${String(s.meanT1CodeTokens).padStart(5)} | ` +
    `API=${String(s.meanTotalApiMs).padStart(5)}ms Comp=${String(s.meanCompileMs).padStart(4)}ms | ` +
    `Cost/Pass(cached)=$${s.costPerPassCachedUsd ?? "N/A"} Native=$${s.costPerPassNativeUsd ?? "N/A"} Cache=${s.cacheHitsAfterWarmup}`
  )
}

writeFileSync(outFile, JSON.stringify({
  meta: { provider, model, langs, taskCount: selectedTasks.length, maxTurns, elapsedMs: Date.now() - startedAll, timestamp: new Date().toISOString() },
  summary,
  records: allRecords,
}, null, 2))
console.log(`Saved full results to ${outFile}`)
