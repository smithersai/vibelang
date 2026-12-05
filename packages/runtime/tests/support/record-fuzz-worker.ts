// A worker thread that builds recorders and makes their calls when told to,
// for experimental-test-record.property.test.ts. It has the process's ID
// and working directory, and globals of its own.
import { parentPort } from "node:worker_threads"
import * as fixtureLock from "../../src/experimental/internal/fixtureLock.js"
import { type FromWorker, recorder, type ToWorker } from "./record-fuzz.ts"

const recorders = new Map<number, ReturnType<typeof recorder>>()
const reply = (message: FromWorker) => parentPort!.postMessage(message)

parentPort!.on("message", async (message: ToWorker) => {
  if (message.type === "build") {
    fixtureLock.configure({ waitMillis: message.waitMillis })
    const made = recorder(message.path, message.delays)
    recorders.set(message.id, made)
    try {
      await made.build()
      reply({ type: "built", id: message.id })
    } catch (error) {
      reply({ type: "built", id: message.id, error: String(error) })
    }
    return
  }
  const made = recorders.get(message.id)!
  recorders.delete(message.id)
  const outcomes = await made.calls(message.calls)
  await made.dispose()
  reply({ type: "done", id: message.id, outcomes })
})
