# VibeLang project export

Extract this ZIP into a fresh folder outside the repository. From that folder,
run one of these commands with Node.js 22.24+, 24.24+ or 26.15+. No package
installation is required. Use a new output filename outside the source folder.

```sh
node scripts/vibe-project.mjs https://github.com/owner/repo result.zip
node scripts/vibe-project.mjs "/path/to/private checkout" local.zip
```

For private repositories, use an existing local checkout. Local mode works
offline. It reads the working files, including uncommitted and untracked
files, without consulting Git, following links, running code or loading
project plugins. It does not use .gitignore. Choose the folder carefully.
The output contains source, file names and dependency metadata. Keep it private.

URL mode reads the public default branch at one commit using anonymous GitHub
requests. No tokens are accepted. For rate limits, large or truncated GitHub
trees, or the 15-minute timeout, use a local folder.

## Inspect the result

- Compare files in dialect/ and typescript/. Every included file lowered
  back to the exact original text. Unsupported declarations stay as written.
- Inspect dialect/vibe.config.json and dialect/project.mjs for the vocabulary
  and plugin. See https://vibelang.sh/setup for the modular compiler.
- Open analysis.json for the file inventory, omitted paths and reasons,
  ontology, dependencies, Effect detection and Smithers assessment. Each
  concept's relations list contains syntactic names. Its targets link direct
  relative imports to named declarations by file and line. Re-exports, path
  aliases, inferred types and external modules may remain unresolved.

The scan accepts .ts, .tsx, .mts and .cts plus package.json. It reads up to
5,000 sources and 500 manifests, 1 MB each and 32 MB combined. The local
walker stops above 100,000 directory entries. Declaration files, hidden
directories, build outputs, vendor directories, links, unsafe or long paths,
binary files and malformed TypeScript are excluded. Select smaller folders
if the limits are reached. The ZIP is a source preview with no build
environment, type checking or runtime verification. Never run unreviewed code.
