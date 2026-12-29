import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import { predictions } from "../native/release.mjs"

const site = fileURLToPath(new URL("../../site/", import.meta.url))
const modules = process.env.VIBELANG_BROWSER_MODULES ?? join(site, "node_modules")
const require = createRequire(join(modules, "verify.cjs"))
const { chromium } = require("playwright")
const { evaluate } = await import(pathToFileURL(require.resolve("@mdx-js/mdx")).href)
const { renderToStaticMarkup } = require("react-dom/server")
const { createElement } = require("react")
const { build } = require("esbuild")
const expected = predictions("Layout")
const read = file => readFileSync(join(site, file), "utf8")
let browser

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
})
after(() => browser?.close())

async function open(t, html) {
  const page = await browser.newPage({ reducedMotion: "reduce" })
  t.after(() => page.close())
  page.setDefaultTimeout(5000)
  const css = ["src/design/paper.css", "src/design/vocs.css", "src/pages/_root.css"]
    .map(read).join("\n").replace(/^@import .+$/gm, "")
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname
    if (path === "/") return route.fulfill({ contentType: "text/html", body:
      '<!doctype html><meta charset="utf-8"><style>' + css +
      'body{margin:0 24px;font-family:Geist} h2,pre,p{margin:0} code{font-family:GeistMono;font-size:14px}</style>' + html })
    if (/^\/fonts\/Geist(?:Mono)?\.woff2$/.test(path)) {
      return route.fulfill({ contentType: "font/woff2", path: join(site, "public", path) })
    }
    return route.abort()
  })
  await page.goto("https://layout.invalid/")
  await page.evaluate(() => document.fonts.ready.then(() => true))
  return page
}

test("the homepage preserves content gaps and fits the available column across breakpoints", async t => {
  const source = read("src/index.mdx")
  assert.equal(read("src/pages/index.mdx"), source)
  const { default: Home } = await evaluate(source.replace(/^---\n[\s\S]*?\n---\n/, ""), require("react/jsx-runtime"))
  const page = await open(t, renderToStaticMarkup(createElement(Home)))
  for (const [width, column] of expected.columns) {
    await page.setViewportSize({ width, height: 900 })
    const layout = await page.locator(".vibe-home").evaluate(home => {
      const content = home.querySelector(".vibe-home__content")
      const code = home.querySelector("pre")
      const blocks = [...content.querySelectorAll("h2, pre, p")].map(element => element.getBoundingClientRect())
      return {
        width: code.getBoundingClientRect().width,
        gaps: blocks.slice(1).map((box, i) => box.top - blocks[i].bottom),
        overflow: code.scrollWidth - code.clientWidth,
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
        wrap: getComputedStyle(code.querySelector("code")).whiteSpace
      }
    })
    const detail = width + "px " + JSON.stringify(layout)
    assert.equal(layout.width, column, detail)
    assert.ok(layout.gaps.length >= 5 && layout.gaps.every(value => value >= 12), detail)
    assert.ok(layout.overflow <= 1 && layout.pageOverflow <= 1, detail)
    if (width <= 400) assert.equal(layout.wrap, "pre-wrap", detail)
  }
})

// Mount the real React copy controls. Isolate unrelated choice buttons
// so this check needs neither Vocs nor the Effect UI development package.
async function controls(t) {
  const page = await open(t, '<main id="host"></main>')
  const result = await build({
    stdin: { resolveDir: join(site, "src/components"), loader: "tsx", contents: [
      'import { createRoot } from "react-dom/client"',
      'import { CopyPromptButton } from "./CopyPromptButton.tsx"',
      'import { EffectUiDocsCompare } from "./EffectUiDocsCompare.tsx"',
      'createRoot(document.querySelector("#host")).render(<><CopyPromptButton/><EffectUiDocsCompare/></>)'
    ].join("\n") },
    write: false, bundle: true, jsx: "automatic", nodePaths: [modules],
    define: { "process.env.NODE_ENV": '"production"' },
    plugins: [{ name: "isolate-choices", setup(plugin) {
      plugin.onLoad({ filter: /[/\\]comparisonChoices\.ts$/ }, () => ({
        contents: "export const chapterChoices = () => [], modeChoices = () => [], nextMode = x => x"
      }))
    } }]
  })
  await page.evaluate(() => {
    window.pending = []
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: text => new Promise((resolve, reject) =>
        window.pending.push({ text, resolve, reject })) }
    })
  })
  await page.addScriptTag({ content: result.outputFiles[0].text })
  await page.locator(".vibelang-copy-prompt").waitFor()
  return page
}

test("mobile copy feedback is announced in the button when the preview is hidden", async t => {
  const page = await controls(t)
  const button = page.locator(".vibelang-copy-prompt")
  assert.equal(await button.getAttribute("aria-live"), "polite")
  assert.equal(await button.getAttribute("aria-atomic"), "true")
  for (const width of [320, 400, 560, 561, 768]) {
    await page.setViewportSize({ width, height: 900 })
    assert.equal(await page.locator(".vibelang-copy-prompt__preview").isVisible(), width > 560)
    for (const colorScheme of ["light", "dark"]) {
      await page.emulateMedia({ colorScheme })
      // Use canvas to convert computed CSS colors, including color-mix, to sRGB.
      for (const hovered of [false, true]) {
        if (hovered) await button.hover()
        else await page.mouse.move(0, 0)
        const ratio = await button.evaluate(element => {
          const canvas = document.createElement("canvas").getContext("2d")
          const luminance = css => {
            canvas.clearRect(0, 0, 1, 1)
            canvas.fillStyle = css
            canvas.fillRect(0, 0, 1, 1)
            const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data
            if (a !== 255) throw new Error("expected opaque color " + css)
            const linear = c => {
              const v = c / 255
              return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
            }
            return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
          }
          const style = getComputedStyle(element)
          const fg = luminance(style.color)
          const bg = luminance(style.backgroundColor)
          return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
        })
        assert.ok(ratio >= 4.5, JSON.stringify({ width, colorScheme, hovered, ratio }))
      }
      for (const ok of [false, true]) {
        await button.click()
        const text = await page.evaluate(ok => {
          const item = window.pending.shift()
          ok ? item.resolve() : item.reject(new Error("denied"))
          return item.text
        }, ok)
        assert.match(text, /vibelang\.sh\/setup\.md/)
        await button.filter({ hasText: ok ? "Prompt copied" : "Copy failed. Try again" }).waitFor()
        const box = await button.boundingBox()
        assert.ok(box.height >= 44 && box.x >= 0 && box.x + box.width <= width)
      }
    }
  }
})

test("only the latest TypeScript or Vibe clipboard request determines feedback", async t => {
  const page = await controls(t)
  const buttons = page.locator("#domain-and-services button").filter({ hasText: /^(Copy |Copied)/ })
  assert.equal(await buttons.count(), 2)
  assert.equal(expected.outcomes.length, 8)
  // The button must vary independently of both results and their completion order.
  for (const latest of [0, 1]) for (const [mask, states] of expected.outcomes.entries()) {
    await buttons.nth(1 - latest).click()
    await buttons.nth(latest).click()
    const order = mask & 4 ? [1, 0] : [0, 1]
    for (const [step, index] of order.entries()) {
      await page.evaluate(({ index, ok }) => {
        const item = window.pending[index]
        if (ok) item.resolve()
        else item.reject(new Error("denied"))
        return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))
      }, { index, ok: Boolean(mask & (1 << index)) })
      const labels = ["Copy TS", "Copy Vibe"]
      if (states[step] !== null) labels[latest] = states[step] ? "Copied" : "Copy failed. Try again"
      assert.deepEqual(await buttons.allTextContents(), labels, "button " + latest + " mask " + mask + " step " + step)
    }
    await page.evaluate(() => { window.pending = [] })
  }
})
