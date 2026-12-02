// vibelang-lang-editor's editor clients: the files of the `editors` generator (design 12).
import type { GeneratedFile, LoadedLanguage } from "vibelang-lang-cli"
/**
 * generated/editors/vscode/{package.json,extension.js,language-configuration.json}, generated/editors/nvim/<name>.lua
 * and generated/editors/zed/{extension.toml,languages/<name>/config.toml}. `bin` is the server command tried first
 * (then vibe-lang); `files` are the files produced earlier in the same build (the VS Code manifest names the TextMate
 * grammar only when it is among them). Pure and deterministic.
 */
export function editorFiles(loaded: LoadedLanguage, options: { readonly bin: string; readonly notice: string; readonly files?: readonly GeneratedFile[] }): GeneratedFile[]
