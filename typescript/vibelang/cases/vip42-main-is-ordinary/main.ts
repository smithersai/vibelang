// @vibe
// VIP-42: an exported zero-parameter main is an ordinary function (VIP-26). expected/main.js pins that the emit adds no runner, and run.mjs that importing the module calls nothing.
export const calls: string[] = []

export function main() {
  calls.push("main")
  return calls.length
}
