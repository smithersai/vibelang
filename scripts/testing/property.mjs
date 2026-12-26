import { propertySlice, slicedCheck } from "./property-slice.mjs"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, relative, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { inspect } from "node:util"

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)))
const home = homedir()
const portable = (value) => String(value ?? "")
  .replaceAll(pathToFileURL(root).href, "file:///<repo>").replaceAll(root, "<repo>")
  .replaceAll(pathToFileURL(home).href, "file:///<home>").replaceAll(home, "<home>")
const quote = (text) => `'${String(text).replaceAll("'", "'\\''")}'`
const bounded = (value) => portable(value).slice(-12000)

function integer(env, name, fallback, min, max) {
  if (env[name] === undefined) return fallback
  const value = Number(env[name])
  if (!/^-?\d+$/.test(env[name]) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer in [${min}, ${max}]`)
  }
  return value
}

function* savedRegressions(regressions, name) {
  if (!regressions || !existsSync(regressions)) return
  for (const file of readdirSync(regressions).filter((file) => file.endsWith(".json")).sort()) {
    const regression = JSON.parse(readFileSync(new URL(file, regressions), "utf8"))
    if (regression.property === name) yield { file, regression }
  }
}

/** Caller owns fast-check and the runner. Inputs and regression JSON contain data, never closures. */
export async function checkProperty(fc, {
  name, rule, command, arbitrary, check, numRuns = 50, generatorVersion = 1,
  replayFrom = /(?:^|\s)(?:packages|docs|scripts)\//.test(command) ? root : process.cwd(),
  regressions, artifacts = () => ({}), diagnostics = () => "", env = process.env
}) {
  if (env.FC_PATH !== undefined && !env.FC_PROPERTY) throw new Error("FC_PATH requires FC_PROPERTY")
  if (env.FC_PROPERTY && env.FC_PROPERTY !== name) return
  // Saved inputs survive generator changes; replay them before starting discovery.
  for (const { file, regression } of savedRegressions(regressions, name)) {
    const replaySaved = async () => {
      if (await check(regression.input) === false) throw new Error(file + ": Property failed by returning false")
    }
    if (!regression.knownFailure) await replaySaved()
    else {
      if (typeof regression.errorPattern !== "string" || !regression.errorPattern.trim()) {
        throw new Error(`${file}: knownFailure requires a nonempty errorPattern`)
      }
      let pattern
      try { pattern = new RegExp(regression.errorPattern) }
      catch (cause) { throw new Error(`${file}: invalid errorPattern: ${cause.message}`, { cause }) }
      let failed = false, failure
      try { await replaySaved() } catch (error) { failed = true; failure = error }
      if (!failed) throw new Error(`XPASS ${file}: remove knownFailure (${regression.rule})`)
      // Assertion stacks can omit actual/expected with a custom message, and
      // Error inspection abbreviates them. Inspect those fields separately.
      const observed = String(failure?.stack ?? failure) + "\n" + inspect({
        code: failure?.code, actual: failure?.actual, expected: failure?.expected
      }, { colors: false, depth: 4, maxStringLength: null })
      if (!pattern.test(observed)) {
        throw new Error(`unexpected failure ${file}: expected errorPattern ${regression.errorPattern} (${regression.rule})\n${bounded(observed)}`,
          { cause: failure })
      }
      process.stderr.write(`known failure ${file}: ${regression.rule}\n`)
    }
  }
  const slice = env.FC_PATH === undefined ? propertySlice(env) : { index: 0, count: 1 }
  if (slice.count > 1 && env.FC_SEED === undefined) throw new Error("a property slice requires a shared FC_SEED")
  const parameters = {
    numRuns: integer(env, "FC_RUNS", numRuns, 1, Number.MAX_SAFE_INTEGER),
    ...(env.FC_SEED === undefined ? {} : { seed: integer(env, "FC_SEED", 0, -2147483648, 2147483647) }),
    ...(env.FC_PATH === undefined ? {} : { path: env.FC_PATH })
  }
  process.stderr.write(`property ${name}: ${parameters.numRuns} runs (${rule})\n`)
  // fast-check 5 reports the seed, shrink path and counterexample to plugins.
  const property = fc.asyncProperty(arbitrary, slicedCheck(check, slice))
  let result
  if (fc.check) result = await fc.check(property, parameters)
  else {
    try {
      await fc.assert(property, {
        ...parameters,
        plugins: [() => ({ onAllRunsComplete(details) { result = details } })]
      })
    } catch (error) {
      if (!result?.failed && !result?.interrupted) throw error
    }
  }
  if (!result.failed && !result.interrupted) return
  const input = result.counterexample?.[0]
  const replay = `FC_PROPERTY=${quote(name)} FC_SEED=${result.seed} FC_PATH=${quote(result.counterexamplePath ?? "")} ${command}`
  const directory = resolve(env.FC_ARTIFACT_DIR || join(".cache", "property-failures"), name)
  mkdirSync(directory, { recursive: true })
  // Relative to the failing invocation so receipts stay portable across checkouts.
  const replayDirectory = relative(process.cwd(), replayFrom) || "."
  const record = {
    replayDirectory,
    property: name, rule, input, seed: result.seed, counterexamplePath: result.counterexamplePath,
    generatorVersion, fastCheckVersion: fc.__version, command, replay,
    numRuns: result.numRuns, numShrinks: result.numShrinks,
    error: bounded(result.errorInstance?.stack ?? result.errorInstance), diagnostics: bounded(diagnostics())
  }
  writeFileSync(join(directory, "failure.json"), JSON.stringify(record, null, 2) + "\n")
  if (input !== undefined) {
    for (const [file, contents] of Object.entries(await artifacts(input))) {
      const target = resolve(directory, file)
      if (!target.startsWith(directory + "/")) throw new Error(`unsafe property artifact path: ${file}`)
      mkdirSync(resolve(target, ".."), { recursive: true })
      writeFileSync(target, contents)
    }
  }
  throw new Error(portable(`property ${name} failed; saved ${directory}/failure.json\nReplay from ${resolve(replayFrom)}:\n${replay}\n${record.error}\n${record.diagnostics}`),
    { cause: result.errorInstance })
}
