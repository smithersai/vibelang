import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { describeVip, loadVips } from "../../site/scripts/vip-docs.mjs"

function generate(t, labels) {
  const root = mkdtempSync(join(tmpdir(), "label-roundtrip-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const folder = join(root, "design", "vips")
  mkdirSync(folder, { recursive: true })
  const rows = ["# Improvement proposals"]
  for (const { number, title, sidebar } of labels) {
    const file = String(number).padStart(4, "0") + "-sample.md"
    rows.push("| [" + number + "](" + file + ") | " + sidebar + " | accepted |")
    writeFileSync(join(folder, file), "# VIP-" + number + ": " + title + "\n")
  }
  writeFileSync(join(folder, "README.md"), rows.join("\n") + "\n")
  return loadVips(root)
}

test("VIP-80 displays literal backticks and preserves each source's capitalization", t => {
  const literal = "sql`...`"
  const marked = "`sql\\`...\\``"
  const title = "VIP-80: Compile-Time Checked " + literal + " Tagged Template Queries"
  const generated = generate(t, [{
    number: 80, title: "Compile-Time Checked " + marked + " Tagged Template Queries",
    sidebar: "Compile-time checked " + marked + " tagged template queries"
  }])
  const page = generated.pages.get("0080-sample.mdx")
  assert.equal(JSON.parse(page.split("\n")[1].slice("title: ".length)), title)
  assert.equal(JSON.parse(page.split("\n")[2].slice("description: ".length)), describeVip("0080-sample.md", title))
  assert.equal(generated.sidebar.items[1].items[0].text, "80. Compile-time checked " + literal + " tagged template queries")
  assert.equal(generated.markdown()[1].title, title)
})

test("escaped delimiters survive across the sidebar, MDX metadata and Markdown export", t => {
  const alphabet = ["a", "λ", " ", "`", "|", "{", "}", "😀"]
  let seed = 80
  const labels = Array.from({ length: 128 }, (_, i) => {
    let plain = "sql"
    for (let j = 0; j < i % 31; j++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      plain += alphabet[seed >>> 29]
    }
    plain += "!"
    const marked = "`" + plain.replace(/[`|]/g, "\\$&") + "`"
    return { number: i + 1, title: marked, sidebar: marked, plain }
  })
  const model = new URL("../lean/Labels.lean", import.meta.url)
  const expected = JSON.parse(execFileSync("lean", ["-DwarningAsError=true", "--run", fileURLToPath(model)], {
    cwd: new URL(".", model), encoding: "utf8", input: JSON.stringify(labels.map(item => item.title)) + "\n"
  }))
  assert.deepEqual(expected, labels.map(item => item.plain))
  const generated = generate(t, labels)
  const sidebar = generated.sidebar.items[1].items
  const markdown = generated.markdown()
  assert.equal(sidebar.length, expected.length)
  assert.equal(markdown.length, expected.length + 1)
  for (const [i, plain] of expected.entries()) {
    const title = "VIP-" + (i + 1) + ": " + plain
    assert.equal(sidebar[i].text, (i + 1) + ". " + plain)
    assert.equal(markdown[i + 1].title, title)
    const route = markdown[i + 1].path.replace(/^vips\//, "").replace(/\.md$/, ".mdx")
    const page = generated.pages.get(route)
    assert.equal(JSON.parse(page.split("\n")[1].slice("title: ".length)), title)
  }
})
