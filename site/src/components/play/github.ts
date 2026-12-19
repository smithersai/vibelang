import type { Project } from './project.ts'

interface Entry { path: string; type: string; mode: string; size: number }

// Read public blobs at one immutable commit. No repo configuration, credentials,
// submodules, redirects, remote imports or package resolution.
async function read(url: string, limit: number, signal: AbortSignal) {
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal,
  })
  if (!response.ok || !response.body) {
    if (response.status === 403 || response.status === 429) throw Error('GitHub denied access or rate limited requests. Try again later.')
    throw Error('GitHub returned ' + response.status + '. Check the URL and public access.')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  let text = ''
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      limit -= value.length
      if (limit < 0) throw Error('GitHub response exceeds the size limit.')
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    if (text.includes('\0')) throw Error('Binary file')
    return text
  } finally {
    await reader.cancel()
  }
}

function safePath(path: string) {
  return path.length <= 220 && path.split('/').every(part =>
    /^[\w@+()[\]-][\w@+()[\]. -]*$/.test(part) && !/[. ]$/.test(part) &&
    !/^(node_modules|dist|coverage|build|vendor|eliza.*|con|prn|aux|nul|com\d|lpt\d)$/i.test(part))
}

export async function importProject(url: string, signal: AbortSignal, progress: (status: string) => void) {
  const match = /^https:\/\/github\.com\/([a-z\d-]+)\/([a-z\d_-][\w.-]*?)\/?$/i.exec(url.trim())
  if (!match) throw Error('Enter a repository URL like https://github.com/owner/repo.')
  const name = match[1] + '/' + match[2].replace(/\.git$/i, '')
  if (/eliza/i.test(name)) throw Error('This repository is unsupported.')
  const api = 'https://api.github.com/repos/' + name
  progress('Reading default branch…')
  const [head] = JSON.parse(await read(api + '/commits?per_page=1', 1_000_000, signal))
  const sha = head?.sha
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('Could not identify the default branch.')
  const { tree, truncated }: { tree: Entry[]; truncated: boolean } = JSON.parse(
    await read(api + '/git/trees/' + sha + '?recursive=1', 8_000_000, signal))
  const project: Project = { name, revision: sha, files: [], manifests: [], skipped: [] }
  const { skipped } = project
  if (truncated) skipped.push('GitHub truncated the tree. Additional files are unknown.')
  const blobs = tree.filter(e => e.type !== 'tree')
  const candidates = blobs.filter(e => /(?:\.tsx?$|(?:^|\/)package\.json$)/.test(e.path))
  skipped.push((blobs.length - candidates.length) + ' other paths outside TS, TSX and package manifests')
  const rank = (path: string) => path === 'package.json' ? 0 : /(^|\/)src\//.test(path) ? 1 : 2
  const seen = new Set<string>()
  let bytes = 0
  let sources = 0
  let manifests = 0
  const selected = candidates.sort((a, b) => rank(a.path) - rank(b.path)).filter(entry => {
    const { path, size } = entry
    const manifest = path.endsWith('.json')
    let reason
    if (!/^100(644|755)$/.test(entry.mode) || !safePath(path) || seen.has(path.toLowerCase()) || /\.d\.ts$/.test(path)) reason = 'unsupported path, declaration or link'
    else if (!Number.isSafeInteger(size) || size < 0 || size > 100_000 || bytes + size > 1_000_000) reason = 'size limit'
    else if (manifest ? manifests >= 8 : sources >= 40) reason = 'file limit'
    if (reason) {
      skipped.push(path + ' · ' + reason)
      return false
    }
    seen.add(path.toLowerCase())
    bytes += size
    if (manifest) manifests++
    else sources++
    return true
  })
  for (let i = 0; i < selected.length; i += 5) {
    progress('Reading files ' + (i + 1) + '–' + Math.min(i + 5, selected.length) + ' of ' + selected.length)
    await Promise.all(selected.slice(i, i + 5).map(async ({ path }) => {
      try {
        const encoded = path.split('/').map(encodeURIComponent).join('/')
        const source = await read('https://raw.githubusercontent.com/' + name + '/' + sha + '/' + encoded, 100_000, signal)
        const target = path.endsWith('.json') ? project.manifests : project.files
        target.push({ path, source })
      } catch (error) {
        signal.throwIfAborted()
        skipped.push(path + ' · ' + String(error))
      }
    }))
  }
  if (!project.files.length) throw Error('No readable .ts or .tsx sources within limits. ' + skipped.slice(0, 4).join(' · '))
  project.files.sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path))
  return project
}
