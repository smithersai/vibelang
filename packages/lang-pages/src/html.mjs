// Shared parts of the two generated pages: escaping, the page shell with the generated notice, and the example files.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { generatedNotice } from "vibelang-lang-cli"

const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }
export const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ENTITIES[c])
export const slash = (path) => path.split(sep).join("/")
/** JSON data the page script reads; `<` is escaped so no text can close the script element. */
export const jsonScript = (id, value) => `<script type="application/json" id="${id}">${JSON.stringify(value).replace(/</g, "\\u003c")}</script>`

const CSS = readFileSync(new URL("./pages.css", import.meta.url), "utf8")

/** One self-contained HTML document: the notice on line 1, inline CSS, no external request. */
export function page(loaded, title, body) {
  return `<!-- ${esc(generatedNotice(loaded))} -->
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
${CSS}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`
}

/** The language's example programs (examples/*<extension>), sorted, as { path, file (root-relative), source }. */
export function examples(loaded) {
  const dir = join(loaded.root, "examples")
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith(loaded.language.extension)).sort().map((f) => {
    const path = join(dir, f)
    return { path, file: slash(relative(loaded.root, path)), source: readFileSync(path, "utf8") }
  })
}
