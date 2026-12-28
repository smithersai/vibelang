import { resolve as resolveImport } from "import-meta-resolve"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import ts from "typescript"

export function definePlugin(plugin) {
  if (!plugin || typeof plugin.name !== "string" || !plugin.name.trim() || typeof plugin.transform !== "function" ||
      !Array.isArray(plugin.forms) || plugin.forms.some(form => typeof form !== "string" || !form.trim())) {
    throw new Error("A language plugin must declare a name, an array of syntax forms, and a transform function")
  }
  if (plugin.phase !== undefined && !["syntax", "validation"].includes(plugin.phase)) {
    throw new Error(plugin.name + ": phase must be syntax or validation")
  }
  if (plugin.checkProject !== undefined && typeof plugin.checkProject !== "function") {
    throw new Error(plugin.name + ": checkProject must be a function")
  }
  for (const key of ["before", "after"]) {
    if (plugin[key] !== undefined && (!Array.isArray(plugin[key]) || plugin[key].some(name => typeof name !== "string" || !name.trim()))) {
      throw new Error(plugin.name + ": " + key + " must list plugin names")
    }
  }
  if (typeof plugin.keywords !== "function") checkKeywords(plugin.name, plugin.keywords)
  return plugin
}

function checkKeywords(name, keywords) {
  if (keywords !== undefined && (!keywords || typeof keywords !== "object" || Array.isArray(keywords) ||
      Object.entries(keywords).some(([word, text]) => !/^\S+$/.test(word) || typeof text !== "string"))) {
    throw new Error(name + ": keywords must map each keyword to Markdown text")
  }
  return keywords
}

// The words can come from the project's options, as in a configurable vocabulary.
export function pluginKeywords({ plugin, options }) {
  const { keywords } = plugin
  return (typeof keywords === "function" ? checkKeywords(plugin.name, keywords(options)) : keywords) ?? {}
}

function configEntries(configPath, observeConfig) {
  const visited = new Set()
  const active = new Set()
  const entries = []
  function visit(rawPath) {
    const path = resolve(rawPath)
    const parent = pathToFileURL(path).href
    if (active.has(parent)) throw new Error("Cycle in language configuration: " + [...active, parent].join(" -> "))
    if (visited.has(parent)) return
    active.add(parent)
    observeConfig?.(path)
    const parsed = ts.readConfigFile(ts.normalizePath(path), ts.sys.readFile)
    if (parsed.error) throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"))
    const config = parsed.config
    if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error(path + ": expected a configuration object")
    const bases = typeof config.extends === "string" ? [config.extends] : config.extends ?? []
    if (!Array.isArray(bases) || bases.some(base => typeof base !== "string" || !base)) {
      throw new Error(path + ": extends must name a JSON preset or an array of presets")
    }
    for (const base of bases) {
      const url = resolveImport(base, parent)
      if (!url.startsWith("file:")) throw new Error(path + ": presets must resolve to installed or local files")
      visit(fileURLToPath(url))
    }
    const plugins = config.plugins ?? []
    if (!Array.isArray(plugins)) throw new Error(path + ": plugins must be an array")
    for (const entry of plugins) entries.push({entry, parent})
    active.delete(parent)
    visited.add(parent)
  }
  visit(configPath)
  return entries
}

export function hasConfiguredPlugins(configPath, observeConfig) {
  return !!configPath && configEntries(configPath, observeConfig).length > 0
}

export async function loadPlugins(configPath, observeConfig, importPlugin = url => import(url)) {
  const plugins = []
  const forms = new Map()
  const names = new Set()
  for (const {entry, parent} of configEntries(configPath, observeConfig)) {
    const specifier = typeof entry === "string" ? entry : entry?.package
    if (typeof specifier !== "string" || !specifier) throw new Error(configPath + ": each plugin needs a package name")
    const url = resolveImport(specifier, parent)
    if (!url.startsWith("file:")) throw new Error(configPath + ": language plugins must be installed packages or local files")
    const mod = await importPlugin(url)
    if (!mod || !mod.default) {
      throw new Error(configPath + ": " + specifier + " must export a default language plugin")
    }
    const plugin = definePlugin(mod.default)
    if (names.has(plugin.name)) throw new Error(configPath + ": duplicate plugin " + plugin.name)
    names.add(plugin.name)
    for (const form of plugin.forms) {
      if (forms.has(form)) throw new Error(configPath + ": syntax form " + form + " is claimed by both " + forms.get(form) + " and " + plugin.name)
      forms.set(form, plugin.name)
    }
    plugins.push({ plugin, options: typeof entry === "string" ? undefined : entry.options })
  }
  const prerequisites = new Map(plugins.map(({plugin}) => [plugin.name, new Set()]))
  const syntaxPlugins = plugins.filter(({plugin}) => plugin.phase !== "validation")
  for (const {plugin} of plugins) {
    if (plugin.phase === "validation") {
      for (const syntax of syntaxPlugins) prerequisites.get(plugin.name).add(syntax.plugin.name)
    }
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
// Ends are monotone in both coordinate systems. At equal ends (including
// zero-length edits), a range end takes the first tie and a start skips all.
function spanAt(spans, position, atEnd, key) {
  let low = 0, high = spans.length
  while (low < high) {
    const mid = (low + high) >>> 1
    const end = spans[mid][key]
    if (position < end || (atEnd && position === end)) high = mid
    else low = mid + 1
  }
  return spans[low]
}

function clamp(offset, max) {
  return offset < 0 ? 0 : offset > max ? max : offset
}

function originalPosition(spans, position, atEnd) {
  const span = spanAt(spans, position, atEnd, "end")
  if (!span) return spans.at(-1)?.originalEnd ?? position
  return span.unchanged ? span.original + position - span.start : atEnd ? span.originalEnd : span.original
}

// Find an unchanged span in a single stage covering [start, start + length].
// Every unchanged span has strictly positive length, so binary search finds the
// unique enclosing span for length > 0 and checks at most two boundary spans for length === 0.
function unchangedSpanAt(spans, start, length) {
  if (length > 0) {
    const span = spanAt(spans, start, false, "end")
    return span && span.unchanged && span.start <= start && start + length <= span.end ? span : undefined
  }
  const left = spanAt(spans, start, true, "end")
  if (left && left.unchanged && left.start <= start && start <= left.end) return left
  const right = spanAt(spans, start, false, "end")
  return right && right.unchanged && right.start <= start && start <= right.end ? right : undefined
}

function validateAndOrderEdits(edits, sourceLength, pluginName, fileName) {
  let sorted = true
  let prevStart = -1
  let prevEnd = -1
  for (let i = 0; i < edits.length; i++) {
    const edit = edits[i]
    if (!edit || !Number.isInteger(edit.start) || !Number.isInteger(edit.end) ||
        edit.start < 0 || edit.end < edit.start || edit.end > sourceLength || typeof edit.text !== "string") {
      throw new Error(pluginName + ": invalid or overlapping edit in " + fileName)
    }
    if (edit.start < prevStart || (edit.start === prevStart && edit.end < prevEnd)) sorted = false
    prevStart = edit.start
    prevEnd = edit.end
  }
  return sorted ? edits : [...edits].sort((a, b) => a.start - b.start || a.end - b.end)
}

export function transformSource(fileName, original, plugins, context = {}, onStage) {
  let source = original
  const stages = []
  const diagnostics = []
  const inputs = new Map()
  const mapPosition = (offset, atEnd = false, depth = stages.length) => {
    const stageLimit = depth === 0 ? original.length : stages[depth - 1].at(-1)?.end ?? 0
    offset = clamp(offset, stageLimit)
    for (let i = depth - 1; i >= 0; i--) offset = originalPosition(stages[i], offset, atEnd)
    return clamp(offset, original.length)
  }
  for (const { plugin, options } of plugins) {
    onStage?.(plugin.name)
    if (plugin.checkProject && context.projectCheck) {
      const depth = stages.length
      inputs.set(plugin.name, {source, originalPosition: (offset, atEnd) => mapPosition(offset, atEnd, depth)})
    }
    const result = plugin.transform({ ...context, fileName, source, typescript: ts, options })
    if (!Array.isArray(result?.edits)) throw new Error(plugin.name + ": expected an array of edits")
    if (result.diagnostics !== undefined && !Array.isArray(result.diagnostics)) {
      throw new Error(plugin.name + ": expected an array of diagnostics")
    }
    for (const issue of result.diagnostics ?? []) {
      if (!issue || !Number.isInteger(issue.start) || !Number.isInteger(issue.length) ||
          issue.start < 0 || issue.length < 0 || issue.start + issue.length > source.length || typeof issue.message !== "string") {
        throw new Error(plugin.name + ": invalid diagnostic in " + fileName)
      }
      const start = mapPosition(issue.start)
      const end = mapPosition(issue.start + issue.length, true)
      diagnostics.push({ ...issue, start, length: Math.max(0, end - start), plugin: plugin.name })
    }
    if (!result.edits.length) continue
    const orderedEdits = validateAndOrderEdits(result.edits, source.length, plugin.name, fileName)
    const chunks = []
    const spans = []
    let from = 0, to = 0
    function append(text, start, end, unchanged) {
      chunks.push(text)
      spans.push({ start: to, end: to + text.length, original: start, originalEnd: end, unchanged })
      to += text.length
    }
    for (const { start, end, text } of orderedEdits) {
      if (start < from) {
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
  const hasEdits = stages.length > 0
  const mapFinalPosition = stages.length === 0
    ? (offset) => clamp(offset, original.length)
    : stages.length === 1
      ? (offset, atEnd = false) => clamp(originalPosition(stages[0], clamp(offset, source.length), atEnd), original.length)
      : (offset, atEnd = false) => mapPosition(offset, atEnd, stages.length)
  function generatedPosition(offset, atEnd = false) {
    offset = clamp(offset, original.length)
    for (let i = 0; i < stages.length; i++) {
      const spans = stages[i]
      const span = spanAt(spans, offset, atEnd, "originalEnd")
      if (!span) offset = spans.at(-1)?.end ?? offset
      else if (span.unchanged) offset = span.start + offset - span.original
      else offset = atEnd ? span.end : span.start
    }
    return clamp(offset, source.length)
  }
  // Where the authored range that a plugin replaced or deleted at this offset starts.
  function replacedFrom(offset) {
    for (let i = 0; i < stages.length; i++) {
      const span = spanAt(stages[i], offset, false, "originalEnd")
      if (!span) return undefined
      if (!span.unchanged) return mapPosition(span.original, false, i)
      offset = span.start + offset - span.original
    }
    return undefined
  }
  function isEditableSpan(start, length) {
    if (start < 0 || length < 0 || start + length > source.length) return false
    for (let i = stages.length - 1; i >= 0; i--) {
      const copied = unchangedSpanAt(stages[i], start, length)
      if (!copied) return false
      start = copied.original + start - copied.start
    }
    return true
  }
  return { source, hasEdits, diagnostics, originalPosition: mapFinalPosition, generatedPosition, isEditableSpan, replacedFrom, inputs }
}
