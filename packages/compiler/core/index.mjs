import { resolve as resolveImport } from "import-meta-resolve"
import { pathToFileURL } from "node:url"
import ts from "typescript"

export function definePlugin(plugin) {
  if (!plugin || typeof plugin.name !== "string" || !plugin.name.trim() || typeof plugin.transform !== "function" ||
      !Array.isArray(plugin.forms) || plugin.forms.some(form => typeof form !== "string" || !form.trim())) {
    throw new Error("A language plugin must declare a name, an array of syntax forms, and a transform function")
  }
  for (const key of ["before", "after"]) {
    if (plugin[key] !== undefined && (!Array.isArray(plugin[key]) || plugin[key].some(name => typeof name !== "string" || !name))) {
      throw new Error(plugin.name + ": " + key + " must list plugin names")
    }
  }
  return plugin
}

export async function loadPlugins(configPath) {
  const parsed = ts.readConfigFile(configPath, ts.sys.readFile)
  if (parsed.error) throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"))
  const entries = parsed.config?.plugins ?? []
  if (!Array.isArray(entries)) throw new Error(configPath + ": plugins must be an array")
  const parent = pathToFileURL(configPath).href
  const plugins = []
  const forms = new Map()
  const names = new Set()
  for (const entry of entries) {
    const specifier = typeof entry === "string" ? entry : entry?.package
    if (typeof specifier !== "string" || !specifier) throw new Error(configPath + ": each plugin needs a package name")
    const url = resolveImport(specifier, parent)
    if (!url.startsWith("file:")) throw new Error(configPath + ": language plugins must be installed packages or local files")
    const plugin = definePlugin((await import(url)).default)
    if (names.has(plugin.name)) throw new Error(configPath + ": duplicate plugin " + plugin.name)
    names.add(plugin.name)
    for (const form of plugin.forms) {
      if (forms.has(form)) throw new Error(configPath + ": syntax form " + form + " is claimed by both " + forms.get(form) + " and " + plugin.name)
      forms.set(form, plugin.name)
    }
    plugins.push({ plugin, options: typeof entry === "string" ? undefined : entry.options })
  }
  const prerequisites = new Map(plugins.map(({plugin}) => [plugin.name, new Set()]))
  for (const {plugin} of plugins) {
    for (const earlier of plugin.after ?? []) if (names.has(earlier)) prerequisites.get(plugin.name).add(earlier)
    for (const later of plugin.before ?? []) prerequisites.get(later)?.add(plugin.name)
  }
  const ordered = []
  while (prerequisites.size) {
    const next = plugins.find(({plugin}) => prerequisites.get(plugin.name)?.size === 0)
    if (!next) throw new Error(configPath + ": cyclic plugin ordering among " + [...prerequisites.keys()].join(", "))
    ordered.push(next)
    prerequisites.delete(next.plugin.name)
    for (const waiting of prerequisites.values()) waiting.delete(next.plugin.name)
  }
  return ordered
}

// Each span maps an unchanged slice or the replacement of one original range.
// Store spans rather than one mapping per UTF-16 code unit.
function originalPosition(spans, position, atEnd) {
  for (const span of spans) {
    if (position < span.end || atEnd && position === span.end) {
      return span.unchanged ? span.original + position - span.start : atEnd ? span.originalEnd : span.original
    }
  }
  return spans.at(-1)?.originalEnd ?? position
}

export function transformSource(fileName, original, plugins, context = {}) {
  let source = original
  const stages = []
  const diagnostics = []
  const mapPosition = (offset, atEnd = false) => {
    for (let i = stages.length - 1; i >= 0; i--) offset = originalPosition(stages[i], offset, atEnd)
    return offset
  }
  for (const { plugin, options } of plugins) {
    const result = plugin.transform({ ...context, fileName, source, typescript: ts, options })
    if (!Array.isArray(result?.edits)) throw new Error(plugin.name + ": expected an array of edits")
    for (const issue of result.diagnostics ?? []) {
      const start = mapPosition(issue.start)
      const end = mapPosition(issue.start + issue.length, true)
      diagnostics.push({ ...issue, start, length: Math.max(0, end - start), plugin: plugin.name })
    }
    if (!result.edits.length) continue
    const chunks = []
    const spans = []
    let from = 0, to = 0
    function append(text, start, end, unchanged) {
      chunks.push(text)
      spans.push({ start: to, end: to + text.length, original: start, originalEnd: end, unchanged })
      to += text.length
    }
    for (const { start, end, text } of [...result.edits].sort((a,b) => a.start - b.start || a.end - b.end)) {
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < from || end < start || end > source.length || typeof text !== "string") {
        throw new Error(plugin.name + ": invalid or overlapping edit in " + fileName)
      }
      if (start > from) append(source.slice(from, start), from, start, true)
      append(text, start, end, false)
      from = end
    }
    if (from < source.length) append(source.slice(from), from, source.length, true)
    stages.push(spans)
    source = chunks.join("")
  }
  function generatedPosition(offset, atEnd = false) {
    for (const spans of stages) {
      const span = spans.find(part => offset < part.originalEnd || atEnd && offset === part.originalEnd)
      offset = span ? span.unchanged ? span.start + offset - span.original : atEnd ? span.end : span.start : spans.at(-1)?.end ?? offset
    }
    return offset
  }
  function isEditableSpan(start, length) {
    if (start < 0 || length < 0 || start + length > source.length) return false
    for (let i = stages.length - 1; i >= 0; i--) {
      const copied = stages[i].find(part => part.unchanged && part.start <= start && start + length <= part.end)
      if (!copied) return false
      start = copied.original + start - copied.start
    }
    return true
  }
  return { source, diagnostics, originalPosition: mapPosition, generatedPosition, isEditableSpan }
}
