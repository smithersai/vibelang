import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import { existsSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { routeBuiltSite } from './built-site.mjs'

const site = fileURLToPath(new URL('../dist/public', import.meta.url))
const launch = () => chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
  headless: true, args: ['--disable-dev-shm-usage'],
})

test('home sections keep their spacing and the example fits from phone to desktop', { timeout: 60_000 }, async () => {
  const browser = await launch()
  try {
    for (const width of [320, 390, 457, 768, 1024, 1366]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } })
      await routeBuiltSite(context, site)
      const page = await context.newPage()
      await page.goto('https://vibelang.sh/', { waitUntil: 'networkidle' })
      const layout = await page.locator('.vibe-home').evaluate(home => {
        const blocks = [...home.querySelectorAll('h2, pre, p')].map(el => el.getBoundingClientRect())
        const code = home.querySelector('pre')
        return {
          gaps: blocks.slice(1).map((box, i) => box.top - blocks[i].bottom),
          overflow: code.scrollWidth - code.clientWidth,
          width: code.getBoundingClientRect().width,
          clipped: document.documentElement.scrollWidth > innerWidth,
        }
      })
      const detail = `width=${width}: ${JSON.stringify(layout)}`
      assert.ok(layout.gaps.length >= 5 && layout.gaps.every(gap => gap >= 12), detail)
      assert.ok(!layout.clipped && layout.overflow <= 1, detail)
      assert.ok(layout.width >= Math.min(width - 64, 480) && layout.width <= 760, detail)
      await context.close()
    }
  } finally { await browser.close() }
})

// Long paths, URLs and code spans have no break opportunity, so on a phone they ran past the
// right edge, where the article's overflow-x: hidden cut them off. Content inside a scrolling
// container (code blocks, tables) may be wider: the reader can scroll it.
function cutOff() {
  const width = document.documentElement.clientWidth
  const scrolls = element => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(parent).overflowX)) return parent.getBoundingClientRect().right <= width + 1
    }
    return false
  }
  const name = element => element.tagName.toLowerCase() + ' "' + (element.textContent ?? '').trim().slice(0, 50) + '"'
  const result = []
  if (document.scrollingElement.scrollWidth > width) result.push(`page scrolls sideways to ${document.scrollingElement.scrollWidth} px`)
  for (const element of document.querySelectorAll('header *, nav *, main *')) {
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') continue
    const box = element.getBoundingClientRect()
    if (box.width === 0 && box.height === 0) continue
    if (scrolls(element)) continue
    if (box.right > width + 1 && box.left < width) result.push(`${name(element)} ends at ${Math.round(box.right)} px`)
    const ownText = [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
    if (ownText && box.width < 2) result.push(`${name(element)} is ${box.width} px wide`)
  }
  return result
}

test('no docs page cuts off or collapses text at 390 px', { timeout: 10 * 60_000 }, async () => {
  const pages = ['/']
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const path = join(dir, entry.name)
      if (existsSync(join(path, 'index.html'))) pages.push('/' + relative(site, path))
      walk(path)
    }
  }
  walk(site)
  assert(pages.length > 200, `expected the whole built site, found ${pages.length} pages`)
  const browser = await launch()
  const problems = []
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    await routeBuiltSite(context, site)
    // Four tabs share the pages, which keeps the whole site near a minute.
    const queue = pages.sort()
    await Promise.all(Array.from({ length: 4 }, async () => {
      const page = await context.newPage()
      for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
        await page.goto('https://vibelang.sh' + path, { waitUntil: 'networkidle' })
        for (const problem of await page.evaluate(cutOff)) problems.push(`${path}: ${problem}`)
      }
    }))
    await context.close()
  } finally { await browser.close() }
  problems.sort()
  assert.deepEqual(problems, [], `${problems.length} elements cut off or collapsed at 390 px:\n${problems.join('\n')}`)
})

test('playground controls fit a phone and respect reduced motion', async () => {
  const browser = await launch()
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 640 },
      reducedMotion: 'reduce',
    })
    await page.setContent(`
      <div class="vp-toolbar">
        <label class="vp-preset-select-wrap">
          <select class="vp-preset-select"><option>Compile a long example with a detailed description</option></select>
        </label>
        <div class="vp-actions">
          <button class="vp-btn">Run</button><button class="vp-btn">Format</button>
          <button class="vp-btn">Reset</button><button class="vp-btn">Link Copied</button>
        </div>
      </div>
      <button class="vibelang-copy-prompt">Copy prompt</button>
    `)
    for (const file of ['components/Playground.css', 'pages/_root.css']) {
      await page.addStyleTag({ path: fileURLToPath(new URL('../src/' + file, import.meta.url)) })
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    const controls = page.locator('button, select')
    for (const control of await controls.all()) {
      assert((await control.boundingBox()).height >= 44, await control.textContent())
      assert.equal(await control.evaluate(el => getComputedStyle(el).transitionDuration), '0s')
    }
  } finally { await browser.close() }
})
