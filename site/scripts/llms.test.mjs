import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const output = process.env.VIBELANG_DOCS_TEST_OUTPUT ?? fileURLToPath(new URL('../dist/public', import.meta.url))
const origin = process.env.VIBELANG_DOCS_ORIGIN ?? 'https://vibelang.sh'
const read = name => readFileSync(join(output, name), 'utf8')

test('agent entry points describe the modular compiler and link the shipped skill', () => {
  const skill = readFileSync(new URL('../../packages/compiler/skills/vibelang/SKILL.md', import.meta.url), 'utf8')
  assert.equal(read('SKILL.md'), skill)
  for (const page of ['llms.txt', 'llms-full.txt', 'setup.md', 'setup/coding-agents.md']) {
    const text = read(page)
    assert.match(text, /TypeScript/)
    assert.match(text, /vibe\.config\.json/)
    assert.ok(text.includes('](' + origin + '/SKILL.md)'), page)
    assert.doesNotMatch(text, /agents init|floatingEffect|runs on Effect|npm create vibelang@latest/)
    for (const [, link] of text.matchAll(/\]\(([^)]+)\)/g)) {
      const url = new URL(link)
      if (url.origin === origin) assert.ok(read(url.pathname).length, link)
    }
  }
})

test('the default guide starts with TypeScript and the plugin guide shows independent selection', () => {
  assert.equal(read('index.md'), read('001-onboarding.md'))
  assert.match(read('index.md'), /Hello,/)
  assert.match(read('setup.md'), /legacy 0\.0\.x/i)
  const guide = read('setup/language-plugins.md')
  for (const name of ['effect', 'smithers']) {
    assert.ok(guide.includes('"plugins":["vibelang-' + name + '"]'))
  }
  assert.ok(read('setup/index.html').includes('stock TypeScript'))
  assert.ok(read('setup/coding-agents/index.html').includes('/SKILL.md'))
  assert.ok(read('013-getting-started/index.html').includes('0.0.x archive'))
})

test('the plugin guide includes a standalone migration and its legacy consumer', () => {
  const guide = read('setup/language-plugins.md')
  for (const form of ['schema', 'data', 'service', 'effect', 'match', 'module']) {
    assert.ok(guide.includes('`' + form + '`'), form)
  }
  assert.match(guide, /tsc --declaration --outDir dist/)
  assert.match(guide, /export function label\(/)
  assert.ok(guide.includes('from "../port/dist/item.js"'))
  assert.ok(guide.includes('assert.rejects('))
})
