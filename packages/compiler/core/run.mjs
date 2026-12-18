import { spawn } from "node:child_process"
import { resolve } from "node:path"

export async function runCommand(args) {
  let [entry, ...scriptArgs] = args
  if (entry === "--") {
    ;[entry, ...scriptArgs] = scriptArgs
  } else if (!entry || entry === "-h" || entry === "--help") {
    console.log("Usage: vibe run <entry> [args...]")
    return entry ? 0 : 2
  }
  if (!entry) {
    console.log("Usage: vibe run <entry> [args...]")
    return 2
  }
  const register = new URL("./run-register.mjs", import.meta.url).href
  const child = spawn(
    process.execPath,
    ["--enable-source-maps", "--import", register, "--", resolve(entry), ...scriptArgs],
    {
      stdio: "inherit"
    }
  )
  const handlers = new Map(
    ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => [signal, () => child.kill(signal)])
  )
  for (const [signal, handler] of handlers) process.on(signal, handler)
  let result
  try {
    result = await new Promise((done, fail) => {
      child.once("error", fail)
      child.once("exit", (code, signal) => done({ code, signal }))
    })
  } finally {
    for (const [signal, handler] of handlers) process.off(signal, handler)
  }
  if (result.signal) process.kill(process.pid, result.signal)
  return result.code ?? 1
}
