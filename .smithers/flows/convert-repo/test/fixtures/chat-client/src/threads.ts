// The chat client's model: a provider answers threads, and a thread holds turns.

export type Role = "user" | "assistant"

export interface Provider {
  readonly id: string
  readonly model: string
}

export interface Thread {
  readonly id: string
  readonly title?: string
  readonly provider: Provider
}

export interface Turn {
  readonly id: string
  readonly thread: Thread
  readonly role: Role
  readonly text: string
}

export class TurnRejected extends Error {}

/** Sends a user turn to the thread's provider and returns the provider's answer as the next turn. */
export function sendTurn(turn: Turn, answer: (text: string) => string): Turn {
  if (turn.role !== "user") throw new TurnRejected("Only a user turn is sent to the provider.")
  return { id: `${turn.id}-reply`, thread: turn.thread, role: "assistant", text: answer(turn.text) }
}
