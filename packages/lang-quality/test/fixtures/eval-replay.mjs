// The agent eval exercised without a model (design feature 12), on a scratch copy of a fixture language, through the
// kit's own command: (a) `vibe-lang eval-file --write evals --record` writes the eval file, its cases, its reference
// recorder and a tsconfig.json for the directory, records every case over a scripted LanguageModel layer that answers
// with the case's reference program (no credentials, no network) and writes the baseline with `vibelang eval
// --update`; (b) the eval file type-checks with the published compiler under the written tsconfig.json; (c) `vibelang
// eval` replays the recording and exits 0; (d) after one recorded answer is flipped to the mutant, it exits 1.
import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { main } from "vibelang-lang-cli"
import { captureIo } from "vibelang-lang-cli/testing"

const run = (root, argv) => {
  const r = spawnSync(process.execPath, argv, { cwd: root, encoding: "utf8", timeout: 600_000 })
  return { exit: r.status, out: `${r.stdout}${r.stderr}`.trim() }
}

/** Runs (a) to (d) in `root` (a scratch copy of the language). */
export async function evalReplay(root, loaded) {
  const name = loaded.language.name, dir = join(root, "evals"), require = createRequire(join(root, "package.json"))
  const io = captureIo(root), exit = await main(["eval-file", "--write", "evals", "--record"], io)
  const evalFile = join(dir, `${name}.eval.vibe`), recording = join(dir, `${name}.eval.recording.json`), cases = join(dir, `${name}.eval.cases.json`)
  const binary = (await import(pathToFileURL(require.resolve("vibelang/binary")).href)).findBinary()
  const typecheck = spawnSync(binary, ["-p", join(dir, "tsconfig.json"), "--noEmit", "--pretty", "false"], { encoding: "utf8" })
  const vibelang = join(dirname(require.resolve("vibelang/package.json")), "bin", "vibelang")
  const replay = run(dir, [vibelang, "eval", evalFile])
  const fixture = existsSync(recording) ? JSON.parse(readFileSync(recording, "utf8")) : { calls: [] }, first = JSON.parse(readFileSync(cases, "utf8"))[0]
  const call = fixture.calls.find((c) => c.response?.some((p) => p.type === "text" && p.text === first.reference))
  for (const part of call?.response ?? []) if (part.type === "text") part.text = first.mutant
  writeFileSync(recording, `${JSON.stringify(fixture, null, 2)}\n`)
  const flipped = run(dir, [vibelang, "eval", evalFile])
  return {
    typecheck: { exit: typecheck.status, output: `${typecheck.stdout ?? ""}${typecheck.stderr ?? ""}`.trim() },
    record: {
      exit, how: "vibe-lang eval-file --write evals --record: <name>.eval.record.mjs runs the suite under Test.record over a scripted LanguageModel layer (LanguageModel.make answering each prompt with its reference program), then vibelang eval --update",
      calls: fixture.calls.length, output: `${io.out.join("")}${io.err.join("")}`.trim(),
    },
    baselineWritten: existsSync(join(dir, `${name}.eval.baseline.json`)),
    replay,
    flipped: { case: first.name, ...flipped, found: call !== undefined },
  }
}
