// Shared by the mcp-*.test.mjs files and scripts/lang-kit/proof/mcp.mjs: scratch copies of the two fixture
// languages, a recorded example in each, live layers that die, and the inputs every tool is called with.
import { copyFileSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { main } from "vibelang-lang-cli"
import { captureIo, fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { extension as replay } from "vibelang-lang-dev/ext/replay"

export { startServer, BIN } from "./client.mjs"

/** Per fixture language: the recorded example, the seeded-defect case, the dying live layer and tool inputs. */
export const LANGUAGES = {
  tweet: {
    example: "examples/shower-thought.tweet", bad: "cases/bad.tweet", dying: ["tweet-Services.dying.vibe", "src/Services.vibe"], reached: "live Grok reached",
    // A changed request (max 240 -> 200), so the recorded step no longer matches.
    unrecorded: (s) => s.replace("max 240", "max 200"),
    explain: ["LK0101", "TW2201"], definition: "tweet", focus: "TweetSpec", profile: "form:voice",
    clean: 'voice Ada {\n  about "Writes compilers."\n}\n',
    defects: ['voice Ada {\n  colour "red"\n}\n', 'thought T "x"\ntweet Big from T {\n  max 5000\n}\nschedule S {\n  post Big\n  at "soon"\n}\n'],
  },
  eth: {
    example: "examples/ledger.eth", bad: "cases/bad.eth", dying: ["eth-Ledger.dying.vibe", "src/Ledger.vibe"], reached: "live Ledger reached",
    unrecorded: (s) => s.replace('"0x00000000000000000000000000000000000000a1"', '"0x00000000000000000000000000000000000000b2"'),
    explain: ["LK0110", "ES2101"], definition: "Pay", focus: "CoinToken", profile: "forms",
    clean: "object Wallet {\n  key address\n  prop limit: bigint = 5 ether\n}\n",
    defects: ["object Wallet {\n  key address\n  prop limit: bigint = 1.5 days\n}\n", "contract Broken solidity {\n  uint256 public n;\n  // scripted-error: 2:3 ParserError: Expected ';'\n}\nobject Backed {\n  key string\n  implements Broken\n}\n"],
  },
}

/** `contract F from "./x.sol"` in the eth slice is a file input; the tweet language has no file inputs at all. */
export const FROM_FILE = { tweet: 'thought T "x"\ntweet A from "./x.sol" {\n}\n', eth: 'contract F from "./x.sol"\n' }

export const source = (lang, path) => readFileSync(join(fixtures()[lang], path), "utf8")
export const scratch = (lang) => scratchProject({ from: fixtures()[lang] })

/** Records the language's example with `vibe-lang replay --record --live` (the replay extension), then makes every live handler die. */
export async function recordThenKillLive(lang, root) {
  const io = captureIo(root), l = LANGUAGES[lang]
  const code = await main(["replay", l.example, "--record", "--live"], io, { extensions: [replay] })
  if (code !== 0) throw new Error(`recording ${l.example} failed (${code}):\n${io.err.join("")}${io.out.join("")}`)
  copyFileSync(new URL(`./${l.dying[0]}`, import.meta.url), join(root, l.dying[1]))
  const name = l.example.replace(/^examples\//, "").replace(/\.\w+$/, "")
  return { fixture: `test/replay/${name}.replay.json`, stdout: readFileSync(join(root, "test/replay", `${name}.stdout.txt`), "utf8"), log: io.err.join("") }
}
