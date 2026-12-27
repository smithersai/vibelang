import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { ts } from "../history/archive.mjs"

// Immutable tree recorded by go version -m for vibelang 0.0.16.
const revision = "f4bf2ff93ee5fa0592457e5be91696a7b57e5865"
const prefix = "typescript/vibelang/cases/"
function git(args, input) {
  return execFileSync("git", ["--no-replace-objects", ...args], { input, maxBuffer: 16 << 20 })
}

// Read source and configuration blobs from the pinned tree in one batch.
// No checkout, script, generated JavaScript or package hook is run.
function sources() {
  const paths = new Map()
  const excluded = new Set()
  const snapshots = new Map()
  const messages = new Map()
  const index = git(["ls-tree", "-r", revision, "--", prefix]).toString()
  for (const row of index.split("\n")) {
    const match = /^100644 blob ([0-9a-f]{40})\ttypescript\/vibelang\/cases\/([a-zA-Z0-9_.-]+)\/(.+)$/.exec(row)
    if (!match) continue
    const [, id, name, file] = match
    if (file === "expected/diagnostics.txt") snapshots.set(name, id)
    if (file === "expected/messages.txt") messages.set(name, id)
    if (file === "pending" || /^(?:stubs|types-node)\//.test(file)) excluded.add(name)
    if (name.startsWith(".") || !/^(?:package\.json|tsconfig\.json|[^/]+\.(?:vibe|vibex|tsx?))$/.test(file)) continue
    if (!paths.has(name)) paths.set(name, {})
    paths.get(name)[file] = id
  }
  const files = [...paths].filter(([name, entry]) => !excluded.has(name) &&
    entry["main.vibe"] && entry["tsconfig.json"] && Object.keys(entry).every(path => /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(path)))
  const ids = [...new Set(files.flatMap(([name, entry]) => [...Object.values(entry), snapshots.get(name), messages.get(name)].filter(Boolean)))]
  const response = git(["cat-file", "--batch"], ids.join("\n") + "\n")
  let offset = 0
  const blobs = new Map()
  for (const id of ids) {
    const end = response.indexOf(10, offset)
    const [oid, kind, length] = response.toString("utf8", offset, end).split(" ")
    assert.equal(oid, id)
    assert.equal(kind, "blob")
    offset = end + 1 + Number(length)
    assert.equal(response[offset], 10)
    blobs.set(id, response.toString("utf8", end + 1, offset++))
  }
  assert.equal(offset, response.length)
  return files.map(([name, entry]) => ({
    siblings: Object.entries(entry).filter(([file]) => !file.endsWith(".json") && file !== "main.vibe")
      .map(([file, id]) => [file, blobs.get(id)]),
    name, metadata: blobs.get(entry["package.json"]), snapshot: blobs.get(snapshots.get(name)),
    messages: blobs.get(messages.get(name))?.split("\n").map(line => line.trim()).filter(Boolean) ?? [],
    source: blobs.get(entry["main.vibe"]), config: blobs.get(entry["tsconfig.json"])
  }))
}

// Limit references to pinned packages and flat, declared sibling inputs.
// Compiler-generated forms can include imports TypeScript does not recognize.
function references(source) {
  if (source.length > 4096 || /\/\/\/.*reference|declare global|module ['"]/.test(source)) return
  const { importedFiles, referencedFiles, typeReferenceDirectives } = ts.preProcessFile(source, true, true)
  if (referencedFiles.length || typeReferenceDirectives.length) return
  const imports = importedFiles.map(item => item.fileName)
  for (const [, spec] of source.matchAll(/\b(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)) imports.push(spec)
  return imports
}

// The historical harness treats the expected codes as a set, independently
// of any repeated codes in the first line.
export function fixtures() {
  const cases = []
  for (const { name, source, config, metadata, snapshot, messages, siblings } of sources()) {
    const refs = [source, ...siblings.map(([, text]) => text)].map(references)
    if (refs.some(items => !items)) continue
    const imports = refs.flat()
    const local = new Set()
    for (const [file] of siblings) {
      local.add("./" + file)
      const stem = "./" + file.replace(/\.(?:tsx?|vibex?)$/, "")
      local.add(stem)
      local.add(stem + ".js")
      local.add(stem + ".jsx")
    }
    const packages = imports.filter(spec => !local.has(spec))
    if (packages.some(spec => !/^(?:effect|vibelang-runtime)(?:\/[a-zA-Z0-9_-]+)*$/.test(spec))) continue
    const header = source.split("\n", 1)[0].trim()
    const failing = /^\/\/ expect: ([A-Z]+\d+(?: +[A-Z]+\d+)*)$/.exec(header)
    if (!failing && header !== "// expect-clean" && !header.startsWith("// expect-result: ")) continue
    let parsed, pkg
    try {
      parsed = JSON.parse(config)
      pkg = metadata ? JSON.parse(metadata) : { type: "module", name }
    } catch { continue }
    if (Object.keys(parsed).some(key => !["compilerOptions", "include", "files", "vibe"].includes(key))) continue
    if (siblings.length) {
      const expected = ["main.vibe", ...siblings.map(([file]) => file)].sort()
      if (!Array.isArray(parsed.files) || parsed.include || parsed.files.some(file => typeof file !== "string")) continue
      if (parsed.files.map(file => file.replace(/^\.\//, "")).sort().join("\n") !== expected.join("\n")) continue
    }
    const { compilerOptions } = parsed
    if (compilerOptions?.skipLibCheck !== true || (compilerOptions.outDir && !["out", "./out"].includes(compilerOptions.outDir))) continue
    // Keep all line numbers in the archived configuration, including those
    // of diagnostic settings which can themselves produce warnings.
    const options = config.replace(/"compilerOptions"\s*:\s*\{/, '$&"preserveSymlinks":true,')
    assert.deepEqual(JSON.parse(options), {
      ...parsed, compilerOptions: { ...compilerOptions, preserveSymlinks: true }
    })
    const declared = failing ? failing[1].split(/ +/) : []
    cases.push({ name, source, siblings, usesPackage: packages.length > 0, snapshot, messages, options, pkg: { type: pkg.type, name: pkg.name },
      declared, expected: [...new Set(declared)].sort() })
  }
  return cases
}
