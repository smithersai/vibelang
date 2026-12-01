import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { renderLanguagesMarkdown } from './languages-docs.mjs'
import { addLanguagesMarkdown } from './languages-markdown.mjs'

const FIXED = fileURLToPath(new URL('./fixtures/languages/registry.json', import.meta.url))

function publish(registry) {
  const output = mkdtempSync(join(tmpdir(), 'vibe-languages-markdown-'))
  try {
    writeFileSync(join(output, 'llms.txt'), '# VibeLang\n\n## Improvement proposals\n\n- [Proposals](https://vibelang.sh/proposals.md)\n')
    addLanguagesMarkdown(output, registry)
    return { llms: readFileSync(join(output, 'llms.txt'), 'utf8'), copy: existsSync(join(output, 'languages.md')) ? readFileSync(join(output, 'languages.md'), 'utf8') : undefined }
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
}

test('the languages page publishes a Markdown copy rendered from the registry', () => {
  const { copy } = publish(FIXED)
  assert.equal(copy, readFileSync(new URL('./fixtures/languages/expected.md', import.meta.url), 'utf8'))
  assert.equal(copy, renderLanguagesMarkdown(JSON.parse(readFileSync(FIXED, 'utf8'))))
  assert.doesNotMatch(copy, /^---\n/, 'the copy has no front matter')
  // The external playground and MCP links are in the copy, as on the page.
  assert.ok(copy.includes('https://play.acme.example/order'))
  assert.ok(copy.includes('https://mcp.acme.example/order'))
})

test('llms.txt gains one Languages section, after the existing ones, linking only the copy on vibelang.sh', () => {
  const { llms } = publish(FIXED)
  assert.deepEqual([...llms.matchAll(/^## (.+)$/gm)].map((m) => m[1]), ['Improvement proposals', 'Languages'])
  const section = llms.split('\n## Languages\n')[1]
  const urls = [...section.matchAll(/\]\((https?:[^)]+)\)/g)].map((m) => m[1])
  assert.deepEqual(urls, ['https://vibelang.sh/languages.md'])
  assert.doesNotMatch(llms, /acme\.example/)
})

test('the committed registry publishes its copy too', () => {
  const { copy, llms } = publish(fileURLToPath(new URL('../languages.json', import.meta.url)))
  assert.match(copy, /^# Languages\n/)
  assert.match(copy, /## Example entry/)
  assert.match(llms, /\n## Languages\n\n- \[Languages\]\(https:\/\/vibelang\.sh\/languages\.md\)/)
})
