#!/usr/bin/env node
// A deterministic agent that speaks the Agent Client Protocol (ACP) on its
// stdio: one JSON-RPC 2.0 message per line. It does what the instruction
// lines of its prompt say, in order, so a test of an ACP client drives a real
// process with real streams and real file edits, and no model. It has no
// dependencies. Adapted from the test agent of Smithers' agent package.
//
// Instructions, one per line of the prompt (other lines are ignored):
//   write `FILE` `TEXT`        writes TEXT to FILE, relative to the session's cwd
//   add the line `X` to `FILE` appends X and a newline to FILE
//   delete `FILE`              removes FILE
//   say `TEXT`                 sends TEXT as message text
//   say env NAME               sends the value of environment variable NAME
//   say cwd                    sends the process's working directory
//   ask permission             asks session/request_permission and says which option the client chose
//   read a file                asks the client fs/read_text_file and says the error code it got
//   open a terminal            asks the client terminal/create and says the error code it got
//   say garbage                writes a line that is not JSON, an update that is not one, a response to
//                              nothing and an unknown notification, then goes on
//   refuse                     ends the turn with stop reason refusal
//   run out                    ends the turn with stop reason max_tokens
//   answer badly               answers the prompt with a stop reason the protocol does not have
//   fail the prompt            answers the prompt with JSON-RPC error -32000, as a missing login does
//   exit                       the process exits with code 3 in the middle of the turn
//   wait                       never ends the turn; session/cancel ends it with stop reason cancelled
//   wait forever               never ends the turn, whatever the client asks
//   say `TEXT` N times         sends TEXT as message text N times, as one chunk
//   say `TEXT` as another session  sends TEXT as message text of a session the client never opened
//   write an endless line      writes 17,000,000 characters with no end of line, and never ends the turn
//   answer with no id          answers with a JSON-RPC error whose id is null, as an agent that could not
//                              read a request does, and never ends the turn
//
// ACP_AGENT_PID_FILE names a file the agent writes its pid to, so a test can
// check that the process is gone. ACP_AGENT_CANCEL_FILE names a file it
// writes when it is asked to cancel. ACP_AGENT_MODE=bad-initialize answers
// initialize with no protocol version, other-version answers with protocol
// version 2, mute answers nothing and stays alive, and stubborn ignores the
// signal that asks it to stop.
//
// ACP_AGENT_SESSIONS names a directory, and makes the agent one that can load
// a session again: it says so at initialize, keeps each session there (its
// cwd and how many instruction lines it has begun), answers session/load for
// a session it finds there by replaying what it said, and, as an agent that
// has its history does, skips in a loaded session the instructions it had
// already begun. It appends `new <id>` or `load <id>` to `log` in that
// directory.
//
// ACP_AGENT_DELAY_MS makes it wait that long before it answers initialize,
// and again before it answers session/new or session/load.
// ACP_AGENT_SETUP_FILE names a file it writes in the session's cwd while it
// makes a session, as a CLI that sets itself up does. ACP_AGENT_LOAD_FAULT
// names a file: while that file exists the process exits when it is asked to
// load a session, as a CLI whose connection drops does; if the file holds
// `error`, the agent instead answers the load with a JSON-RPC internal error
// (-32603) and keeps the session, as a CLI whose store is briefly down does.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { createInterface } from "node:readline"

if (process.env.ACP_AGENT_MODE === "stubborn") {
  // Stays alive after its input closes, and ignores the signal that asks it to stop.
  process.on("SIGTERM", () => {})
  setInterval(() => {}, 1000)
}
if (process.env.ACP_AGENT_PID_FILE) writeFileSync(process.env.ACP_AGENT_PID_FILE, String(process.pid))

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
const update = (sessionId, body) => send({ method: "session/update", params: { sessionId, update: body } })
const say = (sessionId, text) => update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } })

const kept = process.env.ACP_AGENT_SESSIONS
const keptFile = (sessionId) => resolve(kept, `${sessionId}.json`)
const keep = (sessionId, state) => kept && writeFileSync(keptFile(sessionId), JSON.stringify(state))
// How many instruction lines each session had begun when it was loaded.
const begun = new Map()

const sessions = new Map()
const asked = new Map()
const waiting = new Map()
let nextRequest = 1000
let nextSession = 1

// A request to the client: resolves with its result, or { error } when it refused.
const ask = (method, params) =>
  new Promise((done) => {
    const id = nextRequest++
    asked.set(id, done)
    send({ id, method, params })
  })

const edit = (sessionId, title, change) => {
  const toolCallId = `call-${nextRequest++}`
  update(sessionId, { sessionUpdate: "tool_call", toolCallId, title, kind: "edit", status: "in_progress" })
  change()
  update(sessionId, { sessionUpdate: "tool_call_update", toolCallId, status: "completed" })
}

const prompt = async (id, sessionId, text) => {
  const cwd = sessions.get(sessionId)
  const end = (stopReason) => send({ id, result: { stopReason } })
  update(sessionId, { sessionUpdate: "user_message_chunk", content: { type: "text", text } })
  // Instruction lines only, so a loaded session's count lines up with the
  // prompt that asks it to continue, whatever that prompt says around them.
  const instructions = text.split("\n").filter((line) => line.includes("`") || line === "wait")
  const done = begun.get(sessionId) ?? 0
  for (const [index, line] of (kept ? instructions : text.split("\n")).entries()) {
    if (kept) {
      if (index < done) continue
      keep(sessionId, { cwd, begun: index + 1 })
    }
    let match
    if ((match = /^write `([^`]+)` `([^`]*)`$/.exec(line))) {
      const file = resolve(cwd, match[1])
      edit(sessionId, "Write a file", () => {
        mkdirSync(dirname(file), { recursive: true })
        writeFileSync(file, match[2])
      })
    } else if ((match = /^add the line `([^`]*)` to `([^`]+)`$/.exec(line))) {
      const file = resolve(cwd, match[2])
      edit(sessionId, "Edit a file", () => {
        mkdirSync(dirname(file), { recursive: true })
        appendFileSync(file, match[1] + "\n")
      })
    } else if ((match = /^delete `([^`]+)`$/.exec(line))) {
      edit(sessionId, "Delete a file", () => rmSync(resolve(cwd, match[1]), { force: true }))
    } else if ((match = /^say `([^`]*)`$/.exec(line))) {
      say(sessionId, match[1])
    } else if ((match = /^say env (\w+)$/.exec(line))) {
      say(sessionId, `${match[1]}=${process.env[match[1]] ?? "(unset)"}`)
    } else if (line === "say cwd") {
      say(sessionId, process.cwd())
    } else if (line === "ask permission") {
      const answer = await ask("session/request_permission", {
        sessionId,
        toolCall: { toolCallId: "call-permission" },
        options: [
          { optionId: "no", name: "Reject", kind: "reject_once" },
          { optionId: "always", name: "Always allow", kind: "allow_always" },
          { optionId: "yes", name: "Allow", kind: "allow_once" }
        ]
      })
      say(sessionId, `permission: ${answer?.outcome?.outcome === "selected" ? answer.outcome.optionId : "cancelled"}`)
    } else if (line === "read a file") {
      const answer = await ask("fs/read_text_file", { sessionId, path: resolve(cwd, "README.md") })
      say(sessionId, `fs/read_text_file: ${answer?.error?.code ?? "served"}`)
    } else if (line === "open a terminal") {
      const answer = await ask("terminal/create", { sessionId, command: "id" })
      say(sessionId, `terminal/create: ${answer?.error?.code ?? "served"}`)
    } else if (line === "say garbage") {
      process.stdout.write("this line is not JSON\n")
      send({ method: "session/update", params: { sessionId, update: "not an update" } })
      send({ id: 424242, result: {} })
      send({ method: "session/unknown_notification", params: {} })
    } else if (line === "refuse") {
      return end("refusal")
    } else if (line === "run out") {
      return end("max_tokens")
    } else if (line === "answer badly") {
      return end("nonsense")
    } else if (line === "fail the prompt") {
      return send({ id, error: { code: -32000, message: "Authentication required: the task was " + text } })
    } else if (line === "exit") {
      process.exit(3)
    } else if (line === "wait forever") {
      return void (await new Promise(() => {}))
    } else if ((match = /^say `([^`]*)` (\d+) times$/.exec(line))) {
      say(sessionId, match[1].repeat(Number(match[2])))
    } else if ((match = /^say `([^`]*)` as another session$/.exec(line))) {
      say("session-of-someone-else", match[1])
    } else if (line === "write an endless line") {
      process.stdout.write("x".repeat(17_000_000))
      return void (await new Promise(() => {}))
    } else if (line === "answer with no id") {
      send({ id: null, error: { code: -32700, message: "Parse error" } })
      return void (await new Promise(() => {}))
    } else if (line === "wait") {
      await new Promise((cancelled) => waiting.set(sessionId, cancelled))
      return end("cancelled")
    }
  }
  say(sessionId, "Done.")
  end("end_turn")
}

createInterface({ input: process.stdin }).on("line", (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    return
  }
  if (message.method === undefined) {
    const done = asked.get(message.id)
    asked.delete(message.id)
    return done?.(message.error === undefined ? message.result : { error: message.error })
  }
  if (process.env.ACP_AGENT_MODE === "mute") return
  const delay = Number(process.env.ACP_AGENT_DELAY_MS ?? 0)
  if (delay > 0 && ["initialize", "session/new", "session/load"].includes(message.method)) {
    return void setTimeout(() => handle(message), delay)
  }
  handle(message)
})

const handle = (message) => {
  const { id, method, params } = message
  if (method === "initialize") {
    return send({
      id,
      result: process.env.ACP_AGENT_MODE === "bad-initialize"
        ? {}
        : {
          protocolVersion: process.env.ACP_AGENT_MODE === "other-version" ? 2 : 1,
          agentCapabilities: { loadSession: kept !== undefined }
        }
    })
  }
  if (method === "session/new") {
    const sessionId = kept ? `session-${process.pid}-${nextSession++}` : `session-${nextSession++}`
    sessions.set(sessionId, params.cwd)
    if (process.env.ACP_AGENT_SETUP_FILE) writeFileSync(resolve(params.cwd, process.env.ACP_AGENT_SETUP_FILE), "set up\n")
    if (kept) {
      mkdirSync(kept, { recursive: true })
      keep(sessionId, { cwd: params.cwd, begun: 0 })
      appendFileSync(resolve(kept, "log"), `new ${sessionId}\n`)
    }
    return send({ id, result: { sessionId } })
  }
  if (method === "session/load" && kept) {
    if (process.env.ACP_AGENT_LOAD_FAULT && existsSync(process.env.ACP_AGENT_LOAD_FAULT)) {
      if (readFileSync(process.env.ACP_AGENT_LOAD_FAULT, "utf8").trim() !== "error") process.exit(4)
      return send({ id, error: { code: -32603, message: "Internal error" } })
    }
    if (!existsSync(keptFile(params.sessionId))) return send({ id, error: { code: -32002, message: "Session not found" } })
    const state = JSON.parse(readFileSync(keptFile(params.sessionId), "utf8"))
    sessions.set(params.sessionId, state.cwd)
    begun.set(params.sessionId, state.begun)
    appendFileSync(resolve(kept, "log"), `load ${params.sessionId}\n`)
    // The history, replayed as the protocol asks.
    say(params.sessionId, "(replayed history)")
    return send({ id, result: null })
  }
  if (method === "session/prompt") {
    return void prompt(id, params.sessionId, params.prompt.map((part) => part.text ?? "").join(""))
  }
  if (method === "session/cancel") {
    if (process.env.ACP_AGENT_CANCEL_FILE) writeFileSync(process.env.ACP_AGENT_CANCEL_FILE, params.sessionId)
    return waiting.get(params.sessionId)?.()
  }
  if (id !== undefined) send({ id, error: { code: -32601, message: "Method not found" } })
}
