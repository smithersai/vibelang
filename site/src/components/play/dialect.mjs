// Only the generated vocabulary in vibe.config.json varies by project.
// Recover actual declaration positions so examples in strings, templates,
// JSX, comments, etc. never become edits.
export default {
  name: 'project-vocabulary',
  forms: ['project declarations'],
  // The editor completes each word and shows this text on hover.
  keywords: options => Object.fromEntries(Object.entries(options ?? {}).map(([word, text]) => [word, 'Compiles to `' + text + '`.'])),
  transform({ source, fileName, options, typescript: ts }) {
    const candidates = new Map()
    let delta = 0
    const projected = source.replace(/\b[a-z]+::[A-Za-z_$][\w$]*/g, (form, start) => {
      if (!Object.hasOwn(options, form)) return form
      const text = options[form]
      candidates.set(start + delta, { start, end: start + form.length, text })
      delta += text.length - form.length
      return text
    })
    const edits = []
    if (candidates.size) {
      const file = ts.createSourceFile(fileName, projected, ts.ScriptTarget.Latest)
      for (const node of file.statements) {
        const declaration = ts.isVariableStatement(node) ? node.declarationList : node
        const start = declaration.getStart(file)
        const keyword = ts.canHaveModifiers(declaration)
          ? ts.getModifiers(declaration)?.at(-1)?.end
          : undefined
        const position = keyword === undefined ? start : ts.skipTrivia(projected, keyword)
        const edit = candidates.get(position)
        if (edit) edits.push(edit)
      }
    }
    return { edits }
  },
}
