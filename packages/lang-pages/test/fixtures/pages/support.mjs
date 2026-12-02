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
