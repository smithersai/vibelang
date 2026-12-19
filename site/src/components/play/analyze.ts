import ts from 'typescript'
import plugin from './dialect.mjs'
import type { FileSource, Project } from './project.ts'

type Location = { name: string; path: string; line: number }
type Concept = Location & { role: string; relations: string[]; targets: (Location & { reference: string })[] }
type Binding = { specifier: string; name: string }

// Only connect direct, relative imports to declarations actually present in the
// snapshot. Never consult tsconfig, the file system or a module loader.
function resolveImport(path: string, specifier: string, files: Set<string>) {
  const parts = path.split('/').slice(0, -1)
  for (const part of specifier.split('/')) {
    if (part === '..') {
      if (!parts.length) return
      parts.pop()
    } else if (part && part !== '.') parts.push(part)
  }
  const base = parts.join('/').replace(/\.([cm]?)jsx?$/, '.$1ts')
  const matches = [base, base.replace(/\.ts$/, '.tsx'), ...['.ts', '.tsx', '.mts', '.cts'].flatMap(
    ext => [base + ext, base + '/index' + ext])]
  return matches.find(candidate => files.has(candidate))
}
type Edit = { start: number; end: number; text: string }

function apply(source: string, edits: Edit[]) {
  let from = 0
  const chunks: string[] = []
  for (const { start, end, text } of edits) {
    chunks.push(source.slice(from, start), text)
    from = end
  }
  return chunks.join('') + source.slice(from)
}

function declaration(node: ts.Statement) {
  if (ts.isInterfaceDeclaration(node)) return ['interface', 'record', node.name] as const
  if (ts.isTypeAliasDeclaration(node)) return ['type', ts.isUnionTypeNode(node.type) ? 'choice' : 'shape', node.name] as const
  if (ts.isEnumDeclaration(node)) return ['enum', 'variants', node.name] as const
  if (ts.isClassDeclaration(node)) return ['class', 'model', node.name] as const
  if (ts.isFunctionDeclaration(node)) return ['function', 'action', node.name] as const
  if (ts.isVariableStatement(node) && node.declarationList.flags & ts.NodeFlags.Const) {
    const { name, initializer } = node.declarationList.declarations[0]
    if (ts.isIdentifier(name) && node.declarationList.declarations.length === 1) {
      const callable = initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
      return ['const', callable ? 'operation' : 'value', name] as const
    }
  }
}

function inspect({ path, source }: FileSource, dependency: (spec: string, path: string) => void) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true)
  const issue = (file as ts.SourceFile & { parseDiagnostics: ts.Diagnostic[] }).parseDiagnostics[0]
  if (issue) {
    const { line, character } = file.getLineAndCharacterOfPosition(issue.start ?? 0)
    throw Error('Line ' + (line + 1) + ', column ' + (character + 1) + ' · ' + ts.flattenDiagnosticMessageText(issue.messageText, ' '))
  }
  const concepts: Concept[] = []
  const imports = new Map<string, Binding>()
  const exported = new Map<string, Location>()
  const edits: Edit[] = []
  const workflows: string[] = []
  for (const node of file.statements) {
    if (ts.isImportDeclaration(node) && node.importClause && ts.isStringLiteral(node.moduleSpecifier)) {
      const specifier = node.moduleSpecifier.text
      const { name, namedBindings } = node.importClause
      if (specifier.startsWith('./') || specifier.startsWith('../')) {
        if (name) imports.set(name.text, { specifier, name: 'default' })
        if (namedBindings && ts.isNamedImports(namedBindings)) {
          for (const item of namedBindings.elements) {
            imports.set(item.name.text, { specifier, name: (item.propertyName ?? item.name).text })
          }
        } else if (namedBindings) imports.set(namedBindings.name.text, { specifier, name: '*' })
      }
    }
    const refs = new Set<string>()
    let waits = 0
    function visit(child: ts.Node) {
      if (ts.isImportDeclaration(child) || ts.isExportDeclaration(child)) {
        if (child.moduleSpecifier && ts.isStringLiteral(child.moduleSpecifier)) dependency(child.moduleSpecifier.text, path)
      }
      if (ts.isCallExpression(child)) {
        const first = child.arguments[0]
        if (first && ts.isStringLiteral(first) && (child.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(child.expression) && child.expression.text === 'require'))) dependency(first.text, path)
      }
      if (ts.isTypeReferenceNode(child)) refs.add(child.typeName.getText(file))
      if (ts.isExpressionWithTypeArguments(child)) refs.add(child.expression.getText(file))
      if (ts.isAwaitExpression(child) || ts.isYieldExpression(child)) waits++
      ts.forEachChild(child, visit)
    }
    visit(node)
    const info = declaration(node)
    if (!info || !info[2]) continue
    const [keyword, role, identifier] = info
    const name = identifier.text
    const line = file.getLineAndCharacterOfPosition(identifier.getStart()).line + 1
    concepts.push({ name, role, path, line, relations: [...refs], targets: [] })
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined
    if (modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
      const key = modifiers.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'default' : name
      exported.set(key, { name, path, line })
    }
    if (waits) workflows.push(name + ' (' + path + ':' + line + ', ' + waits + ' await/yield)')
    const end = identifier.end
    const start = end - keyword.length - name.length - 1
    if (/^[A-Za-z_$][\w$]*$/.test(name) && source.slice(start, end) === keyword + ' ' + name) {
      edits.push({ start, end, text: role + '::' + name })
    }
  }
  return { concepts, edits, workflows, imports, exported }
}

export function analyze(project: Project) {
  const skipped = [...project.skipped]
  const options: Record<string, string> = {}
  const packages = new Map<string, Set<string>>()
  function dependency(spec: string, origin: string) {
    if (!spec || /^[./#]|^[\w+.-]+:/.test(spec)) return
    const name = spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')
    if (!packages.has(name)) packages.set(name, new Set())
    packages.get(name)!.add(origin)
  }
  for (const { path, source } of project.manifests) {
    try {
      const manifest = JSON.parse(source)
      for (const group of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        for (const [name, version] of Object.entries(manifest[group] ?? {})) {
          if (typeof version === 'string') dependency(name, path + ' · ' + group + ' ' + version)
        }
      }
    } catch {
      skipped.push(path + ' · invalid manifest')
    }
  }
  const concepts: Concept[] = []
  const workflows: string[] = []
  const imports = new Map<string, Map<string, Binding>>()
  const exported = new Map<string, Map<string, Location>>()
  const parsed = project.files.map<FileSource & { edits: Edit[]; error?: string }>(file => {
    try {
      const result = inspect(file, dependency)
      imports.set(file.path, result.imports)
      exported.set(file.path, result.exported)
      concepts.push(...result.concepts)
      workflows.push(...result.workflows)
      for (const edit of result.edits) options[edit.text] = file.source.slice(edit.start, edit.end)
      return { ...file, edits: result.edits }
    } catch (error) {
      return { ...file, error: String(error), edits: [] }
    }
  })
  const paths = new Set(exported.keys())
  for (const concept of concepts) {
    for (const reference of concept.relations) {
      const [local, member, rest] = reference.split('.')
      const binding = imports.get(concept.path)?.get(local)
      if (!binding || rest || Boolean(member) !== (binding.name === '*')) continue
      const path = resolveImport(concept.path, binding.specifier, paths)
      const target = path && exported.get(path)?.get(member ?? binding.name)
      if (target) concept.targets.push({ reference, ...target })
    }
  }
  const files = parsed.map(({ path, source, edits, error }) => {
    if (!error) {
      try {
        const dialect = apply(source, edits)
        const lowered = plugin.transform({ source: dialect, fileName: path, options, typescript: ts })
        const output = apply(dialect, lowered.edits)
        if (source === output) return { path, output, dialect, count: edits.length }
        error = 'Could not reproduce this source exactly.'
      } catch (cause) {
        error = String(cause)
      }
    }
    skipped.push(path + ' · ' + error)
    return { path, error, count: 0 }
  })
  const dependencies = Array.from(packages, ([name, origins]) => ({ name, origins: [...origins] }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const effect = dependencies.some(({ name }) => /^(effect$|@effect\/|vibelang-effect$)/.test(name))
  const installed = dependencies.some(({ name }) => /^(?:@smthrs\/|smithers(?:$|-)|vibelang-smithers$)/.test(name))
  const smithers = (installed ? 'Smithers dependencies detected. Review existing flows first. ' : 'No Smithers package detected. ') +
    (workflows.length
      ? 'Inspect ' + workflows.slice(0, 3).join(', ') + '. If steps must resume after failure, isolate repeatable work as Smithers tasks and give the workflow a stable execution ID. Check side effects for safe retries.'
      : 'No await or yield in named declarations. Keep simple synchronous work in TypeScript unless you need durable steps.')
  const config = { plugins: [{ package: './project.mjs', options }] }
  return { files, concepts, dependencies, effect, smithers, config, skipped }
}

export type Report = ReturnType<typeof analyze>
