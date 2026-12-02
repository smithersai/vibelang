// Test support for the pages suites: the generated HTML's scripts and data, the minimal DOM stub the page script runs
// against in node:vm (written here, no dependency), and the self-containment checks. Not a test file.
import assert from "node:assert/strict"
import { homedir, tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import vm from "node:vm"

export const REPO = fileURLToPath(new URL("../../../../../", import.meta.url)).replace(/\/$/, "")

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"" }
export const unescape = (text) => text.replace(/&(?:amp|lt|gt|quot);/g, (e) => ENTITIES[e])

/** The inline module scripts, in document order, and the JSON data blocks by id. */
export function scripts(html) {
  const modules = [...html.matchAll(/<script type="module">([\s\S]*?)<\/script>/g)].map((m) => m[1])
  const json = Object.fromEntries([...html.matchAll(/<script type="application\/json" id="([^"]+)">([\s\S]*?)<\/script>/g)].map((m) => [m[1], JSON.parse(m[2])]))
  return { modules, json }
}

/** Every element of a class (`<pre class="...">`) with its data attributes and unescaped text, in document order. */
export function elements(html, tag, cls) {
  return [...html.matchAll(new RegExp(`<${tag} class="${cls}"([^>]*)>([\\s\\S]*?)</${tag}>`, "g"))].map((m) => ({
    data: Object.fromEntries([...m[1].matchAll(/data-([\w-]+)="([^"]*)"/g)].map((d) => [d[1], unescape(d[2])])),
    text: unescape(m[2]),
  }))
}

/** A browser-like global for the bundle: the JS built-ins plus the web encoders; no process, require or module. */
export function browserContext(extra = {}) {
  const context = vm.createContext({ TextEncoder, TextDecoder, ...extra })
  assert.equal(vm.runInContext("typeof process + typeof require + typeof module", context), "undefinedundefinedundefined")
  return context
}

/**
 * A minimal DOM over the ids found in the HTML outside the module scripts: getElementById returns elements with
 * value, textContent, innerHTML, className, addEventListener and dispatchEvent. A textarea's value is its text
 * (minus the one leading newline HTML drops), a select's value its first option, a JSON script's textContent its body.
 */
export function domStub(html) {
  const markup = html.replace(/(<script type="module">)[\s\S]*?(<\/script>)/g, "$1$2")
  const byId = new Map()
  for (const [, id] of markup.matchAll(/\bid="([^"]+)"/g)) {
    const m = new RegExp(`<(\\w+)\\b[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</\\1>`).exec(markup)
    const tag = m?.[1] ?? "div", inner = m?.[2] ?? "", listeners = {}
    const element = {
      id, tagName: tag.toUpperCase(), innerHTML: inner, className: "",
      textContent: tag === "script" ? inner : unescape(inner.replace(/<[^>]*>/g, "")),
      value: tag === "textarea" ? unescape(inner).replace(/^\n/, "") : tag === "select" ? unescape(/<option value="([^"]*)"/.exec(inner)?.[1] ?? "") : "",
      addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
      dispatchEvent(event) {
        for (const fn of listeners[event.type] ?? []) fn.call(element, event)
        return true
      },
    }
    byId.set(id, element)
  }
  return { getElementById: (id) => byId.get(id) ?? null, ids: [...byId.keys()] }
}

/** Runs every module script of the page, in order, in one browser-like context with the DOM stub as `document`. */
export function runPage(html, extra = {}) {
  const document = domStub(html), context = browserContext({ document, ...extra })
  vm.runInContext("globalThis.window = globalThis", context)
  for (const code of scripts(html).modules) vm.runInContext(code, context)
  return { context, document, $: (id) => document.getElementById(id) }
}

/** Waits (a macrotask at a time) until `predicate()` holds. */
export async function until(predicate, label, ms = 5000) {
  const end = Date.now() + ms
  while (!predicate()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${label}`)
    await new Promise((r) => setTimeout(r, 2))
  }
}

/** References that would make the browser request something outside the page (none are allowed). */
export function externalReferences(html) {
  const { modules } = scripts(html), markup = html.replace(/(<script type="module">)[\s\S]*?(<\/script>)/g, "$1$2")
  const found = []
  const scan = (text, re) => found.push(...[...text.matchAll(re)].map((m) => m[0]))
  scan(markup, /<(?:link|img|iframe|object|embed|audio|video|source|base)\b[^>]*>/gi)
  scan(markup, /<script\b[^>]*\bsrc=[^>]*>/gi)
  scan(markup, /\b(?:src|href|action|poster|srcset|xlink:href|formaction)\s*=\s*(?:"(?!#)[^"]*"|'(?!#)[^']*'|(?!["'#])[^\s>]+)/gi)
  scan(markup, /url\(\s*["']?(?!#)[^)]*\)/gi)
  scan(markup, /@import\b[^;]*/gi)
  for (const code of modules) {
    scan(code, /\bfetch\(\s*["'`](?!\/playground\/)[^"'`]*/g)
    scan(code, /\bimport\(\s*["'`](?:https?:|\/\/)[^"'`]*/g)
    scan(code, /\.src\s*=\s*["'`](?!\/playground\/)[^"'`]*/g)
    scan(code, /\bnew\s+(?:WebSocket|EventSource|Worker)\(/g)
  }
  return found
}

/** Machine paths that must never appear in a generated page. */
export function absolutePaths(html, ...roots) {
  return [REPO, homedir(), tmpdir(), "/Users/", "/home/", "/private/", "file://", ...roots].filter((p) => p && html.includes(p))
}

/**
 * A page for headless Chrome that loads the explainer in one same-origin iframe per width and measures its real
 * layout, then appends `<pre id="probe">` with one JSON result per width: the colour scheme in effect, the body and
 * diagram colours, the diagram's rendered scale, and `problems` (an element wider than the page outside a scroll
 * container, a box outside the diagram or overlapping another, a line of text outside its box, an edge label outside
 * the diagram, over a box or over another label).
 */
export function explainerProbe(html, widths = [1100, 360]) {
  const attr = html.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
  const frames = widths.map((w) => `<iframe style="width:${w}px;height:2400px;border:0;display:block" onload="this.dataset.loaded=1" srcdoc="${attr}"></iframe>`).join("\n")
  return `<!doctype html>
<html><body style="margin:0">
${frames}
<script type="module">
const box = (b) => ({ x: b.x, y: b.y, r: b.x + b.width, b: b.y + b.height })
const meet = (a, b) => a.x < b.r - 0.5 && b.x < a.r - 0.5 && a.y < b.b - 0.5 && b.y < a.b - 0.5
const inside = (a, b) => a.x >= b.x - 0.5 && a.y >= b.y - 0.5 && a.r <= b.r + 0.5 && a.b <= b.b + 0.5
const out = []
for (const f of document.querySelectorAll("iframe")) {
  while (!f.dataset.loaded) await new Promise((r) => setTimeout(r, 20))
  const d = f.contentDocument, w = f.contentWindow, vw = w.innerWidth, problems = []
  const scrolls = (e) => { for (let a = e.parentElement; a && a !== d.body; a = a.parentElement) if (/auto|scroll|hidden/.test(w.getComputedStyle(a).overflowX)) return true; return false }
  for (const e of d.querySelectorAll("main *")) if (e.getBoundingClientRect().right > vw + 0.5 && !scrolls(e)) problems.push("wider than the page: <" + e.tagName.toLowerCase() + "> " + (e.textContent || "").trim().slice(0, 60))
  const svg = d.querySelector(".diagram svg"), vb = svg.viewBox.baseVal, view = { x: vb.x, y: vb.y, r: vb.x + vb.width, b: vb.y + vb.height }
  const nodes = [...svg.querySelectorAll("g.node")].map((g) => ({ type: g.dataset.type, rect: box(g.querySelector("rect.box").getBBox()), texts: [...g.querySelectorAll("text")] }))
  for (const n of nodes) {
    if (!inside(n.rect, view)) problems.push("box outside the diagram: " + n.type)
    for (const t of n.texts) if (!inside(box(t.getBBox()), n.rect)) problems.push("text outside its box: " + n.type + ": " + t.textContent)
  }
  nodes.forEach((a, i) => nodes.slice(i + 1).forEach((b) => meet(a.rect, b.rect) && problems.push("boxes overlap: " + a.type + ", " + b.type)))
  const labels = [...svg.querySelectorAll("g.edge > text")].map((t) => ({ text: t.textContent, at: box(t.getBBox()) }))
  for (const l of labels) {
    if (!inside(l.at, view)) problems.push("label outside the diagram: " + l.text)
    for (const n of nodes) if (meet(l.at, n.rect)) problems.push("label over a box: " + l.text + " on " + n.type)
  }
  labels.forEach((a, i) => labels.slice(i + 1).forEach((b) => meet(a.at, b.at) && problems.push("labels overlap: " + a.text + ", " + b.text)))
  const style = (sel, p) => w.getComputedStyle(d.querySelector(sel))[p]
  out.push({ width: vw, scrollWidth: d.documentElement.scrollWidth, dark: w.matchMedia("(prefers-color-scheme: dark)").matches, background: style("body", "backgroundColor"), ink: style("body", "color"), boxFill: style(".diagram svg rect.box", "fill"), textFill: style(".diagram svg g.node text:not([class])", "fill"), diagramScale: Math.round((svg.getBoundingClientRect().width / vb.width) * 100) / 100, nodes: nodes.length, labels: labels.length, problems })
}
const pre = document.createElement("pre")
pre.id = "probe"
pre.textContent = JSON.stringify(out)
document.body.appendChild(pre)
</script>
</body></html>
`
}
