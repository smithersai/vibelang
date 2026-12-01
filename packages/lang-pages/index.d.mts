// Types of vibelang-lang-pages (design 10.9), implemented by package pages.
import type { LoadedLanguage } from "vibelang-lang-cli"
export function explainerHtml(loaded: LoadedLanguage): Promise<string>
/** The page bundles vibelang-lang, vibelang-lang-ontology and, for a code-bearing language, vibelang-lang-code's browser-safe entry; lowering in the page uses `noFiles: true` and the definition's literal hooks only when the hooks module is browser-safe (else the page says which rewrites it cannot run). */
export function playgroundHtml(loaded: LoadedLanguage): Promise<string>
