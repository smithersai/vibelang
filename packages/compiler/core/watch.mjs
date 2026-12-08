// A changed plugin can have an arbitrarily deep ESM import graph. Restart the
// watch worker to load that graph afresh while the CLI keeps its stdio open.
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads"
import ts from "typescript"
import { buildSolution, watchSingle } from "./build.mjs"

if (!isMainThread && workerData?.vibelangWatch) {
  const observed = new Set()
  const observe = path => {
    if (!observed.has(path)) {
      observed.add(path)
      parentPort.postMessage({observe:path})
    }
  }
  try {
    const {args, build} = workerData
    process.exitCode = build ? await buildSolution(args, true, observe) : await watchSingle(args, observe)
  } catch (error) {
    console.error("vibe: " + error.message)
    process.exitCode = 1
  }
}

export function startWatch(args, build) {
  let worker, timer, restarting = false
  const watchers = new Map()
  function start() {
    worker = new Worker(new URL(import.meta.url), {workerData:{vibelangWatch:true, args, build}})
    worker.on("message", ({observe:path}) => {
      if (watchers.has(path)) return
      watchers.set(path, ts.sys.watchFile(path, () => {
        clearTimeout(timer)
        timer = setTimeout(restart, 100)
      }, 250))
    })
    worker.on("error", error => { console.error("vibe: " + error.message); process.exitCode = 1 })
    worker.on("exit", code => {
      if (!restarting) process.exitCode = code
      if (!watchers.size) clearTimeout(timer)
    })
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
