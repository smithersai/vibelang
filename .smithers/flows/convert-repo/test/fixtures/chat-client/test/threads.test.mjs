import assert from "node:assert/strict"
import { test } from "node:test"
import { sendTurn, TurnRejected } from "../src/threads.ts"

const provider = { id: "scripted", model: "scripted-echo" }
const thread = { id: "billing", title: "Billing help", provider }

test("a user turn is answered by the provider", () => {
  const reply = sendTurn({ id: "t1", thread, role: "user", text: "My invoice shows the wrong month." }, (text) => `echo: ${text}`)
  assert.equal(reply.role, "assistant")
  assert.equal(reply.text, "echo: My invoice shows the wrong month.")
})

test("an assistant turn is not sent", () => {
  assert.throws(() => sendTurn({ id: "t2", thread, role: "assistant", text: "Hello" }, (text) => text), TurnRejected)
})
