export const budgets = {
  preview: { file: 100_000, total: 1_000_000, sources: 40, manifests: 8 },
  full: { file: 1_000_000, total: 32_000_000, sources: 5000, manifests: 500 },
}

export function isSourcePath(path: string) {
  return /(?:\.(?:tsx?|[cm]ts)$|(?:^|\/)package\.json$)/.test(path)
}

export function safePath(path: string) {
  return path.length <= 220 && path.split('/').every(part =>
    /^[\w@+()[\]-][\w@+()[\]. -]*$/.test(part) && !/[. ]$/.test(part) &&
    !/^(node_modules|dist|coverage|build|vendor|eliza.*|con|prn|aux|nul|com\d|lpt\d)$/i.test(part))
}

export function rank(path: string) {
  return path === 'package.json' ? 0 : /(^|\/)src\//.test(path) ? 1 : 2
}

export function selectFiles<T extends { path: string; mode: string; size: number }>(
  blobs: T[], skipped: string[], mode: keyof typeof budgets,
) {
  const limits = budgets[mode]
  const candidates = blobs.filter(e => {
    if (isSourcePath(e.path)) return true
    if (mode === 'full') skipped.push(e.path + ' · outside TypeScript and package manifests')
    return false
  })
  if (mode === 'preview') skipped.push((blobs.length - candidates.length) + ' other paths outside TS, TSX and package manifests')
  const seen = new Set<string>()
  let bytes = 0
  let sources = 0
  let manifests = 0
  return candidates.sort((a, b) => rank(a.path) - rank(b.path)).filter(entry => {
    const { path, size } = entry
    const manifest = path.endsWith('.json')
    let reason
    if (!/^100(644|755)$/.test(entry.mode) || !safePath(path) || seen.has(path.toLowerCase()) || /\.d\.[cm]?ts$/.test(path)) reason = 'unsupported path, declaration or link'
    else if (!Number.isSafeInteger(size) || size < 0 || size > limits.file || bytes + size > limits.total) reason = 'size limit'
    else if (manifest ? manifests >= limits.manifests : sources >= limits.sources) reason = 'file limit'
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
}
