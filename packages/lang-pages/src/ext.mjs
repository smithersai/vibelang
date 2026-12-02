// vibelang-lang-pages/ext: the `explainer` and `playground` commands (equal to their COMMAND_TABLE rows) and the two
// generators of `build`, which write generated/explainer.html and generated/playground.html.
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import TABLE from "vibelang-lang-cli/command-table.json" with { type: "json" }
import { explainerHtml } from "./explainer.mjs"
import { playgroundHtml } from "./playground.mjs"

const PAGES = { explainer: explainerHtml, playground: playgroundHtml }
const target = (name) => `generated/${name}.html`

const command = (name) => ({
  ...TABLE.commands.find((c) => c.name === name),
  async run({ io, flags, load, bin }) {
    const loaded = await load()
    let html
    try {
      html = await PAGES[name](loaded)
    } catch (error) {
      return (io.stderr(`${bin}: ${name}: ${error?.message ?? error}\n`), 1)
    }
    if (!flags.write) return (io.stdout(html), 0)
    const path = join(loaded.root, target(name))
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, html)
    io.stdout(`wrote ${target(name)} (${Buffer.byteLength(html)} bytes)\n`)
    return 0
  },
})

const generator = (name, summary) => ({ id: name, summary, async generate({ loaded }) {
  return [{ path: target(name), content: await PAGES[name](loaded) }]
} })

export const extension = {
  id: "pages",
  commands: [command("explainer"), command("playground")],
  generators: [
    generator("explainer", "generated/explainer.html: the ontology diagram, every form with its checked example, before/after panels and the rules."),
    generator("playground", "generated/playground.html: live lowering and kit diagnostics in the browser, from one static file."),
  ],
}
