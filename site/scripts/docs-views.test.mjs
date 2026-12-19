import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { chapterChoices, modeChoices, nextMode } from '../src/components/comparisonChoices.ts'
import { EFFECT_UI_DOC_CHAPTERS } from '../src/data/effect-ui-docs.ts'

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')

test('Effect UI choices send the selected value and expose one pressed button', () => {
  function check(buttons, values, selected) {
    assert.deepEqual(buttons.map(button => button.handlers.click), values)
    assert.deepEqual(buttons.filter(button => button.attrs['aria-pressed'] === 'true')
      .map(button => button.elementKey), [selected])
    for (const button of buttons) {
      assert.equal(button._tag, 'Element')
      assert.equal(button.tag, 'button')
      assert.equal(button.attrs.type, 'button')
      assert.equal(button.children[0]._tag, 'Text')
      assert.ok(button.children[0].text.length)
    }
  }
  const modes = ['vibe', 'ts', 'split']
  assert.deepEqual(modes.map(nextMode), ['ts', 'split', 'vibe'])
  for (const mode of modes) {
    for (const location of ['header', 'card']) check(modeChoices(mode, location), modes, mode)
  }
  const chapters = ['all', ...EFFECT_UI_DOC_CHAPTERS.map(c => c.id)]
  for (const id of chapters) check(chapterChoices(id), chapters, id)
})

const SMITHERS_WORDMARK = [
  '███████╗███╗   ███╗██╗████████╗██╗  ██╗███████╗██████╗ ███████╗',
  '██╔════╝████╗ ████║██║╚══██╔══╝██║  ██║██╔════╝██╔══██╗██╔════╝',
  '███████╗██╔████╔██║██║   ██║   ███████║█████╗  ██████╔╝███████╗',
  '╚════██║██║╚██╔╝██║██║   ██║   ██╔══██║██╔══╝  ██╔══██╗╚════██║',
  '███████║██║ ╚═╝ ██║██║   ██║   ██║  ██║███████╗██║  ██║███████║',
  '╚══════╝╚═╝     ╚═╝╚═╝   ╚═╝   ╚═╝  ╚═╝╚══════╝╚═╝  ╚═╝╚══════╝',
].join('\n')

test('README keeps the centered Smithers wordmark, VibeLang tagline, product links and checkout instructions', () => {
  const source = read('../../README.md')
  const mark = source.match(/^<pre align="center">\n([\s\S]*?)\n<\/pre>/)?.[1]
  assert.equal(mark?.split('\n').length, 6)
  assert.equal(mark, SMITHERS_WORDMARK)
  assert.ok(source.includes('<p align="center"><strong>VibeLang brings project-selected syntax to TypeScript.</strong></p>'))
  assert.match(source, /<p align="center">\s*<a href="https:\/\/vibelang\.sh\/">Docs<\/a>/)
  for (const heading of ['Overview', 'Quick start', 'Legacy releases', 'Tests', 'Licensing']) {
    assert.ok(source.includes('## ' + heading + '\n'), heading)
  }
  assert.match(source, /node packages\/compiler\/bin\/vibelang -p my-app/)
  assert.match(source, /maintenance\/0\.0\.x/)
})
