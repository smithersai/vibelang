// The `mcp` command and the server's static surface (design 10.8, 11.2, feature 7): the command equals its
// COMMAND_TABLE row, usage errors exit 2 before anything starts, the tool list is fixed and holds no fix tool, and
// the attempts ranking is deterministic.
import assert from "node:assert/strict"
import { test } from "node:test"
import { COMMAND_TABLE, main } from "vibelang-lang-cli"
import { captureIo, tweetFixture } from "vibelang-lang-cli/testing"
import { extension } from "../src/ext/mcp.mjs"
import { rankAttempts, TOOL_NAMES } from "../src/mcp/index.mjs"
import T from "../src/mcp/text.json" with { type: "json" }

test("the mcp command equals its COMMAND_TABLE row", () => {
  const row = COMMAND_TABLE.find((c) => c.name === "mcp")
  const [command] = extension.commands
  assert.equal(extension.id, "mcp")
  assert.equal(extension.commands.length, 1)
  assert.deepEqual({ ...command, run: undefined }, { ...row, run: undefined })
  assert.equal(command.usage, "mcp [--stdio] [--http <port>] [--run] [--live]")
  assert.equal(command.home, "vibelang-lang-agent")
})

test("the eight tools of design feature 7, each described and typed; none applies a fix", () => {
  assert.deepEqual(TOOL_NAMES, ["check", "run", "explain", "definition", "attempts", "context", "grammar", "skill"])
  assert.deepEqual(Object.keys(T.tools), TOOL_NAMES)
  assert.deepEqual(Object.keys(T.params), TOOL_NAMES)
  for (const name of TOOL_NAMES) assert.doesNotMatch(name, /fix|codemod|migrate|apply/)
  assert.match(T.tools.attempts, /Applies no fix/)
})

test("usage errors exit 2 and start no server", async () => {
  for (const argv of [["mcp", "--live"], ["mcp", "--stdio", "--http", "4000"], ["mcp", "--http", "0"], ["mcp", "--http", "70000"], ["mcp", "--http", "1.5"]]) {
    const io = captureIo(tweetFixture())
    const code = await main(argv, io, { extensions: [extension] })
    assert.equal(code, 2, argv.join(" "))
    assert.match(io.err.join(""), /Usage: vibe-lang mcp \[--stdio\] \[--http <port>\] \[--run\] \[--live\]/)
  }
})

test("attempts ranking: ok first, then fewer errors, fewer rule violations, fewer tokens, lower index", () => {
  const row = (index, ok, errors, ruleViolations, tokens) => ({ index, ok, errors, ruleViolations, tokens })
  const rows = [row(0, false, 1, 1, 5), row(1, false, 1, 0, 50), row(2, true, 0, 0, 90), row(3, true, 0, 0, 20), row(4, false, 3, 0, 1), row(5, true, 0, 0, 20)]
  assert.deepEqual(rankAttempts(rows), [3, 5, 2, 1, 0, 4])
  assert.deepEqual(rankAttempts([...rows].reverse()), [3, 5, 2, 1, 0, 4])
  assert.deepEqual(rankAttempts([]), [])
})
