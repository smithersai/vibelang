import {readFileSync} from 'node:fs'

const file = new URL('../../packages/compiler/package.json', import.meta.url)
const manifest = JSON.parse(readFileSync(file, 'utf8'))
if (manifest.private) {
  console.error('The modular release is on hold. Use npm pack to test development packages.')
  process.exitCode = 1
}
