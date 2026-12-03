// File routing: which `file` binding of the composition owns a file (glob + optional directive), and the
// file facts a lowering sees (module key from the nearest package.json).
import { readFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import type { Composition, FileBinding } from "./composition.ts"

const globCache = new Map<string, RegExp>()

/** `*` matches within a path segment, `**` across segments; a pattern without `/` matches the base name. */
export function globMatches(pattern: string, fileName: string): boolean {
  let re = globCache.get(pattern)
  if (!re) {
    const body = pattern.split(/(\*\*\/?|\*|\?)/).map(part => part === "**" || part === "**/" ? ".*" : part === "*"
      ? "[^/]*" : part === "?" ? "[^/]" : part.replace(/[.+^${}()|[\]\\]/g, "\\$&")).join("")
    re = new RegExp(`^${body}$`)
    globCache.set(pattern, re)
  }
  return re.test(pattern.includes("/") ? fileName : basename(fileName))
}

const lineBreak = (c: string | undefined): boolean => c === "\n" || c === "\r" || c === " " || c === " "

/** Port of contentmapper.HasDirective: a leading comment or prologue string that names directive. */
export function hasDirective(content: string, directive: string): boolean {
  if (!directive.trim()) return false
  let i = content.startsWith("﻿") ? 1 : 0
  if (content.startsWith("#!", i)) while (i < content.length && !lineBreak(content[i])) i++
  const names = (text: string): boolean => {
    const trimmed = text.trim()
    return trimmed === directive || trimmed.startsWith(directive) && /\s/.test(trimmed[directive.length] ?? "")
  }
  while (i < content.length) {
    while (i < content.length && /\s/.test(content[i])) i++
    if (content.startsWith("//", i)) {
      let end = i + 2
      while (end < content.length && !lineBreak(content[end])) end++
      if (names(content.slice(i + 2, end))) return true
      i = end
    } else if (content.startsWith("/*", i)) {
      const end = content.indexOf("*/", i + 2)
      if (end < 0) return false
      if (names(content.slice(i + 2, end).replace(/^\s*\*+/gm, ""))) return true
      i = end + 2
    } else if (content[i] === "\"" || content[i] === "'") {
      const quote = content[i], end = content.indexOf(quote, i + 1)
      if (end < 0) return false
      if (content.slice(i + 1, end) === directive) return true
      i = end + 1
      while (content[i] === ";" || content[i] === " " || content[i] === "\t") i++
    } else return false
  }
  return false
}

export function route(composition: Composition, fileName: string, content: string): FileBinding | undefined {
  return composition.files.find(binding => globMatches(binding.pattern, fileName) &&
    (!binding.directive || hasDirective(content, binding.directive)))
}

const STOCK = /\.(?:[cm]?[jt]sx?|json)$/

/** Package-qualified module key, as vibelangmapper.moduleKey computes it. `names` caches package names. */
export function moduleKey(fileName: string, names: Map<string, string | null>): string {
  const extension = STOCK.test(fileName) ? "" : /\.[^./]+$/.exec(fileName)?.[0] ?? ""
  const module = fileName.slice(0, fileName.length - extension.length)
  for (let dir = dirname(fileName); ; dir = dirname(dir)) {
    let name = names.get(dir)
    if (name === undefined) {
      let data: string | undefined
      try { data = readFileSync(join(dir, "package.json"), "utf8") } catch { data = undefined }
      name = data === undefined ? null : basename(dir)
      if (data !== undefined) {
        try {
          const manifest: unknown = JSON.parse(data)
          const field = manifest && typeof manifest === "object" ? (manifest as Record<string, unknown>).name : undefined
          if (typeof field === "string") name = field
        } catch { /* an unparsable manifest names its directory */ }
      }
      names.set(dir, name)
    }
    if (name !== null) return `${name}/${module.slice(dir.replace(/\/$/, "").length + 1)}`
    if (dirname(dir) === dir) return basename(module)
  }
}
