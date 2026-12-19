import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { strToU8, zipSync } from 'fflate'

// Distribute the same source and parser as the page, with no install step and
// no dependency resolution from the directory being analyzed.
const site = new URL('../', import.meta.url)
const files = {
  'package.json': strToU8('{"type":"module","private":true}\n'),
  'README.md': readFileSync(new URL('scripts/vibe-project.md', site)),
  LICENSE: readFileSync(new URL('../LICENSE', site)),
}
for (const path of [
  'scripts/vibe-project.mjs',
  ...['analyze.ts', 'dialect.mjs', 'export.ts', 'github.ts', 'project.ts', 'selection.ts']
    .map(file => 'src/components/play/' + file),
  'node_modules/typescript/lib/typescript.js',
  'node_modules/typescript/package.json',
  'node_modules/typescript/LICENSE.txt',
  'node_modules/typescript/ThirdPartyNoticeText.txt',
  'node_modules/fflate/package.json',
  'node_modules/fflate/esm/index.mjs',
  'node_modules/fflate/LICENSE',
]) files[path] = readFileSync(new URL(path, site))

const output = new URL('dist/public/', site)
mkdirSync(output, { recursive: true })
writeFileSync(new URL('vibe-project.zip', output), zipSync(files, { mtime: new Date(2026, 0, 1) }))
