import { spawn } from "node:child_process"
import { resolve } from "node:path"
import { isatty } from "node:tty"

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
  // A terminal sends Ctrl-C to every process in the foreground, so the program
  // already has it. A second one would end a once("SIGINT") cleanup midway.
  const terminal = [0, 1, 2].some((fd) => isatty(fd))
  const handlers = new Map(
    ["SIGINT", "SIGTERM", "SIGHUP"].map((signal) => [
      signal,
      () => {
        if (signal !== "SIGINT" || !terminal) child.kill(signal)
      }
    ])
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
