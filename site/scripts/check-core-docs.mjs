import assert from 'node:assert/strict'
import {readFileSync, writeFileSync} from 'node:fs'

const output = new URL('../dist/public/', import.meta.url)
const read = path => readFileSync(new URL(path, output), 'utf8')
const home = read('index.html')
const lesson = read('001-onboarding/index.html')
const hero = home.match(/<main\b[^>]*class="vibe-home"[^>]*>([\s\S]*?)<\/main>/)?.[1]
assert.ok(hero, 'expected a rendered VibeLang homepage')
assert.match(hero, /Start with TypeScript/)
assert.doesNotMatch(hero, /effect\.ts|effect function|Effect UI|Smithers|theorem/)
assert.match(home, /\/setup\/language-plugins/)
assert.match(lesson, /Hello,/)
assert.match(lesson, /tsconfig\.json/)
assert.match(read('setup/language-plugins/index.html'), /vibelang-proofs/)
const core = new URL('../../docs/user/', import.meta.url)
const guidance = ['llms-essentials.md', 'src/001-onboarding.md', 'src/setup/new-project.md', 'src/setup/existing-project.md', 'src/setup/vibelang-cli.md', 'src/setup/language-plugins.md']
  .map(path => readFileSync(new URL(path, core), 'utf8')).join('\n\n')
const current = '# VibeLang development documentation\n\n' + guidance
writeFileSync(new URL('llms.txt', output), current)
writeFileSync(new URL('llms-full.txt', output), current + '\n\n## Historical reference\n\nThe 0.0.x documentation is available at https://github.com/smithersai/vibelang/tree/maintenance/0.0.x/docs/user/src.\n')
console.log('Checked the rendered homepage, TypeScript onboarding, plugin guide, and agent documentation.')
