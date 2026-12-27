import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { routeBuiltSite } from './built-site.mjs'

let browser
before(async () => {
  browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
})
after(() => browser?.close())

async function openPage(t) {
  const page = await browser.newPage()
  t.after(() => page.close())
  await page.context().route('**/*', route => route.abort())
  await routeBuiltSite(page.context(), fileURLToPath(new URL('../dist/public', import.meta.url)))
  page.setDefaultTimeout(5_000)
  return page
}

async function openComparison(t, mode) {
  const page = await openPage(t)
  const start = Date.UTC(2026, 0, 1)
  await page.clock.install({ time: start })
  await page.addInitScript(mode => {
    const writeText = () => {
      if (mode === 'denied') return Promise.reject(new Error('Denied'))
      if (mode === 'delayed' && !window.finishCopy) return new Promise(resolve => { window.finishCopy = resolve })
      return Promise.resolve()
    }
    Object.defineProperty(navigator, 'clipboard', { value: mode === 'missing' ? undefined : { writeText } })
  }, mode)
  await page.goto('https://vibelang.sh/effect-ui-docs', { waitUntil: 'networkidle' })
  await page.clock.pauseAt(start + 60_000)
  const buttons = page.locator('#domain-and-services').getByRole('button', { name: /^(Copy |Copied)/ })
  return { page, buttons }
}

for (const mode of ['missing', 'denied']) {
  test(`comparison reports failure for a ${mode} clipboard`, async t => {
    const { page, buttons } = await openComparison(t, mode)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    for (const button of [buttons.first(), buttons.last()]) {
      const label = await button.innerText()
      await button.click()
      await button.filter({ hasText: 'Copy failed. Try again' }).waitFor()
      await page.clock.runFor(1600)
      await button.filter({ hasText: label }).waitFor()
    }
    assert.deepEqual(errors, [])
  })
}

test('the second copy keeps its own feedback interval', async t => {
  const { page, buttons } = await openComparison(t, 'granted')
  await buttons.first().click()
  await buttons.first().filter({ hasText: 'Copied' }).waitFor()
  await page.clock.runFor(1000)
  await buttons.last().click()
  await buttons.last().filter({ hasText: 'Copied' }).waitFor()
  await page.clock.runFor(600)
  assert.deepEqual(await buttons.allInnerTexts(), ['Copy TS', 'Copied'])
  await page.clock.runFor(1000)
  assert.deepEqual(await buttons.allInnerTexts(), ['Copy TS', 'Copy Vibe'])
})

test('a pending clipboard write cannot claim success or replace a later result', async t => {
  const { page, buttons } = await openComparison(t, 'delayed')
  await buttons.first().click()
  assert.equal(await buttons.first().innerText(), 'Copy TS')
  await buttons.last().click()
  await buttons.last().filter({ hasText: 'Copied' }).waitFor()
  await page.evaluate(() => window.finishCopy())
  await page.clock.runFor(50)
  assert.deepEqual(await buttons.allInnerTexts(), ['Copy TS', 'Copied'])
})

test('only a current report clears the analysis error and it preserves import errors', async t => {
  const page = await openPage(t)
  await page.addInitScript(() => {
    window.Worker = class {
      postMessage({ id, project }) {
        const files = project.files.map(({ path, source }) => ({ path, dialect: source, output: source, count: 0 }))
        window.fail = () => this.onerror(new Event('error'))
        window.report = revision => this.onmessage({ data: { id: revision, report: { files, skipped: [] } } })
        window.revision = id
      }
      terminate() {}
    }
  })
  await page.goto('https://vibelang.sh/play')
  await page.waitForFunction(() => window.revision === 0)
  await page.evaluate(() => window.fail())
  const failure = page.getByRole('alert').filter({ hasText: 'Analysis failed' })
  await failure.waitFor()
  assert.equal(await page.getByRole('status').filter({ hasText: 'Analyzing TypeScript…' }).count(), 0)
  await page.getByLabel('TypeScript source').fill('export const answer = 42')
  await page.waitForFunction(() => window.revision === 1)
  await page.evaluate(() => window.report(0))
  await page.getByLabel('Public GitHub repository').fill('invalid')
  await page.getByRole('button', { name: 'Analyze & rewrite' }).click()
  const invalid = page.getByRole('alert').filter({ hasText: 'Enter a repository URL' })
  await invalid.waitFor()
  assert.ok(await failure.isVisible())
  await page.evaluate(() => window.report(1))
  await page.getByText('1/1 files round-tripped').waitFor()
  assert.equal(await failure.count(), 0)
  assert.ok(await invalid.isVisible())
})
