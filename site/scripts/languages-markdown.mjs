// The Markdown copy of the languages page and its llms.txt section, written after the site build beside the other
// Markdown copies (build-docs.ts --markdown). The copy is rendered from site/languages.json by the same function as
// the page, so the two cannot drift. llms.txt links only the copy on vibelang.sh: a language's playground and MCP
// URLs are external and stay on the page.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { REGISTRY_FILE, readRegistry, renderLanguagesMarkdown, TITLE } from './languages-docs.mjs'

export const LANGUAGES_MARKDOWN = 'languages.md'

export function addLanguagesMarkdown(output, registryFile = REGISTRY_FILE) {
  const body = renderLanguagesMarkdown(readRegistry(registryFile))
  writeFileSync(join(output, LANGUAGES_MARKDOWN), body)
  const index = join(output, 'llms.txt')
  const link = `- [${TITLE}](https://vibelang.sh/${LANGUAGES_MARKDOWN}): languages built with the VibeLang language kit`
  writeFileSync(index, readFileSync(index, 'utf8').trimEnd() + '\n\n## Languages\n\n' + link + '\n')
}
