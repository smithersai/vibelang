// Publish's destination keeps the first delivery of a key, even when a later
// delivery picks a draft name that is already taken by a file linked to the
// stored receipt: the state a concurrent delivery of the same key is in
// between linking its draft and removing it. Run `bun run build` first.
import assert from "node:assert/strict"
import { linkSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as NodeServices from "@effect/platform-node/NodeServices"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Random from "effect/Random"
import * as Crypto from "vibelang-runtime/experimental/Crypto"
import { deliver, Workspace } from "../dist/main.js"

const directory = mkdtempSync(join(tmpdir(), "agent-workflow-deliver-"))
const destination = join(directory, "published")
const services = Layer.mergeAll(NodeServices.layer, Crypto.layerWebCrypto, Layer.succeed(Workspace, { directory, fault: "" }))
const seed = "collide"
const run = (effect) => Effect.runPromise(Effect.provide(effect, services))
const seeded = (effect) => run(Random.withSeed(effect, seed))
const receipts = () => readdirSync(destination).filter((name) => name.endsWith(".json"))
const drafts = () => readdirSync(destination).filter((name) => name.endsWith(".tmp"))

try {
  assert.deepEqual(await seeded(deliver("publish:report", "ada")), { delivered: true, reviewer: "ada" })
  const [receipt] = receipts()
  const file = join(destination, receipt)
  const stored = readFileSync(file, "utf8")
  assert.deepEqual(JSON.parse(stored), { key: "publish:report", reviewer: "ada" })
  assert.deepEqual(drafts(), [])

  // The draft name a delivery with this seed picks first, taken by a link to
  // the stored receipt.
  const taken = `${receipt}.${await seeded(Random.nextIntBetween(0, 1_000_000_000))}.tmp`
  linkSync(file, join(destination, taken))

  assert.deepEqual(await seeded(deliver("publish:report", "grace")), { delivered: false, reviewer: "ada" })
  assert.equal(readFileSync(file, "utf8"), stored, "a second delivery must not rewrite the first receipt")
  assert.equal(readFileSync(join(destination, taken), "utf8"), stored)
  assert.deepEqual(drafts(), [taken], "the delivery removes its own draft and no other file")
  console.log("ok a delivery whose draft name is taken picks another and leaves the first receipt as it was")

  // Deliveries of one key at once: one is the publication, all read it back.
  const reviewers = Array.from({ length: 16 }, (_, index) => `reviewer-${index}`)
  const results = await run(Effect.all(reviewers.map((reviewer) => deliver("publish:other", reviewer)), { concurrency: "unbounded" }))
  assert.equal(results.filter((result) => result.delivered).length, 1)
  assert.deepEqual(new Set(results.map((result) => result.reviewer)).size, 1)
  assert.equal(receipts().length, 2)
  assert.deepEqual(drafts(), [taken])
  console.log("ok sixteen deliveries of one key at once left one publication, and each read back the same reviewer")
} finally {
  rmSync(directory, { recursive: true, force: true })
}
