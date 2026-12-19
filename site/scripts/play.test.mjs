import assert from 'node:assert/strict'
import { test } from 'node:test'
import { analyze } from '../src/components/play/analyze.ts'
import { importProject } from '../src/components/play/github.ts'
import { sample } from '../src/components/play/project.ts'

test('domain forms preserve TypeScript and relationships, including comparisons inside strings', () => {
  const project = structuredClone(sample)
  project.files[0].source += '\nconst example = "record::Order"\r\n'
  const report = analyze(project)
  assert.match(report.files[0].dialect, /record::Order /)
  assert.equal(report.files[0].output, project.files[0].source)
  assert.ok(report.concepts.find(c => c.name === 'Order').relations.includes('Customer'))
  assert.ok(report.dependencies.some(d => d.name === 'effect'))
  assert.match(report.smithers, /dispatch/)
})

test('multiple files, heritage, unions, aliased packages and workflow evidence', () => {
  const report = analyze({
    name: 'ship', skipped: [],
    manifests: [{ path: 'package.json', source: '{"devDependencies":{"@effect/platform":"^1"}}' }],
    files: [
      { path: 'invoice.ts', source: 'export interface Invoice extends Receipt { state: State; items: Item[] }' },
      { path: 'send.ts', source: `import type { Invoice } from "./invoice"
export { Node } from "@smthrs/plan/node"
const helper = require("check/subpath")
export type State = "sent" | "received"
export const send = async (invoice: Invoice) => await import("@scope/mail/send")` },
    ],
  })
  assert.deepEqual(report.concepts[0].relations, ['Receipt', 'State', 'Item'])
  assert.deepEqual(report.concepts.at(-1).relations, ['Invoice'])
  assert.match(report.files[1].dialect, /choice::State/)
  assert.match(report.files[1].dialect, /operation::send/)
  assert.equal(report.effect, true)
  assert.match(report.smithers, /^Smithers dependencies detected.*send \(send.ts:5/)
  assert.deepEqual(report.dependencies.map(d => d.name).sort(), ['@effect/platform', '@scope/mail', '@smthrs/plan', 'check'])
})

test('malformed files isolated, valid TSX, templates, overloads and unsupported declarations preserved', () => {
  const source = [
    '/* action::render */ export function render() { return <b>action::render</b> }',
    'const x = `value::x`',
    'export class Service {}',
    'export enum Step { Ready }',
    'export function  other() {}',
    'const { a } = input',
    'export function pick(x: string): string',
    'export function pick(x: unknown) { return String(x) }',
  ].join('\r\n')
  const report = analyze({
    name: 'app', skipped: [],
    files: [{ source, path: 'app.tsx' }, { source: 'export type = {', path: 'invalid.ts' }],
    manifests: [{ path: 'package.json', source: '{' }],
  })
  assert.equal(report.files[0].output, source)
  assert.equal(report.files[0].count, 6)
  assert.match(report.files[0].dialect, /export function  other/)
  assert.match(report.files[1].error, /Line 1/)
  assert.equal(report.files[1].output, undefined)
  assert.equal(report.skipped.length, 2)
  assert.equal(report.effect, false)
  assert.match(report.smithers, /No await or yield/)
})

const sha = 'a'.repeat(40)
const repo = 'https://github.com/org/example'
const entry = (path, size = 45, mode = '100644') => ({ path, type: 'blob', mode, size })
const run = (url = repo) => importProject(url, new AbortController().signal, () => {})

function mockTree(t, tree, file, truncated = false) {
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(url)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'error')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.method, undefined)
    const api = 'https://api.github.com/repos/org/example'
    if (url === api + '/commits?per_page=1') return Response.json([{ sha }])
    if (url === api + '/git/trees/' + sha + '?recursive=1') return Response.json({ tree, truncated })
    const prefix = 'https://raw.githubusercontent.com/org/example/' + sha + '/'
    assert.ok(url.startsWith(prefix))
    return file(url.slice(prefix.length))
  })
  return requests
}

test('only public HTTPS repository roots, strict host and no embedded credentials', async t => {
  const fetch = t.mock.method(globalThis, 'fetch')
  for (const url of ['https://github.com.example/foo/bar', repo + '/tree/main', 'http://github.com/a/b',
    'https://user@github.com/org/example', repo + '?secret', repo + '#frag', 'https://github.com/a/..']) {
    await assert.rejects(run(url), /repository URL/)
  }
  assert.equal(fetch.mock.callCount(), 0)
})

test('immutable reads, symlinks, traversal, unsupported paths, invalid content and partial access', async t => {
  const tree = ['src/b.ts', 'package.json', 'src/a.tsx', 'test.js', 'vendor/c.ts', '../a.ts',
    'node_modules/p/e.ts', '.github/setup.ts', 'types.d.ts', 'src/B.ts', 'src/denied.ts', 'src/binary.ts',
    'src/too-big.ts', 'src/c.ts'].map(path => entry(path))
  tree.push(entry('link.ts', 5, '120000'), entry('large.ts', 100001))
  const requests = mockTree(t, tree, path => {
    if (path.includes('denied')) return new Response('', { status: 403 })
    if (path.includes('binary')) return new Response(new Uint8Array([255]))
    if (path.includes('too-big')) return new Response('z'.repeat(100001))
    return new Response(path === 'package.json' ? '{}' : 'const example = 1')
  }, true)
  const project = await run(repo + '.git/')
  assert.equal(requests.length, 9)
  assert.deepEqual(project.files.map(file => file.path), ['src/a.tsx', 'src/b.ts', 'src/c.ts'])
  assert.equal(project.manifests.length, 1)
  assert.match(project.skipped.join('\n'), /rate limited/)
  assert.match(project.skipped.join('\n'), /truncated/)
  assert.ok(requests.every(url => !/vendor|node_modules|\.github\/|link.ts|types.d.ts|large.ts/.test(url)))
})

test('source, manifest and cumulative byte budgets bound network requests', async t => {
  const tree = Array.from({ length: 45 }, (_, i) => entry('src/' + i + '.ts'))
  tree.push(...Array.from({ length: 10 }, (_, i) => entry('pkg' + i + '/package.json')))
  const requests = mockTree(t, tree, () => new Response(''))
  const small = await run()
  assert.equal(small.files.length, 40)
  assert.equal(small.manifests.length, 8)
  assert.equal(requests.length, 50)
  tree.forEach(blob => { blob.size = 100000 })
  const large = await run()
  assert.equal(large.files.length, 10)
  assert.equal(requests.length, 62)
})

test('access failures and JS-only repositories give actionable errors', async t => {
  mockTree(t, [entry('index.js')], () => new Response(''))
  await assert.rejects(run(), /No readable/)
  t.mock.restoreAll()
  t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 404 }))
  await assert.rejects(run(), /404.*public access/)
})

test('round trips remain exact across many declaration and trivia combinations', () => {
  const files = []
  for (const prefix of ['', 'export ', '/*💡*/ export /* keep */ ']) {
    for (const declaration of [
      'type Ticket = { id: number }',
      'interface Ticket<T> { id: T }',
      'enum Ticket { First, Second }',
      'class Ticket {}',
      'async function Ticket() { return 1 }',
      'const Ticket = () => "x"',
      'const Ticket = { id: 1 }',
    ]) {
      for (const newline of ['\n', '\r\n']) {
        const source = [
          '\uFEFF// record::Ticket',
          prefix + declaration,
          'const text = `record::Ticket value::text`',
          'const example = /value::example/',
          '',
        ].join(newline)
        files.push({ path: files.length + '.ts', source })
      }
    }
  }
  const report = analyze({ name: 'fixtures', files, manifests: [], skipped: [] })
  assert.equal(report.files.length, 42)
  for (const [i, result] of report.files.entries()) {
    assert.equal(result.count, 3, files[i].source)
    assert.equal(result.output, files[i].source)
  }
})

test('no dependency claims from comments, similar names or string literals', () => {
  const source = `// import "effect"
import "effectively"
import "@smthrs-other/thing"
const example = 'import "vibelang-smithers"'`
  const report = analyze({ ...sample, manifests: [], files: [{ path: 'index.ts', source }] })
  assert.equal(report.effect, false)
  assert.match(report.smithers, /^No Smithers package/)
})

test('early cancellation, invalid commit and oversized response stop before tree reads', async t => {
  const controller = new AbortController()
  controller.abort()
  const mock = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    signal.throwIfAborted()
    return Response.json([{ sha: '../../main' }])
  })
  await assert.rejects(importProject(repo, controller.signal, () => {}), { name: 'AbortError' })
  await assert.rejects(run(), /default branch/)
  mock.mock.mockImplementation(async () => new Response('x'.repeat(1000001)))
  await assert.rejects(run(), /size limit/)
  assert.equal(mock.mock.callCount(), 3)
})

test('full GitHub mode links late declarations and includes all manifests across batches', async t => {
  const inputs = new Map(Array.from({ length: 92 }, (_, i) => ['src/model' + i + '.ts', 'export interface Item' + i + ' {}']))
  inputs.set('src/a.ts', 'import type { Item91 as Last } from "./model91.js"\nexport type Receipt = { item: Last }')
  for (let i = 0; i < 12; i++) inputs.set('modules/' + i + '/package.json', '{}')
  inputs.set('other/package.json', '{"dependencies":{"effect":"4","@smthrs/plan":"1"}}')
  const tree = [...inputs].map(([path, content]) => entry(path, content.length))
  const requests = mockTree(t, tree, path => new Response(inputs.get(path)))
  const project = await importProject(repo, new AbortController().signal, () => {}, 'full')
  const report = analyze(project)
  assert.equal(requests.length, 2 + inputs.size)
  assert.equal(project.files.length, 93)
  assert.equal(project.manifests.length, 13)
  assert.ok(report.effect)
  assert.match(report.smithers, /^Smithers dependencies detected/)
  assert.deepEqual(report.concepts.find(c => c.name === 'Receipt').targets,
    [{ reference: 'Last', name: 'Item91', path: 'src/model91.ts', line: 1 }])
  assert.ok(report.files.every(f => f.output === inputs.get(f.path) && f.count === 1))
})

test('cross-file type links use relative import evidence, not unrelated same-name declarations', () => {
  const files = [
    { path: 'src/types/index.ts', source: 'export default class User {}\nexport interface Order {}\ninterface Internal {}' },
    { path: 'src/other.ts', source: 'export interface Order {}' },
    { path: 'src/views/page.ts', source: `import Person from "../types"
import type * as Models from "../types"
import type { Internal } from "../types"
import type { Order } from "external-package"
export interface Page { who: Person; order: Models.Order; other: Order; hidden: Internal }` },
  ]
  const report = analyze({ ...sample, manifests: [], files })
  const page = report.concepts.find(c => c.name === 'Page')
  assert.deepEqual(page.targets, [
    { name: 'User', path: 'src/types/index.ts', line: 1, reference: 'Person' },
    { name: 'Order', path: 'src/types/index.ts', line: 2, reference: 'Models.Order' },
  ])
})
