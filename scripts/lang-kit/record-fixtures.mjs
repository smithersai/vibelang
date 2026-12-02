// Records the shared fixture languages' committed replay recordings (design 13.4): for each example below, a scratch
// copy of its fixture runs `vibe-lang replay <example> --record --live [flags]` through the real bin (the live layers
// are scripted: offline, no credentials), and the recording, its stdout and its flags are copied into
// packages/lang-cli/test/fixtures/<language>/test/replay/. Commands that write never run in the fixture itself.
// With --check nothing is written: it exits 1 when a committed file differs from a fresh recording.
// Needs the checkout runtime in the shared install (sh scripts/lang-kit/install.sh --runtime).
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { fixtures, scratchProject } from "../../packages/lang-cli/test/support/testing.mjs"

export const RECORDED = {
  tweet: [["shower-thought.tweet"], ["launch-thread.tweet", "--schedule"]],
  eth: [["ledger.eth"]],
}
const BIN = fileURLToPath(new URL("../../packages/lang-cli/bin/vibe-lang.mjs", import.meta.url))

/** Records every example of RECORDED in scratch copies; returns { "<language>/test/replay/<file>": text }. */
export function recordFixtures() {
  const files = {}
  for (const [language, examples] of Object.entries(RECORDED)) {
    const scratch = scratchProject({ from: fixtures()[language] })
    try {
      for (const [example, ...flags] of examples) {
        const r = spawnSync(process.execPath, [BIN, "replay", `examples/${example}`, "--record", "--live", ...flags], { cwd: scratch.root, encoding: "utf8", timeout: 300_000 })
        if (r.status !== 0) throw new Error(`${language}: replay examples/${example} --record --live exited ${r.status}\n${r.stdout}${r.stderr}`)
        const name = example.replace(/\.\w+$/, "")
        for (const suffix of [".replay.json", ".stdout.txt", ".flags.json"]) {
          const path = join(scratch.root, "test/replay", name + suffix)
          if (existsSync(path)) files[`${language}/test/replay/${name}${suffix}`] = readFileSync(path, "utf8")
        }
      }
    } finally {
      scratch.cleanup()
    }
  }
  return files
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes("--check"), root = join(fixtures().tweet, ".."), stale = []
  for (const [path, text] of Object.entries(recordFixtures())) {
    const target = join(root, path)
    if (check) {
      if (!existsSync(target) || readFileSync(target, "utf8") !== text) stale.push(path)
      continue
    }
    mkdirSync(join(target, ".."), { recursive: true })
    writeFileSync(target, text)
    console.log(`wrote packages/lang-cli/test/fixtures/${path}`)
  }
  if (stale.length) {
    console.error(`stale recordings (re-run node scripts/lang-kit/record-fixtures.mjs):\n${stale.map((p) => `  ${p}`).join("\n")}`)
    process.exit(1)
  }
}
