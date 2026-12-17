// A changed plugin can have an arbitrarily deep ESM import graph. Restart the
// watch worker to load that graph afresh while the CLI keeps its stdio open.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import ts from "typescript"
import { buildSolution, watchSingle } from "./build.mjs"

if (!isMainThread && workerData?.vibelangWatch) {
  const observed = new Set()
  const observe = (path) => {
    if (!observed.has(path)) {
      observed.add(path)
      parentPort.postMessage({ observe: path })
    }
  }
  try {
    const { args, build } = workerData
    const notify = () => parentPort.postMessage({ restart: true })
    process.exitCode = build
      ? await buildSolution(args, true, observe, notify)
      : await watchSingle(args, observe, notify)
  } catch (error) {
    console.error("vibe: " + error.message)
    process.exitCode = 1
  }
}

export function startWatch(args, build) {
  let worker,
    timer,
    restarting = false
  const watchers = new Map()
  function start() {
    worker = new Worker(new URL(import.meta.url), { workerData: { vibelangWatch: true, args, build } })
    worker.on("message", ({ observe: path, restart: requested }) => {
      if (requested) {
        scheduleRestart()
        return
      }
      if (watchers.has(path)) return
      watchers.set(
        path,
        ts.sys.watchFile(path, scheduleRestart, 250, { watchFile: ts.WatchFileKind.FixedPollingInterval })
      )
    })
    worker.on("error", (error) => {
      console.error("vibe: " + error.message)
      process.exitCode = 1
    })
    worker.on("exit", (code) => {
      if (!restarting) process.exitCode = code
      if (!watchers.size) clearTimeout(timer)
    })
  }
  function scheduleRestart() {
    clearTimeout(timer)
    timer = setTimeout(restart, 100)
  }
  async function restart() {
    if (restarting) return
    restarting = true
    await worker.terminate()
    for (const watcher of watchers.values()) watcher.close()
    watchers.clear()
    restarting = false
    ts.sys.write("VibeLang project configuration changed. Restarting watch.\n")
    start()
  }
  start()
}
