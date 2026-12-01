import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { provenance, sources } from '../../docs/tools/check-public-provenance.mjs'
import {
  CONVERT_FORM, entryFromPackage, entryLinks, readRepository, registryProblems, renderLanguagesMarkdown,
  renderLanguagesPage, resolveLink,
} from './languages-docs.mjs'

const file = (rel) => fileURLToPath(new URL(rel, import.meta.url))
const script = file('./languages-docs.mjs')
const repo = file('../../')
const TWEET = file('../../packages/lang-cli/test/fixtures/tweet/package.json')
const ETH = file('../../packages/lang-cli/test/fixtures/eth/package.json')
const SCAFFOLD = file('./fixtures/languages/scaffold/package.json')
const INVALID = file('./fixtures/languages/invalid/package.json')
const FIXED = file('./fixtures/languages/registry.json')
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

/** Runs the script on a scratch registry and page; returns the process result and what it wrote. */
function cli(args, seed) {
  const dir = mkdtempSync(join(tmpdir(), 'vibelang-languages-'))
  try {
    const registry = join(dir, 'languages.json')
    const page = join(dir, 'languages.mdx')
    if (seed) writeFileSync(registry, JSON.stringify(seed))
    const r = spawnSync(process.execPath, [script, ...args, '--registry', registry, '--page', page], { encoding: 'utf8', cwd: repo })
    return {
      status: r.status, stdout: r.stdout, stderr: r.stderr, dir,
      registry: existsSync(registry) ? readFileSync(registry, 'utf8') : undefined,
      page: existsSync(page) ? readFileSync(page, 'utf8') : undefined,
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
const added = (args, seed) => {
  const r = cli(args, seed)
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.registry).languages
}

test('a fixed registry renders the expected page and Markdown body', () => {
  const registry = readJson(FIXED)
  assert.deepEqual(registryProblems(registry), [])
  assert.equal(renderLanguagesPage(registry), readFileSync(file('./fixtures/languages/expected.mdx'), 'utf8'))
  assert.equal(renderLanguagesMarkdown(registry), readFileSync(file('./fixtures/languages/expected.md'), 'utf8'))
  const page = renderLanguagesPage(registry)
  assert.match(page, /^---\ntitle: "Languages"\ndescription: ".+"\n---\n\n# Languages\n/)
  // The table columns of design feature 13, listed entries before the convert link and the example section.
  assert.match(page, /\| Language \| Extension \| Skill \| Playground \| MCP \| Explainer \| Health \|/)
  const at = (s) => page.indexOf(s)
  assert.ok(at('## Listed languages') < at('## Convert my repo') && at('## Convert my repo') < at('## Example entry'))
  assert.ok(at('| eth-slice 0.0.1 |') < at('## Convert my repo'))
  assert.ok(at('| tweet-fixture 0.0.1 |') > at('## Example entry'), 'the example entry is shown only under "Example entry"')
  assert.ok(page.includes(`[convert-my-repo request](${CONVERT_FORM})`))
  // External playground and MCP links are page content.
  assert.ok(page.includes('[playground](https://play.acme.example/order)'))
  assert.ok(page.includes('`order-lang mcp --stdio`, [mcp.acme.example](https://mcp.acme.example/order)'))
  // The badge is text from the snapshot, never an image.
  assert.ok(page.includes('[health: 2 failing](https://unpkg.com/@acme/order-lang@1.2.0/generated/health.json)'))
  assert.ok(page.includes('[health: passing](https://github.com/example-org/demo-lang/blob/HEAD/lang/generated/health.json)'))
  assert.doesNotMatch(page, /!\[|<img|shields\.io/)
})

test('the link rules: https as is, unpkg when published, the repository blob otherwise, else plain code', () => {
  const base = { package: 'demo-lang', version: '0.1.0', published: false }
  assert.equal(resolveLink({ ...base, published: true }, 'https://play.example/x'), 'https://play.example/x')
  assert.equal(resolveLink(base, 'https://play.example/x'), 'https://play.example/x')
  assert.equal(resolveLink({ ...base, published: true, repository: 'https://github.com/o/r' }, 'generated/skills/demo/SKILL.md'), 'https://unpkg.com/demo-lang@0.1.0/generated/skills/demo/SKILL.md')
  assert.equal(resolveLink({ ...base, package: '@scope/demo', published: true }, 'generated/x.html'), 'https://unpkg.com/@scope/demo@0.1.0/generated/x.html')
  assert.equal(resolveLink({ ...base, repository: 'https://github.com/o/r' }, 'generated/explainer.html'), 'https://github.com/o/r/blob/HEAD/generated/explainer.html')
  assert.equal(resolveLink({ ...base, repository: 'https://github.com/o/r', directory: 'langs/demo' }, 'generated/explainer.html'), 'https://github.com/o/r/blob/HEAD/langs/demo/generated/explainer.html')
  assert.equal(resolveLink(base, 'generated/explainer.html'), null)
  const page = renderLanguagesMarkdown({ languages: [{ ...base, vibelang: { ...readJson(SCAFFOLD).vibelang } }] })
  assert.ok(page.includes('| demo 0.1.0 | `.demo` | `generated/skills/demo/SKILL.md` | `generated/playground.html` | `demo mcp --stdio` | `generated/explainer.html` | `generated/health.json` (no snapshot) |'), page)
})

test('repository values normalise to an https web URL', () => {
  const url = (r) => readRepository(r).repository
  assert.equal(url('git+https://github.com/o/r.git'), 'https://github.com/o/r')
  assert.equal(url('github:o/r'), 'https://github.com/o/r')
  assert.equal(url('o/r'), 'https://github.com/o/r')
  assert.equal(url('gitlab:o/r'), 'https://gitlab.com/o/r')
  assert.equal(url('git@github.com:o/r.git'), 'https://github.com/o/r')
  assert.equal(url('git://github.com/o/r.git'), 'https://github.com/o/r')
  assert.equal(url('https://GitHub.com/o/r/'), 'https://github.com/o/r')
  assert.deepEqual(readRepository({ type: 'git', url: 'https://github.com/o/r.git', directory: './packages/demo/' }), { repository: 'https://github.com/o/r', directory: 'packages/demo' })
  assert.deepEqual(readRepository(undefined), {})
  assert.throws(() => readRepository('file:../r'), /not a repository URL/)
  assert.throws(() => readRepository({ url: 'https://github.com/o/r', directory: '../up' }), /inside the repository/)
})

test('--add reads the tweet fixture\'s package.json', () => {
  const pkg = readJson(TWEET)
  const [entry] = added(['--add', TWEET])
  assert.deepEqual(entry, { package: 'tweet-fixture', version: pkg.version, published: false, vibelang: pkg.vibelang })
  assert.equal(entry.vibelang.extension, '.tweet')
  // Its health file is not written yet, so there is no badge to snapshot; the page says so.
  assert.equal(existsSync(join(TWEET, '..', pkg.vibelang.health)), false)
  const [example] = added(['--add', TWEET, '--example'])
  assert.equal(example.example, true)
  const r = cli(['--add', TWEET, '--published'])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /a private package is not on npm/)
})

test('--add reads the eth slice\'s package.json', () => {
  const pkg = readJson(ETH)
  const [entry] = added(['--add', ETH])
  assert.deepEqual(entry, { package: 'eth-slice', version: pkg.version, published: false, vibelang: pkg.vibelang })
  assert.equal(entry.vibelang.extension, '.eth')
})

test('--add reads a scaffold-shaped package.json: repository, directory, health badge and every link', () => {
  const pkg = readJson(SCAFFOLD)
  const expected = {
    package: 'demo-lang', version: '0.1.0', published: false,
    repository: 'https://github.com/example-org/demo-lang', directory: 'lang',
    vibelang: pkg.vibelang, badge: { message: 'passing', color: 'brightgreen' },
  }
  const [entry] = added(['--add', SCAFFOLD])
  assert.deepEqual(entry, expected)
  const blob = (p) => `https://github.com/example-org/demo-lang/blob/HEAD/lang/${p}`
  assert.deepEqual(entryLinks(entry), {
    skill: { value: 'generated/skills/demo/SKILL.md', href: blob('generated/skills/demo/SKILL.md') },
    explainer: { value: 'generated/explainer.html', href: blob('generated/explainer.html') },
    playground: { value: 'generated/playground.html', href: blob('generated/playground.html') },
    'grammar.lark': { value: 'generated/demo.lark', href: blob('generated/demo.lark') },
    'grammar.treeSitter': { value: 'generated/tree-sitter', href: blob('generated/tree-sitter') },
    'grammar.textmate': { value: 'generated/syntaxes/demo.tmLanguage.json', href: blob('generated/syntaxes/demo.tmLanguage.json') },
    health: { value: 'generated/health.json', href: blob('generated/health.json') },
  })
  const [published] = added(['--add', SCAFFOLD, '--published'])
  assert.deepEqual(published, { ...expected, published: true })
  assert.equal(entryLinks(published).skill.href, 'https://unpkg.com/demo-lang@0.1.0/generated/skills/demo/SKILL.md')
})

test('--add inserts sorted, replaces by package name, and --remove deletes', () => {
  let languages = added(['--add', TWEET])
  const seed = { languages }
  languages = added(['--add', SCAFFOLD], seed)
  languages = added(['--add', ETH], { languages })
  assert.deepEqual(languages.map((e) => e.package), ['demo-lang', 'eth-slice', 'tweet-fixture'])
  languages = added(['--add', SCAFFOLD, '--published'], { languages })
  assert.deepEqual(languages.map((e) => [e.package, e.published]), [['demo-lang', true], ['eth-slice', false], ['tweet-fixture', false]])
  languages = added(['--remove', 'eth-slice'], { languages })
  assert.deepEqual(languages.map((e) => e.package), ['demo-lang', 'tweet-fixture'])
  const missing = cli(['--remove', 'nope'], { languages })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /no entry for nope/)
})

test('an invalid vibelang field is rejected with every problem and nothing is written', () => {
  const seed = { languages: added(['--add', TWEET]) }
  const r = cli(['--add', INVALID], seed)
  assert.equal(r.status, 1)
  for (const problem of ['`vibelang.kit`', '`vibelang.definition`', '`vibelang.skill`', '`vibelang.colour`: unknown key', '`vibelang.name`', '`vibelang.hash`'])
    assert.ok(r.stderr.includes(problem), `${problem} in ${r.stderr}`)
  assert.equal(r.registry, JSON.stringify(seed))
  assert.equal(r.page, undefined)
  assert.throws(() => entryFromPackage({ name: 'x', version: '1.0.0' }), /no `vibelang` field/)
  assert.throws(() => entryFromPackage({ name: 'Bad Name', version: 'one', vibelang: readJson(SCAFFOLD).vibelang }), /`name`[\s\S]*`version`/)
  assert.throws(() => entryFromPackage(readJson(SCAFFOLD), { readHealth: () => '{"badge":{"message":"<img src=x>","color":"red"}}' }), /badge\.message/)
  assert.ok(registryProblems({ languages: [{ ...readJson(FIXED).languages[0], vibelang: { kit: 1 } }] }).length > 0)
  assert.ok(registryProblems({ languages: [readJson(FIXED).languages[1], readJson(FIXED).languages[0]] }).some((p) => /sorted/.test(p)))
})

test('the registry and page hold no absolute paths of this machine', () => {
  const r = cli(['--add', SCAFFOLD, '--published'], { languages: added(['--add', TWEET, '--example']) })
  assert.equal(r.status, 0, r.stderr)
  for (const text of [r.registry, r.page, readFileSync(file('../languages.json'), 'utf8'), readFileSync(file('../src/pages/languages.mdx'), 'utf8')]) {
    for (const path of [repo, homedir(), tmpdir(), r.dir, '/Users/', '/home/', '/private/']) assert.ok(!text.includes(path), path)
  }
})

test('--check passes on the committed page and fails on a stale one', () => {
  const ok = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8', cwd: repo })
  assert.equal(ok.status, 0, ok.stderr)
  const dir = mkdtempSync(join(tmpdir(), 'vibelang-languages-'))
  try {
    const page = join(dir, 'languages.mdx')
    writeFileSync(page, readFileSync(file('../src/pages/languages.mdx'), 'utf8').replace('tweet-fixture', 'tweet-fixtur'))
    const stale = spawnSync(process.execPath, [script, '--check', '--page', page], { encoding: 'utf8', cwd: repo })
    assert.equal(stale.status, 1)
    assert.match(stale.stderr, /is stale; run node site\/scripts\/languages-docs\.mjs --write/)
    const usage = spawnSync(process.execPath, [script], { encoding: 'utf8', cwd: repo })
    assert.equal(usage.status, 2)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the committed registry is one example entry ingested from the tweet fixture\'s package.json', () => {
  const committed = readJson(file('../languages.json'))
  const [entry] = added(['--add', TWEET, '--example'])
  assert.deepEqual(committed, { languages: [entry] })
  const page = readFileSync(file('../src/pages/languages.mdx'), 'utf8')
  assert.equal(page, renderLanguagesPage(committed))
  assert.match(page, /No language is listed yet\./)
  assert.match(page, /## Example entry[\s\S]*\| tweet-fixture 0\.0\.1 \| `\.tweet` \|/)
})

test('the page is a public provenance source and passes it, with the conversion described as a durable flow', () => {
  assert.ok(sources.includes('site/src/pages/languages.mdx'))
  for (const page of [readFileSync(file('../src/pages/languages.mdx'), 'utf8'), renderLanguagesPage(readJson(FIXED))]) {
    assert.deepEqual(provenance('site/src/pages/languages.mdx', page), [])
    assert.match(page, /A durable conversion flow/)
    assert.doesNotMatch(page, /smithers flow/i)
  }
})
