// Run with both site and packages/compiler dependencies installed.
// Exercise the same ZIP a visitor receives through the real development host.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { loadPlugins, transformSource } from '../../packages/compiler/core/index.mjs'
import { analyze } from '../src/components/play/analyze.ts'
import { archive } from '../src/components/play/export.ts'
import { sample } from '../src/components/play/project.ts'

test('downloaded plugin, options and source compile via the VibeLang host', async t => {
  const root = mkdtempSync(join(tmpdir(), 'project-dialect-'))
  t.after(() => rmSync(root, { recursive: true }))
  const project = {
    ...sample,
    files: [
      ...sample.files,
      { path: 'billing.ts', source: `// π 😄
export interface Invoice { total: number }
export type State = "paid" | "void"
export class Bill {}
export const price = (bill: Invoice) => bill.total
export async function pay(bill: Invoice) { return price(bill) }
export const label = "action::pay"` },
      { path: 'bad.ts', source: 'type =' },
    ],
  }
  const report = analyze(project)
  const plugin = readFileSync(new URL('../src/components/play/dialect.mjs', import.meta.url), 'utf8')
  const files = unzipSync(archive(project, report, plugin))
  assert.deepEqual(Object.keys(files).sort(), [
    'README.txt', 'analysis.json', 'dialect/billing.ts', 'dialect/project.mjs',
    'dialect/src/orders.ts', 'dialect/vibe.config.json', 'typescript/billing.ts', 'typescript/src/orders.ts',
  ])
  assert.match(strFromU8(files['analysis.json']), /bad.ts/)
  for (const name of ['project.mjs', 'vibe.config.json', 'billing.ts']) {
    writeFileSync(join(root, name), files['dialect/' + name])
  }
  const plugins = await loadPlugins(join(root, 'vibe.config.json'))
  for (const { path, source } of project.files.slice(0, 2)) {
    const authored = strFromU8(files['dialect/' + path])
    const result = transformSource(path, authored, plugins)
    assert.equal(result.hasEdits, true)
    assert.equal(result.source, source)
    assert.equal(strFromU8(files['typescript/' + path]), source)
    assert.deepEqual(result.diagnostics, [])
  }
  writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"target":"ES2022","strict":true},"files":["billing.ts"]}')
  const cli = fileURLToPath(new URL('../../packages/compiler/bin/vibelang', import.meta.url))
  execFileSync(process.execPath, [cli, '--noEmit'], { cwd: root })
})
