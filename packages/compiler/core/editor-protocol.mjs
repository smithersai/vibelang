// Pure LSP protocol formatting and coordinate helpers shared by editor.mjs.
import { realpathSync } from "node:fs"
import { resolve } from "node:path"
import ts from "typescript"
import {
  CompletionItemKind,
  DiagnosticSeverity,
  DocumentHighlightKind,
  SymbolKind
} from "vscode-languageserver/node"

export function canonicalPath(filePath) {
  try {
    return realpathSync(filePath)
  } catch {
    return resolve(filePath)
  }
}

export const severity = [
  DiagnosticSeverity.Warning,
  DiagnosticSeverity.Error,
  DiagnosticSeverity.Hint,
  DiagnosticSeverity.Information
]

export const completionKinds = new Map([
  ["method", CompletionItemKind.Method],
  ["function", CompletionItemKind.Function],
  ["constructor", CompletionItemKind.Constructor],
  ["property", CompletionItemKind.Property],
  ["getter", CompletionItemKind.Property],
  ["setter", CompletionItemKind.Property],
  ["class", CompletionItemKind.Class],
  ["interface", CompletionItemKind.Interface],
  ["type", CompletionItemKind.Interface],
  ["primitive type", CompletionItemKind.Keyword],
  ["type parameter", CompletionItemKind.TypeParameter],
  ["module", CompletionItemKind.Module],
  ["enum", CompletionItemKind.Enum],
  ["enum member", CompletionItemKind.EnumMember],
  ["keyword", CompletionItemKind.Keyword],
  ["const", CompletionItemKind.Constant],
  ["let", CompletionItemKind.Variable],
  ["var", CompletionItemKind.Variable],
  ["parameter", CompletionItemKind.Variable],
  ["alias", CompletionItemKind.Reference],
  ["directory", CompletionItemKind.Folder],
  ["script", CompletionItemKind.File],
  ["JSX attribute", CompletionItemKind.Property]
])

export const symbolKinds = new Map([
  ["module", SymbolKind.Module],
  ["class", SymbolKind.Class],
  ["local class", SymbolKind.Class],
  ["interface", SymbolKind.Interface],
  ["enum", SymbolKind.Enum],
  ["enum member", SymbolKind.EnumMember],
  ["function", SymbolKind.Function],
  ["local function", SymbolKind.Function],
  ["method", SymbolKind.Method],
  ["constructor", SymbolKind.Constructor],
  ["property", SymbolKind.Property],
  ["getter", SymbolKind.Property],
  ["setter", SymbolKind.Property],
  ["const", SymbolKind.Constant],
  ["let", SymbolKind.Variable],
  ["var", SymbolKind.Variable],
  ["type", SymbolKind.Interface],
  ["alias", SymbolKind.Variable]
])

export function highlightKind(kind) {
  if (kind === ts.HighlightSpanKind.writtenReference || kind === ts.HighlightSpanKind.definition) {
    return DocumentHighlightKind.Write
  }
  if (kind === ts.HighlightSpanKind.reference) return DocumentHighlightKind.Read
  return DocumentHighlightKind.Text
}

export function range(document, start, length) {
  return { start: document.positionAt(start), end: document.positionAt(start + length) }
}

export const samePosition = (a, b) => comparePositions(a, b) === 0

// The protocol sends no formatting options with a code action, so follow the document.
export function formatSettings(text) {
  const settings = ts.getDefaultFormatCodeSettings(text.includes("\r\n") ? "\r\n" : "\n")
  // The smallest indent is the unit. A longer first one can be a wrapped line.
  const indents = [...text.matchAll(/^(\t| {2,})[^\s*]/gm)].map(([, indent]) => indent)
  if (indents[0] === "\t") settings.convertTabsToSpaces = false
  else if (indents.length) settings.indentSize = settings.tabSize = indents.reduce((unit, indent) => indent === "\t" ? unit : Math.min(unit, indent.length), Infinity)
  return settings
}

function comparePositions(a, b) {
  return a.line - b.line || a.character - b.character
}

function rangeContains(outer, inner) {
  return comparePositions(outer.start, inner.start) <= 0 && comparePositions(inner.end, outer.end) <= 0
}

export function formatJsDocTags(tags) {
  if (!tags?.length) return ""
  return tags
    .map((tag) => {
      const text = tag.text ? ts.displayPartsToString(tag.text).trim() : ""
      return text ? `@${tag.name} ${text}` : `@${tag.name}`
    })
    .join("\n")
}

export function combineDocumentation(documentation, tags) {
  const docs = ts.displayPartsToString(documentation).trim()
  const formattedTags = formatJsDocTags(tags)
  if (docs && formattedTags) return docs + "\n\n" + formattedTags
  return docs || formattedTags
}

export function formatHover(info, targetRange) {
  const value = ts.displayPartsToString(info.displayParts)
  const docs = combineDocumentation(info.documentation, info.tags)
  return { contents: [{ language: "typescript", value }, ...(docs ? [docs] : [])], range: targetRange }
}

export function formatCompletionDetails(details) {
  const detail = ts.displayPartsToString(details.displayParts).trim() || undefined
  const documentation = combineDocumentation(details.documentation, details.tags) || undefined
  return { detail, documentation }
}

export function formatSignatureHelp(help) {
  return {
    activeSignature: help.selectedItemIndex,
    activeParameter: help.argumentIndex,
    signatures: help.items.map((item) => {
      const prefix = ts.displayPartsToString(item.prefixDisplayParts)
      const separator = ts.displayPartsToString(item.separatorDisplayParts)
      const suffix = ts.displayPartsToString(item.suffixDisplayParts)
      const parameters = item.parameters.map((param) => ({
        label: ts.displayPartsToString(param.displayParts),
        documentation: ts.displayPartsToString(param.documentation) || undefined
      }))
      return {
        label: prefix + parameters.map((p) => p.label).join(separator) + suffix,
        documentation: combineDocumentation(item.documentation, item.tags) || undefined,
        parameters
      }
    })
  }
}

export function mapNavigationTree(tree, mapLocation) {
  if (!tree) return []
  function convert(node) {
    if (!node.text || node.text === "<global>") {
      return (node.childItems ?? []).flatMap(convert)
    }
    const primarySpan = node.spans?.[0]
    if (!primarySpan) return []
    const full = mapLocation(primarySpan)
    if (!full) return []
    const nameTarget = node.nameSpan ? mapLocation(node.nameSpan) : undefined
    const selectionRange = nameTarget && rangeContains(full.range, nameTarget.range) ? nameTarget.range : full.range
    const children = (node.childItems ?? []).flatMap(convert)
    const symbol = {
      name: node.text,
      kind: symbolKinds.get(node.kind) ?? SymbolKind.Variable,
      range: full.range,
      selectionRange
    }
    if (node.kindModifiers && node.kindModifiers !== "none") symbol.detail = node.kindModifiers
    if (children.length) symbol.children = children
    return [symbol]
  }
  // TypeScript's NavigationTree always wraps a file in a synthetic root node
  // ("<global>" for scripts or the quoted module name for modules).
  return (tree.childItems ?? []).flatMap(convert)
}
