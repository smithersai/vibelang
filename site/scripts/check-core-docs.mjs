import assert from 'node:assert/strict'
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { coreRoutes } from './core-routes.mjs'

const output = new URL('../dist/public/', import.meta.url)
const read = path => readFileSync(new URL(path, output), 'utf8')
const home = read('index.html')
const lesson = read('001-onboarding/index.html')
const hero = home.match(/<main\b[^>]*class="vibe-home"[^>]*>([\s\S]*?)<\/main>/)?.[1]
assert.ok(hero, 'expected a rendered VibeLang homepage')
assert.match(hero, /Start with TypeScript/)
const content = hero.match(/<div class="vibe-home__content">([\s\S]*)<\/div>\s*$/)?.[1]
assert.ok(content?.includes('<pre') && content.match(/<h2\b/g)?.length === 2, 'keep both sections in the homepage layout')
assert.doesNotMatch(hero, /effect\.ts|effect function|Effect UI|Smithers|theorem/)
assert.match(home, /\/setup\/language-plugins/)
assert.match(lesson, /Hello,/)
assert.match(lesson, /tsconfig\.json/)
assert.match(read('setup/language-plugins/index.html'), /vibelang-proofs/)
const core = new URL('../../docs/user/', import.meta.url)
const origin = process.env.VIBELANG_DOCS_ORIGIN ?? 'https://vibelang.sh'
const guidance = [readFileSync(new URL('llms-essentials.md', core), 'utf8')]
for (const page of coreRoutes.keys()) {
  const source = readFileSync(new URL('src/' + page, core), 'utf8')
  const markdown = source.replace(/\]\(([^)]+\.md)\)/g, (_, link) =>
    '](' + new URL(link, origin + '/' + page).href + ')')
  writeFileSync(new URL(page, output), markdown)
  guidance.push(markdown)
}
copyFileSync(new URL('001-onboarding.md', output), new URL('index.md', output))
copyFileSync(new URL('../../packages/compiler/skills/vibelang/SKILL.md', import.meta.url), new URL('SKILL.md', output))
const current = '# VibeLang development documentation\n\n' + guidance.join('\n\n')
writeFileSync(new URL('llms.txt', output), current)
writeFileSync(new URL('llms-full.txt', output), current + '\n\n## Historical reference\n\nThe 0.0.x documentation is available at https://github.com/smithersai/vibelang/tree/maintenance/0.0.x/docs/user/src.\n')
console.log('Checked the rendered homepage, TypeScript onboarding, plugin guide, and agent documentation.')
