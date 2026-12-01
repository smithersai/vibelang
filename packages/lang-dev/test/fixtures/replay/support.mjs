// Shared by the replay-*.test.mjs files: scratch copies of the fixture languages on the checkout runtime.
import { readFileSync } from "node:fs"
import { main } from "vibelang-lang-cli"
import { captureIo, ethFixture, scratchProject, tweetFixture } from "vibelang-lang-cli/testing"
import { extension } from "../../../src/ext/replay.mjs"

const here = (name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8")

/**
 * A scratch copy of a fixture language whose vibelang-runtime is the checkout build (install.sh --runtime-next).
 * `experimental` adds the tsconfig opt-in the driver's Test import needs; `services` swaps in a variant of the tweet
 * fixture's src/Services.vibe ("counting" reports live calls on stderr, "dying" dies in every live handler).
 */
export function scratch(language, options = {}) {
  const files = { ...options.files }
  // The fixtures' own tsconfig.json carries the opt-in since reconcile-1; `experimental: false` removes it again.
  if (options.experimental !== false) files["tsconfig.json"] = here("tsconfig.json")
  else files["tsconfig.json"] = here("tsconfig.json").replace(/\n {2}"vibe": \{ "experimental": \["builtins"\] \},/, "")
  if (options.services) files["src/Services.vibe"] = here(`Services.${options.services}.vibe`)
  return scratchProject({ from: language === "eth" ? ethFixture() : tweetFixture(), runtime: options.runtime ?? "next", files })
}

/** Runs the kit's `main` in `root` with only the replay extension installed. */
export async function cli(root, argv) {
  const io = captureIo(root)
  const code = await main(argv, io, { extensions: [extension] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}

export const count = (text, needle) => text.split(needle).length - 1
export { extension }
