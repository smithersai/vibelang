#!/usr/bin/env node
import {
  closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readFileSync,
  readSync, realpathSync, writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { analyze } from '../src/components/play/analyze.ts'
import { archive } from '../src/components/play/export.ts'
import { importProject } from '../src/components/play/github.ts'
import { isSourcePath, safePath, selectFiles } from '../src/components/play/selection.ts'

const usage = 'node scripts/vibe-project.mjs <local-folder | https://github.com/owner/repo> <new-output.zip>'

function inside(root, file) {
  const path = relative(root, file)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

function readSource(root, entry) {
  const filename = join(root, entry.path)
  if (!inside(root, realpathSync(filename))) throw Error('outside project')
  const fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || entry.dev !== stat.dev ||
        entry.ino !== stat.ino || entry.size !== stat.size) throw Error('file changed or linked')
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset)
      if (!n) throw Error('incomplete read')
      offset += n
    }
    if (bytes.includes(0)) throw Error('binary file')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } finally {
    closeSync(fd)
  }
}

function localProject(folder, output) {
  const root = realpathSync(folder)
  if (inside(root, output)) throw Error('Choose an output outside the source folder.')
  if (/eliza/i.test(basename(root))) throw Error('Unsupported project.')
  if (!lstatSync(root).isDirectory()) throw Error('Select a project directory.')
  const project = { name: basename(root), mode: 'local', files: [], manifests: [], skipped: [] }
  const { skipped } = project
  const candidates = []
  const pending = ['']
  let remaining = 100000
  while (pending.length) {
    const parent = pending.pop()
    const dir = join(root, parent)
    try {
      if (!inside(root, realpathSync(dir)) || !lstatSync(dir).isDirectory()) throw Error('linked directory')
      const handle = opendirSync(dir)
      try {
        for (let item; (item = handle.readSync());) {
          if (--remaining < 0) break
          const path = parent ? parent + '/' + item.name : item.name
          if (!safePath(path) || item.isSymbolicLink()) skipped.push(path + ' · excluded path or link')
          else if (item.isDirectory()) pending.push(path)
          else if (!item.isFile() || !isSourcePath(path)) skipped.push(path + ' · unsupported file')
          else {
            try {
              const stat = lstatSync(join(root, path))
              if (!stat.isFile() || stat.nlink !== 1) throw Error('linked file')
              candidates.push({ path, size: stat.size, ino: stat.ino, dev: stat.dev, mode: '100644' })
            } catch { skipped.push(path + ' · unreadable or linked file') }
          }
        }
      } finally { handle.closeSync() }
    } catch { skipped.push((parent || '.') + ' · unreadable directory') }
    if (remaining < 0) throw Error('More than 100,000 entries. Select a smaller folder.')
  }
  candidates.sort((a, b) => a.path.localeCompare(b.path))
  for (const entry of selectFiles(candidates, skipped, 'full')) {
    try {
      const source = readSource(root, entry)
      const target = entry.path.endsWith('.json') ? project.manifests : project.files
      target.push({ path: entry.path, source })
    } catch (error) { skipped.push(entry.path + ' · ' + (error.code ?? error.message)) }
  }
  return project
}

async function main(args) {
  if (args.length !== 2 || !args[1].endsWith('.zip')) throw Error(usage)
  const [input, destination] = args
  const output = join(realpathSync(dirname(resolve(destination))), basename(destination))
  const project = /^[a-z]+:\/\//i.test(input)
    ? await importProject(input, AbortSignal.timeout(15 * 60 * 1000), message => console.error(message), 'full')
    : localProject(input, output)
  const report = analyze(project)
  const verified = report.files.filter(file => file.output !== undefined)
  if (report.skipped.length) {
    console.error(report.skipped.length + ' exclusions or warnings. See analysis.json for the complete list.')
    for (const reason of report.skipped.slice(0, 5)) console.error(JSON.stringify(reason))
  }
  if (!verified.length) throw Error('No eligible source could be round-tripped. No ZIP written.')
  const plugin = readFileSync(new URL('../src/components/play/dialect.mjs', import.meta.url), 'utf8')
  writeFileSync(output, archive(project, report, plugin), { flag: 'wx', mode: 0o600 })
  console.log(verified.length + '/' + project.files.length + ' sources verified, ' +
    project.manifests.length + ' manifests read, ' + report.concepts.length + ' declarations. ZIP written.')
}

main(process.argv.slice(2)).catch(error => {
  console.error(error.code === 'EEXIST' ? 'Output exists. Choose a new ZIP name.' : error.message)
  process.exitCode = 1
})
