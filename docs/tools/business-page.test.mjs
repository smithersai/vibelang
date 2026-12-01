import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

// A team reaches /business from the home page and books one call there. The
// source page, its sidebar entry, its generated route and the home link must
// agree, and every booking link opens the one existing booking page.
const root = process.env.DOCS_CONTRACT_ROOT || fileURLToPath(new URL("../../", import.meta.url))
const read = path => readFileSync(resolve(root, path), "utf8")
const BOOKING = "https://intake.vibelang.sh/book"
const links = text => [...text.matchAll(/\]\(([^()\s]+)\)/g)].map(match => match[1])
const homes = ["site/src/index.mdx", "site/src/pages/index.mdx"]
const pages = ["docs/user/src/business.md", "site/src/pages/business.mdx"]

test("the business page is a sidebar page published at /business", () => {
  assert.match(read("docs/user/inventory.md"), /^- \[VibeLang for your team\]\(src\/business\.md\)$/m)
  assert.match(read("site/sidebar.ts"), /"text": "VibeLang for your team",\s+"link": "\/business"/)
  assert.match(read("site/src/pages/business.mdx"), /^title: "VibeLang for your team"$/m)
})

test("the home page links to /business with the plain call to action and to the booking page", () => {
  for (const path of homes) {
    const home = read(path)
    assert.ok(home.includes("[Explore VibeLang for your team](/business)"), path + ": call to action")
    assert.ok(links(home).includes(BOOKING), path + ": booking link")
  }
})

test("the business page links to the booking page and says what the call is", () => {
  for (const path of pages) {
    const page = read(path)
    assert.ok(links(page).includes(BOOKING), path + ": booking link")
    assert.match(page, /30-minute call/, path)
    assert.match(page, /VibeLang Technical Scoping \(30 min\)/, path)
    assert.match(page, /Discuss your team's current stack and workflow\./, path)
    assert.match(page, /Walk through one candidate use case\./, path)
    assert.match(page, /Agree whether a small pilot makes sense\./, path)
  }
})

test("every booking link is the one booking page, and no page adds an email contact", () => {
  for (const path of [...homes, ...pages]) {
    const text = read(path)
    assert.deepEqual(links(text).filter(href => href.includes("intake.vibelang.sh") && href !== BOOKING), [], path)
    assert.doesNotMatch(text, /mailto:/, path)
  }
})
