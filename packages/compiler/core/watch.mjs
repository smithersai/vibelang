// A changed plugin can have an arbitrarily deep ESM import graph. Restart the
// watch worker to load that graph afresh while the CLI keeps its stdio open.
import { resolve } from "node:path"
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import ts from "typescript"
import { buildSolution, watchSingle } from "./build.mjs"

if (!isMainThread && workerData?.vibelangWatch) {
  const observed = new Set()
  const observe = (rawPath) => {
    const path = resolve(rawPath)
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
    console.error("vibe: " + (error?.message ?? String(error)))
    process.exitCode = 1
  }
}

export function startWatch(args, build) {
  let worker,
    timer,
    restarting = false,
    restartPending = false,
    stopping = false
  const watchers = new Map()
  function closeWatchers() {
    for (const watcher of watchers.values()) watcher.close()
    watchers.clear()
  }
  function start() {
    if (stopping) return
    worker = new Worker(new URL(import.meta.url), { workerData: { vibelangWatch: true, args, build } })
    worker.on("message", ({ observe: path, restart: requested }) => {
      if (stopping) return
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
      console.error("vibe: " + (error?.message ?? String(error)))
      process.exitCode = 1
    })
    worker.on("exit", (code) => {
      if (!restarting && !stopping) process.exitCode = code
      if (!watchers.size) clearTimeout(timer)
    })
  }
  function scheduleRestart() {
    if (stopping) return
    if (restarting) {
      restartPending = true
      return
    }
    clearTimeout(timer)
    timer = setTimeout(restart, 100)
  }
  async function restart() {
    clearTimeout(timer)
    timer = undefined
    if (stopping) return
    if (restarting) {
      restartPending = true
      return
    }
    restarting = true
    restartPending = false
    await worker.terminate()
    closeWatchers()
    restarting = false
    if (stopping) return
    process.exitCode = 0
    ts.sys.write("VibeLang project configuration changed. Restarting watch.\n")
    start()
    if (restartPending) {
      restartPending = false
      scheduleRestart()
    }
  }
  function stop(signal) {
    if (stopping) return
    stopping = true
    clearTimeout(timer)
    closeWatchers()
    Promise.resolve(worker?.terminate()).finally(() => {
      process.kill(process.pid, signal)
    })
  }
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => stop(signal))
  start()
}
