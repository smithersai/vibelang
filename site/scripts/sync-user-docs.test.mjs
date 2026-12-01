import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

function render(markdown) {
  const root = mkdtempSync(join(tmpdir(), 'vibelang-user-docs-'))
  try {
    cpSync(new URL('.', import.meta.url), join(root, 'site/scripts'), { recursive: true })
    mkdirSync(join(root, 'site/src/pages'), { recursive: true })
    mkdirSync(join(root, 'docs/user/src'), { recursive: true })
    writeFileSync(join(root, 'docs/user/inventory.md'), '## V4 sidebar in order\n### Guides\n- [Example](src/example.md)\n')
    writeFileSync(join(root, 'docs/user/src/example.md'), markdown)
    const result = spawnSync(process.execPath, [join(root, 'site/scripts/sync-user-docs.mjs'), join(root, 'docs/user')], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return readFileSync(join(root, 'site/src/pages/example.mdx'), 'utf8')
  } finally { rmSync(root, { recursive: true, force: true }) }
}

test('rendered user docs show run statements above their output in paired and single examples, preserving code', () => {
  const page = render([
    '# Example', '', 'A runnable example.', '',
    '```ts effect', '// run: console.log(value)', 'const value = 1', '// Output: 1', '```', '',
    '```vibe', '// run: Console.log(value)', 'const value = 1', '// Output: 1', '```', '',
    '  ~~~ts', '  // run: console.log(text)', '  const text = "// run: literal"', '  // Output: text', '  ~~~', '',
    'The prose marker // run: is ordinary text.', ''
  ].join('\n'))
  assert.doesNotMatch(page, /^\s*\/\/ run:/m)
  assert.match(page, /\/\/ Run: console\.log\(value\)\n\/\/ Output: 1/)
  assert.match(page, /\/\/ Run in an effect function: Console\.log\(value\)\n\/\/ Output: 1/)
  assert.match(page, /  \/\/ Run: console\.log\(text\)\n  \/\/ Output: text/)
  assert.match(page, /:::code-group/)
  assert.match(page, /\/\/ Output: 1/)
  assert.match(page, /\/\/ Output: text/)
  assert.match(page, /const text = "\/\/ run: literal"/)
  assert.match(page, /The prose marker \/\/ run: is ordinary text/)
})

test('user prose drops decision annotations without damaging diagnostics, proposal links, or code', () => {
  const page = render([
    '# Example', '', 'Examples (D126).',
    '**Classes** (D278, D304). Block params (block params, D188).',
    'A warning (`EK4402`, D108). Range (D284-D290).',
    '**Throw** (D186, [proposal](https://example.com/throw)).',
    'Keep inline `D126` and version D3D12.', '',
    '```ts', 'const D126 = "(D126)"', '// Output: D126', '```', ''
  ].join('\n'))
  assert.match(page, /Examples\./)
  assert.match(page, /\*\*Classes\*\*\./)
  assert.match(page, /\(block params\)/)
  assert.match(page, /\(`EK4402`\)/)
  assert.match(page, /Range\./)
  assert.match(page, /\[proposal\]\(https:\/\/example.com\/throw\)/)
  assert.match(page, /Keep inline `D126` and version D3D12/)
  assert.match(page, /const D126 = "\(D126\)"/)
  assert.doesNotMatch(page, /D278|D304|D188|D108|D284|D290|D186/)
})

test('descriptions skip complete fenced blocks before the first prose paragraph', () => {
  for (const marker of ['```', '~~~~', '  ~~~']) {
    const page = render([
      '# Example', '', marker + 'sh', 'bun create vibelang my-app',
      ...(marker.trim() === '```' ? [] : ['```']), 'cd my-app', marker.trim(), '',
      'The native `compiler` supports [apps](https://example.com).',
      'Install it with your package manager.', '', 'A later paragraph.', '',
    ].join('\n'))
    assert.match(page, /description: "The native compiler supports apps\. Install it with your package manager\."/)
    assert.match(page, /bun create vibelang my-app/)
  }
})

test('a code-only page has no description and code ends an existing paragraph', () => {
  assert.doesNotMatch(render('# Example\n\n```sh\ncommand\n```\n'), /^description:/m)
  assert.match(render('# Example\n\nFirst prose.\n```sh\ncommand\n```\nLater prose.\n'), /description: "First prose\."/)
})

test('a video line becomes a captioned HTML5 player, keeps the description, and stays inside prose only', () => {
  const page = render([
    '# Example', '', 'The intro paragraph.', '', '![Tests in {.vibe} <b>](/videos/clip-1.mp4)', '',
    '```md', '![kept](/videos/clip-1.mp4)', '```', ''
  ].join('\n'))
  assert.match(page, /<video controls preload="metadata" playsInline poster="\/videos\/clip-1\.jpg"><source src="\/videos\/clip-1\.mp4" type="video\/mp4" \/><\/video>/)
  assert.match(page, /<figcaption>Tests in &#123;\.vibe&#125; &lt;b&gt;<\/figcaption>/)
  assert.doesNotMatch(page, /autoPlay|autoplay/)
  assert.match(page, /description: "The intro paragraph\."/)
  assert.match(page, /```md\n!\[kept\]\(\/videos\/clip-1\.mp4\)\n```/)
})

test('Markdown copies drop video lines but keep them inside code fences', async () => {
  const { stripVideos } = await import('./user-docs.mjs')
  const text = ['Intro.', '', '![Caption](/videos/a-1.mp4)', '', '```md', '![Caption](/videos/a-1.mp4)', '```', '![Image](/images/a.png)'].join('\n')
  assert.equal(stripVideos(text), ['Intro.', '', '', '```md', '![Caption](/videos/a-1.mp4)', '```', '![Image](/images/a.png)'].join('\n'))
})

test('a diagram line renders paired light/dark SVG variants, preserves description, and strips cleanly in Markdown copies', async () => {
  const page = render([
    '# Example', '', '![Three channels A!E!R](/diagrams/effect-channels.svg)', '', 'The intro paragraph.', '',
    '```md', '![kept](/diagrams/effect-channels.svg)', '```', ''
  ].join('\n'))
  assert.match(page, /<figure className="vibe-diagram"><img className="vibe-diagram__light" src="\/diagrams\/effect-channels\.svg" alt="Three channels A!E!R" \/><img className="vibe-diagram__dark" src="\/diagrams\/effect-channels-dark\.svg" alt="Three channels A!E!R" \/><figcaption>Three channels A!E!R<\/figcaption><\/figure>/)
  assert.match(page, /description: "The intro paragraph\."/)
  assert.match(page, /```md\n!\[kept\]\(\/diagrams\/effect-channels\.svg\)\n```/)
  const { stripDiagrams } = await import('./user-docs.mjs')
  assert.equal(stripDiagrams('Intro.\n\n![Cap](/diagrams/a-1.svg)\n\n```md\n![Cap](/diagrams/a-1.svg)\n```'), 'Intro.\n\n\n```md\n![Cap](/diagrams/a-1.svg)\n```')
})

test('rendered user docs drop the snippet checker experimental marker, not the code or the prose', () => {
  const page = render([
    '# Example', '', 'Opt in with "vibe": { "experimental": ["builtins"] }. The prose marker // experimental: builtins stays.', '',
    '```vibe', '// experimental: builtins', 'task Fetch {}', '```', '',
    '```ts', 'const marker = "// experimental: builtins"', '```', ''
  ].join('\n'))
  assert.doesNotMatch(page, /^\s*\/\/ experimental:/m)
  assert.match(page, /task Fetch \{\}/)
  assert.match(page, /const marker = "\/\/ experimental: builtins"/)
  assert.match(page, /The prose marker \/\/ experimental: builtins stays/)
})

test('release notes site page assembles unreleased entries from docs/user/changes/ (#472)', () => {
  const root = mkdtempSync(join(tmpdir(), 'vibelang-user-docs-changes-'))
  try {
    cpSync(new URL('.', import.meta.url), join(root, 'site/scripts'), { recursive: true })
    mkdirSync(join(root, 'site/src/pages'), { recursive: true })
    mkdirSync(join(root, 'docs/user/src/setup'), { recursive: true })
    mkdirSync(join(root, 'docs/user/changes'), { recursive: true })
    mkdirSync(join(root, 'docs/tools'), { recursive: true })
    for (const file of ['release-changes.mjs', 'release-publication-checks.mjs']) {
      cpSync(new URL('../../docs/tools/' + file, import.meta.url), join(root, 'docs/tools/' + file))
    }
    writeFileSync(join(root, 'docs/user/inventory.md'), '## V4 sidebar in order\n### Setup\n- [Release notes](src/setup/release-notes.md)\n')
    writeFileSync(join(root, 'docs/user/src/setup/release-notes.md'), [
      '# Release notes', '',
      '## 9.8.8 (unreleased)', '',
      '### Bugs fixed since 9.8.7', '',
      '- Existing fix.', '',
      '## 9.8.7', '',
      '### Bugs fixed since 9.8.6', '',
      '- Prior release fix.', ''
    ].join('\n'))
    writeFileSync(join(root, 'docs/user/changes/vite-fix.md'), 'Vite plugin now resolves relative `.vibe` imports cleanly.\n')
    const result = spawnSync(process.execPath, [join(root, 'site/scripts/sync-user-docs.mjs'), join(root, 'docs/user')], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const page = readFileSync(join(root, 'site/src/pages/setup/release-notes.mdx'), 'utf8')
    assert.match(page, /- Existing fix\./)
    assert.match(page, /- Vite plugin now resolves relative `\.vibe` imports cleanly\./)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('the sync keeps the generated languages page and lists it after Proposals in the sidebar', () => {
  const root = mkdtempSync(join(tmpdir(), 'vibelang-user-docs-languages-'))
  try {
    cpSync(new URL('.', import.meta.url), join(root, 'site/scripts'), { recursive: true })
    mkdirSync(join(root, 'site/src/pages'), { recursive: true })
    mkdirSync(join(root, 'docs/user/src'), { recursive: true })
    writeFileSync(join(root, 'docs/user/inventory.md'), '## V4 sidebar in order\n### Guides\n- [Example](src/example.md)\n')
    writeFileSync(join(root, 'docs/user/src/example.md'), '# Example\n\nText.\n')
    writeFileSync(join(root, 'site/src/pages/languages.mdx'), '---\ntitle: "Languages"\n---\n\n# Languages\n')
    writeFileSync(join(root, 'site/src/pages/proposals.mdx'), '---\ntitle: "Proposals"\n---\n\n# Proposals\n')
    writeFileSync(join(root, 'site/src/pages/stale.mdx'), '# Stale\n')
    const result = spawnSync(process.execPath, [join(root, 'site/scripts/sync-user-docs.mjs'), join(root, 'docs/user')], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(join(root, 'site/src/pages/languages.mdx'), 'utf8'), '---\ntitle: "Languages"\n---\n\n# Languages\n')
    assert.throws(() => readFileSync(join(root, 'site/src/pages/stale.mdx')), /ENOENT/)
    const sidebar = readFileSync(join(root, 'site/sidebar.ts'), 'utf8')
    const entries = JSON.parse(sidebar.slice(sidebar.indexOf('= ') + 2, sidebar.lastIndexOf(' satisfies')))
    assert.deepEqual(entries.slice(-2), [{ text: 'Proposals', link: '/proposals' }, { text: 'Languages', link: '/languages' }])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
