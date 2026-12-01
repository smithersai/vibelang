// Docs freshness: writing the release-note ledger (docs-freshness.mjs
// --acknowledge runs this).
//
// Two acknowledgments in one checkout must not both read the ledger before
// either writes it: the later writer would discard the other's entry. A lock
// file beside the ledger is held from the read to the write. The new ledger is
// written to a scratch file and renamed into place, so a run that is killed
// leaves the previous ledger whole, never a truncated one.
import * as fs from "node:fs"
import { join } from "node:path"
import { acknowledge, ledgerPath } from "./docs-freshness-landed.mjs"

/** The file an acknowledgment creates exclusively while it reads and rewrites the ledger. */
export const ledgerLockPath = ledgerPath + ".lock"

/**
 * Acknowledges one area in the ledger of the checkout `ctx` reads (see
 * `acknowledge` in docs-freshness-landed.mjs for `area` and `how`).
 * @param {{ wait?: number, files?: typeof fs }} [options] `wait` is how many
 *   milliseconds to wait for another acknowledgment to finish; `files` replaces
 *   node:fs in tests.
 * @throws {Error} when the lock is still held after `wait`, as it is after a
 *   killed run; the message names the lock file to delete. Whatever fails, the
 *   ledger is either the previous one or the complete new one.
 */
export function recordAcknowledgment(ctx, version, area, how, { wait = 10_000, files = fs } = {}) {
  const target = join(ctx.root, ledgerPath), lock = join(ctx.root, ledgerLockPath)
  const scratch = `${target}.${process.pid}.tmp`
  const deadline = Date.now() + wait
  for (;;) {
    try { files.closeSync(files.openSync(lock, "wx")); break } catch (error) {
      if (error.code !== "EEXIST") throw error
      if (Date.now() >= deadline) throw new Error(`${ledgerLockPath}: another --acknowledge holds the ledger; run this again when it is done, or delete the lock if none is running`)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
  try {
    files.writeFileSync(scratch, acknowledge(ctx, version, area, how))
    files.renameSync(scratch, target)
  } finally {
    fs.rmSync(scratch, { force: true })
    fs.rmSync(lock, { force: true })
  }
}
