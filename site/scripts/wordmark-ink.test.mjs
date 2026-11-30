import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { fileURLToPath } from 'node:url'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { routeBuiltSite } from './built-site.mjs'

const site = fileURLToPath(new URL('../dist/public', import.meta.url))
const wordmark = '.vibe-home__intro h1 .vibe-gradient'
// Set WORDMARK_ARTIFACTS to a directory to keep the gradient and glyph screenshots.
const artifacts = process.env.WORDMARK_ARTIFACTS

// Runs in a blank page. Each image is a base64 PNG of the same clip: the page without the
// wordmark, the wordmark in one opaque color (its glyph ink), and the wordmark as shipped.
async function compareInk({ blank, glyphs, gradient, fill }) {
  const pixels = async base64 => {
    const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    const context = canvas.getContext('2d')
    context.drawImage(bitmap, 0, 0)
    return context.getImageData(0, 0, bitmap.width, bitmap.height)
  }
  const [empty, ink, shipped] = await Promise.all([blank, glyphs, gradient].map(pixels))
  const { width, height } = empty
  let inked = 0, unpainted = 0, inkRight = -1, paintedRight = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x)
      const channel = k => Math.abs(shipped.data[i + k] - empty.data[i + k])
      const painted = channel(0) + channel(1) + channel(2) > 60
      // A pixel the glyph covers completely: an antialiased edge would compare two partial coverages.
      const covered = [0, 1, 2].every(k => Math.abs(ink.data[i + k] - fill[k]) <= 8)
      if (painted && x > paintedRight) paintedRight = x
      if (!covered) continue
      inked++
      if (x > inkRight) inkRight = x
      if (!painted) unpainted++
    }
  }
  return { width, height, inked, unpainted, inkRight, paintedRight }
}

// The gradient is the span's background clipped to its text, so it stops at the span's box.
// Negative letter-spacing also pulls in the box's end, and the box once ended 0.065em inside
// the last glyph: the right side of the "e" was cut off along a straight vertical line.
test('the hero wordmark gradient paints all of its glyph ink', { timeout: 120_000 }, async () => {
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
    headless: true, args: ['--disable-dev-shm-usage'],
  })
  const fill = [255, 0, 255]
  const failures = []
  if (artifacts) mkdirSync(artifacts, { recursive: true })
  try {
    // 390 px is the phone size, 768 px the clamp minimum in the stacked layout, 1024 px the
    // fluid 7vw size and 1440 px the clamp maximum. The second font is the stack's last fallback.
    for (const [width, height, deviceScaleFactor, colorScheme] of [
      [390, 844, 3, 'light'], [768, 1024, 2, 'light'], [1024, 768, 1, 'light'], [1440, 900, 2, 'light'], [1440, 900, 2, 'dark'],
    ]) {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor, colorScheme })
      await routeBuiltSite(context, site)
      const page = await context.newPage()
      const canvas = await context.newPage()
      await page.goto('https://vibelang.sh/', { waitUntil: 'networkidle' })
      for (const font of [null, 'sans-serif']) {
        const name = `${width}px ${colorScheme} @${deviceScaleFactor}x, ${font ?? 'site font stack'}`
        const styles = []
        const style = async content => styles.push(await page.addStyleTag({ content }))
        if (font) await style(`.vibe-home__intro h1 { font-family: ${font} !important; }`)
        await page.evaluate(() => document.fonts.ready)
        const span = page.locator(wordmark)
        assert.equal(await span.count(), 1, `${name}: one hero wordmark`)
        assert.equal(await span.innerText(), 'Vibe')
        assert.equal(await span.evaluate(element => getComputedStyle(element).backgroundClip), 'text', `${name}: the wordmark is a clipped gradient`)
        const box = await span.boundingBox()
        const pad = 24
        const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: box.height + 2 * pad }
        const shot = async () => (await page.screenshot({ clip, animations: 'disabled' })).toString('base64')
        const gradient = await shot()
        await style(`${wordmark} { background-image: none !important; -webkit-text-fill-color: rgb(${fill}) !important; }`)
        const glyphs = await shot()
        await style(`${wordmark} { visibility: hidden !important; }`)
        const blank = await shot()
        for (const tag of styles) await tag.evaluate(element => element.remove())
        if (artifacts) {
          const file = name.replace(/[^a-z0-9]+/gi, '-')
          writeFileSync(join(artifacts, `${file}-gradient.png`), Buffer.from(gradient, 'base64'))
          writeFileSync(join(artifacts, `${file}-glyphs.png`), Buffer.from(glyphs, 'base64'))
        }
        const result = await canvas.evaluate(compareInk, { blank, glyphs, gradient, fill })
        assert(result.inked > 100 * deviceScaleFactor ** 2, `${name}: the glyph screenshot must show the wordmark: ${JSON.stringify(result)}`)
        if (result.unpainted > 0 || result.paintedRight < result.inkRight) {
          failures.push(`${name}: ${result.unpainted} of ${result.inked} glyph pixels have no gradient; ` +
            `the gradient ends at column ${result.paintedRight}, the glyphs at column ${result.inkRight}`)
        }
      }
      await context.close()
    }
  } finally { await browser.close() }
  assert.deepEqual(failures, [], `the gradient must cover every glyph pixel:\n${failures.join('\n')}`)
})
