// Preloaded with `node --import` by test/restart.mjs into a `park` process:
// once the program prints its "parked: …" line, the process writes it and
// then blocks, still holding the SQLite file, until the test kills it. The
// kill therefore always interrupts a live process at the parked point, never
// one that has already returned and closed its store.
import { writeSync } from "node:fs"

const write = process.stdout.write.bind(process.stdout)
process.stdout.write = (chunk, ...rest) => {
  if (!String(chunk).startsWith("parked: ")) return write(chunk, ...rest)
  writeSync(1, String(chunk))
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  return true
}
