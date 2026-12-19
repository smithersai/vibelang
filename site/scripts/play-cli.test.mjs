import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { loadPlugins, transformSource } from '../../packages/compiler/core/index.mjs'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'vibe-full-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const tool = join(root, 'tool')
  const source = join(root, 'private project')
  const output = join(root, 'result.zip')
  const put = (dir, path, text) => {
    const filename = join(dir, path)
    mkdirSync(dirname(filename), { recursive: true })
    writeFileSync(filename, text)
  }
  const bundle = unzipSync(readFileSync(new URL('../dist/public/vibe-project.zip', import.meta.url)))
  for (const [path, data] of Object.entries(bundle)) put(tool, path, data)
  assert.match(strFromU8(bundle['README.md']), /offline/)
  put(tool, 'offline.mjs', 'globalThis.fetch = () => { process.exit(86) }')
  const run = (target = output) => spawnSync(process.execPath,
    ['--import', './offline.mjs', 'scripts/vibe-project.mjs', source, target], { cwd: tool, encoding: 'utf8' })
  return { root, source, output, run, put }
}

test('downloaded command works offline on a monorepo and all emitted files lower via VibeLang', async t => {
  const { root, source, output, run, put } = fixture(t)
  const originals = new Map()
  for (let i = 0; i < 125; i++) {
    const name = 'packages/billing/src/record' + i + '.ts'
    originals.set(name, 'export interface Record' + i + ' { id: number }\r\n')
  }
  originals.set('packages/orders/src/order.tsx', [
    'import type { Record124 as Receipt } from "../../billing/src/record124.js"',
    'export interface Order { receipt: Receipt }',
    'export const View = () => <span>📦</span>',
  ].join('\n'))
  originals.set('src/helper.mts', '\uFEFFexport const enabled = true')
  originals.set('src/unsafe.cts', 'throw Error("must never execute")')
  for (const [name, content] of originals) put(source, name, content)
  for (let i = 0; i < 15; i++) put(source, 'pkg' + i + '/package.json', '{}')
  put(source, 'z/package.json', '{"scripts":{"install":"exit 1"},"dependencies":{"effect":"4","@smthrs/flow":"1"}}')
  put(source, 'vibe.config.json', '{"plugins":["./never.mjs"]}')
  put(source, 'never.mjs', 'throw Error("must not load")')
  const result = run()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /128\/128 sources verified, 16 manifests read/)
  const zip = unzipSync(readFileSync(output))
  const report = JSON.parse(strFromU8(zip['analysis.json']))
  assert.equal(report.mode, 'local')
  assert.ok(report.effect)
  assert.match(report.smithers, /^Smithers dependencies detected/)
  assert.deepEqual(report.concepts.find(item => item.name === 'Order').targets, [{
    reference: 'Receipt', name: 'Record124', path: 'packages/billing/src/record124.ts', line: 1,
  }])
  assert.ok(report.sources.every(item => item.verified))
  for (const name of ['project.mjs', 'vibe.config.json']) put(root, name, zip['dialect/' + name])
  const plugins = await loadPlugins(join(root, 'vibe.config.json'))
  for (const [name, text] of originals) {
    assert.equal(readFileSync(join(source, name), 'utf8'), text)
    const result = transformSource(name, Buffer.from(zip['dialect/' + name]).toString('utf8'), plugins)
    assert.deepEqual(result.diagnostics, [])
    assert.equal(result.source, text)
    assert.deepEqual(Buffer.from(zip['typescript/' + name]), Buffer.from(text))
  }
})

test('local command rejects overwrites and in-tree outputs, reports excluded and invalid inputs', t => {
  const { root, source, output, run, put } = fixture(t)
  put(source, 'good.ts', 'export type Good = string')
  put(source, 'types.d.ts', 'declare const secret: number')
  put(source, 'bad.ts', 'export const =')
  put(source, 'huge.ts', 'a'.repeat(1000001))
  put(source, 'binary.ts', Buffer.from([0, 1]))
  put(source, 'node_modules/lib/index.ts', 'throw Error()')
  put(source, '.env', 'ignored')
  put(root, 'outside.ts', 'export const outside = 1')
  linkSync(join(root, 'outside.ts'), join(source, 'hard.ts'))
  if (process.platform !== 'win32') {
    symlinkSync(join(root, 'outside.ts'), join(source, 'linked.ts'))
    symlinkSync(root, join(source, 'external'))
    symlinkSync(source, join(root, 'alias'))
    assert.match(run(join(root, 'alias', 'in-tree.zip')).stderr, /outside the source/)
  }
  assert.match(run(join(source, 'result.zip')).stderr, /outside the source/)
  assert.equal(run().status, 0)
  const bytes = readFileSync(output)
  const zip = unzipSync(bytes)
  const report = JSON.parse(strFromU8(zip['analysis.json']))
  assert.deepEqual(report.sources.filter(file => file.verified).map(file => file.path), ['good.ts'])
  for (const path of ['types.d.ts', 'bad.ts', 'huge.ts', 'binary.ts', 'node_modules', '.env', 'hard.ts']) {
    assert.ok(report.skipped.some(item => item.startsWith(path + ' · ')), path)
  }
  assert.deepEqual(Object.keys(zip).filter(name => name.startsWith('typescript/')), ['typescript/good.ts'])
  const again = run()
  assert.equal(again.status, 1)
  assert.match(again.stderr, /Output exists/)
  assert.deepEqual(readFileSync(output), bytes)
})
