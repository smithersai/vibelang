import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { strFromU8, unzipSync } from 'fflate'
import { chromium } from 'playwright'
import { routeBuiltSite } from './built-site.mjs'

const site = fileURLToPath(new URL('../dist/public', import.meta.url))
const origin = process.env.PLAYGROUND_LIVE_ORIGIN ?? 'https://vibelang.sh'
const result = '.vp-pane[aria-label="Results"]'
const sha = 'b'.repeat(40)
const root = 'https://github.com/org/demo'
const files = {
  'src/empty.ts': 'console.log(1)',
  'src/orders.ts': `import { Effect } from "effect"
export type Receipt = { amount: number }
export async function submit(item: Receipt) { await Promise.resolve(item) }
const html = "<img src=x onerror=alert(1)>"
throw Error("never run this")`,
  'src/unknown.ts': 'export const =',
  'package.json': '{"dependencies":{"@smthrs/flow":"1"},"scripts":{"install":"exit 1"}}',
}

async function open(t, width) {
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('dialog', dialog => { errors.push(dialog.message()); void dialog.dismiss() })
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
  })
  if (!process.env.PLAYGROUND_LIVE_ORIGIN) await routeBuiltSite(page.context(), site)
  await page.goto(origin + '/play')
  await page.getByText(/1\/1 files round-tripped/).waitFor()
  return page
}

for (const width of [320, 1366]) {
  test('responsive playground, edit, diagnose, inspect, reset at ' + width, async t => {
    const page = await open(t, width)
    const output = page.locator(result)
    const tab = name => output.getByRole('button', { name, exact: true }).click()
    const source = page.getByLabel('TypeScript source')
    assert.match(await output.innerText(), /action::dispatch/)
    await page.getByText('Full project or private repository').click()
    assert.match(await page.locator('.vp-full').innerText(), /works offline/)
    assert.equal(await page.locator('.vp-full a').getAttribute('href'), '/vibe-project.zip')
    // Chromium sends top-level downloads outside routeBuiltSite. Exercise the
    // real download on the deployed origin and the packaged archive in CLI tests.
    if (width === 1366 && process.env.PLAYGROUND_LIVE_ORIGIN) {
      const pending = page.waitForEvent('download')
      await page.locator('.vp-full a').click()
      const bundle = unzipSync(await readFile(await (await pending).path()))
      assert.ok(bundle['scripts/vibe-project.mjs'])
      assert.ok(bundle['node_modules/typescript/lib/typescript.js'])
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width)
    const boxes = await page.locator('.vp-pane').evaluateAll(panes => panes.map(p => p.getBoundingClientRect().top))
    assert.equal(boxes[0] === boxes[1], width > 960)
    await tab('Ontology')
    assert.match(await output.innerText(), /Order · record → Customer, Status/)
    await tab('Dependencies')
    assert.match(await output.innerText(), /dispatch.*await\/yield/)
    await tab('Plugin')
    assert.match(await output.innerText(), /project-vocabulary/)
    await tab('VibeLang')
    await source.fill('type =')
    await output.getByRole('alert').waitFor()
    assert.equal(await page.getByText(/Export ZIP/).isDisabled(), true)
    await source.fill('export interface Book { title: string }')
    await output.getByText(/record::Book/).waitFor()
    await tab('TypeScript')
    assert.equal(await output.locator('pre').textContent(), await source.inputValue())
    await page.getByText('Reset example').click()
    assert.equal(await source.inputValue(), 'export interface Book { title: string }')
    await page.getByRole('button', { name: 'Discard edits and open' }).click()
    await output.getByText(/action::dispatch/).waitFor()
  })
}

async function mockRepository(page) {
  await page.route('https://api.github.com/**', route => {
    const path = new URL(route.request().url()).pathname
    if (!path.startsWith('/repos/org/demo/')) return route.fulfill({ status: 404 })
    if (path.endsWith('/commits')) return route.fulfill({ json: [{ sha }] })
    return route.fulfill({ json: { tree: Object.keys(files).map(path => ({
      path, type: 'blob', mode: '100644', size: files[path].length,
    })) } })
  })
  await page.route('https://raw.githubusercontent.com/**', route => {
    const path = new URL(route.request().url()).pathname.split(sha + '/')[1]
    return route.fulfill({ body: files[path] })
  })
}

test('imports protect edits made before and during the request, including on cancel and failure', async t => {
  const page = await open(t, 390)
  await mockRepository(page)
  const source = page.getByLabel('TypeScript source')
  const input = page.getByLabel('Public GitHub repository')
  const analyze = page.getByText(/Analyze & rewrite/)
  const keep = page.getByRole('button', { name: 'Keep edits' })
  const edited = 'export const editedDuringImport = true'
  await input.fill(root)
  const delayed = Promise.withResolvers()
  await page.route('https://api.github.com/**', route => delayed.resolve(route), { times: 1 })
  await analyze.click()
  const request = await delayed.promise
  await source.fill(edited)
  await request.fulfill({ json: [{ sha }] })
  await keep.click()
  assert.equal(await source.inputValue(), edited)

  const canceled = Promise.withResolvers()
  await page.route('https://api.github.com/**', route => canceled.resolve(route), { times: 1 })
  await analyze.click()
  const pending = await canceled.promise
  await page.getByRole('button', { name: 'Cancel' }).click()
  await page.getByText(/Import canceled/).waitFor()
  await pending.abort()
  assert.equal(await source.inputValue(), edited)
  assert.equal(await keep.count(), 0)

  await input.fill(root + '-absent')
  await analyze.click()
  await page.getByText(/404.*public access/).waitFor()
  assert.equal(await source.inputValue(), edited)
  assert.equal(await keep.count(), 0)

  await input.fill(root)
  await analyze.click()
  await keep.waitFor()
  assert.equal(await source.inputValue(), edited)
  await page.getByRole('button', { name: 'Discard edits and open' }).click()
  await page.getByText(/2\/3 files round-tripped/).waitFor()
  assert.equal(await source.inputValue(), files['src/orders.ts'])
})

test('GitHub failure, recovery, inert source, file selection, omissions and ZIP', async t => {
  const page = await open(t, 390)
  const input = page.getByLabel('Public GitHub repository')
  const analyze = page.getByText(/Analyze & rewrite/)
  await mockRepository(page)
  await input.fill(root + '/tree/dev')
  await analyze.click()
  await page.getByText(/Enter a repository URL/).waitFor()
  await input.fill(root + '-absent')
  await analyze.click()
  await page.getByText(/404.*public access/).waitFor()
  await input.fill(root)
  await analyze.click()
  await page.getByText(/2\/3 files round-tripped/).waitFor()
  const output = page.locator(result)
  assert.match(await output.innerText(), /action::submit/)
  await page.getByText('Full project or private repository').click()
  assert.match(await page.locator('.vp-full').innerText(), /node scripts\/vibe-project.mjs https:\/\/github.com\/org\/demo result.zip/)
  assert.equal(await page.locator('.vibe-playground img, .vibe-playground iframe').count(), 0)
  await page.getByText(/Smithers review/).click()
  assert.match(await output.innerText(), /Smithers dependencies detected/)
  await page.getByText(/Import coverage/).click()
  assert.match(await page.locator('details.vp-report').filter({ hasText: 'Import coverage' }).innerText(), /unknown.ts.*Line 1/)
  await page.getByLabel('Source file').selectOption({ label: 'src/empty.ts' })
  assert.equal(await page.getByLabel('TypeScript source').inputValue(), files['src/empty.ts'])
  const download = page.waitForEvent('download')
  await page.getByText(/Export ZIP/).click()
  const entries = unzipSync(await readFile(await (await download).path()))
  assert.equal(strFromU8(entries['typescript/src/orders.ts']), files['src/orders.ts'])
  assert.match(strFromU8(entries['dialect/project.mjs']), /project-vocabulary/)
  assert.ok(!Object.keys(entries).some(path => /package.json|unknown.ts/.test(path)))
})

test('playground separates repository import from secondary actions on phones', async t => {
  const page = await open(t, 320)
  const primary = page.locator('.vibe-playground .vp-btn--primary')
  assert.equal(await primary.count(), 1)
  assert.match(await primary.textContent(), /Analyze/)
  const header = page.locator('.vp-header__status button')
  const [reset, download] = await Promise.all([header.first().boundingBox(), header.last().boundingBox()])
  assert.ok(Math.abs(reset.width - download.width) <= 1)
  assert.equal(reset.y, download.y)
  assert.ok((await primary.boundingBox()).width > reset.width)
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme })
    const input = page.getByLabel('Public GitHub repository')
    await input.focus()
    const style = await input.evaluate(el => {
      const css = getComputedStyle(el)
      return [css.fontSize, css.outlineStyle]
    })
    assert.ok(parseFloat(style[0]) >= 16)
    assert.equal(style[1], 'solid')
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320)
    assert.equal(await page.locator('.vp-toolbar .vp-btn').evaluate(el =>
      getComputedStyle(el).backgroundColor), 'rgb(255, 220, 61)')
  }
})
