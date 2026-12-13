// Program paths are relative to the same project root. Keep resolution independent of the host filesystem.
function normalize(file) {
  const path = []
  for (const part of file.replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue
    if (part === ".." && path.length && path.at(-1) !== "..") path.pop()
    else path.push(part)
  }
  return (file.startsWith("/") ? "/" : "") + path.join("/")
}

/** Index local declarations before linking imports. A named import cannot re-export another import. */
export function declarationScopes(language, programs) {
  const files = new Map(), scopes = new Map()
  for (const program of programs) {
    const scope = new Map()
    for (const d of program.declarations) if (!scope.has(d.name)) scope.set(d.name, { program, d })
    scopes.set(program, scope)
    if (program.file !== undefined) files.set(normalize(program.file), program)
  }
  for (const program of programs) {
    const scope = scopes.get(program), file = normalize(program.file ?? "")
    const dir = file.slice(0, file.lastIndexOf("/") + 1)
    for (const imp of program.imports) {
      const target = files.get(normalize(dir + imp.specifier.replace(/\.vibe$/, "")))
      if (!target) continue
      for (const { imported, local } of imp.bindings ?? imp.names.map((name) => ({ imported: name, local: name }))) {
        const hit = scopes.get(target).get(imported)
        if (hit?.program === target && (hit.d.exported || language.definition.exportAll !== false) && !scope.has(local)) scope.set(local, hit)
      }
    }
  }
  return scopes
}
