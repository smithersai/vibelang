// Lazy ontology emission (design 5.6, 9.7): an `object` declaration becomes an ObjectRef interface plus an
// objectType of prop and link thunks, one per source line; an `action` becomes an actionType whose body runs
// its `require` rules when it is called.
import { countNewlines, quote, splitTrailingComment } from "vibelang-lang/scan"
import { builder } from "./rewrite.mjs"
import { block, pad, parameters, render } from "./emit.mjs"

const names = (c) => (n) => c.L.definition.ontology?.constructors?.[n] ?? n
const role = (c, r) => c.form.fields.find((f) => f.definition.role === r)
const state = (c, r) => c.d.fields[role(c, r)?.name]

export function emitObject(c) {
  const { d, ns, source: src } = c, K = names(c), ref = `${d.name}$Ref`, reserved = c.L.definition.ontology?.reserved ?? []
  const key = state(c, "key")?.value ?? "string", title = state(c, "title")?.value, backing = state(c, "backing")?.names?.[0]
  // The backing reference is emitted twice (the ABI type and the `backing` value). A name this file does not declare
  // is the compiler's to report, so both copies map to its token (check keeps one report); a name it declares keeps
  // no segment, so an echo of that declaration's own failure (a contract whose loader failed) stays suppressed.
  const bs = backing && !c.program.hostNames.includes(backing) && !c.program.declarations.some((x) => x.name === backing) && state(c, "backing").spans[0]
  const back = () => builder().add(backing, bs?.start, bs?.end)
  const inner = d.body.start + 1, lines = src.slice(inner, d.body.end - 1).split("\n"), out = lines.map(() => "")
  const props = [], links = [], seen = new Set(), diagnostics = []
  const members = new Set([role(c, "prop")?.name, role(c, "link")?.name])
  for (const st of d.statements.filter((s) => s.ok && members.has(s.field))) {
    const { name, type, to, body } = st.parts, link = st.field === role(c, "link")?.name, a = countNewlines(src.slice(inner, st.start))
    if (seen.has(name.text)) diagnostics.push(c.report("LK0104", name.start, name.end, `\`${d.name}\` already has a member named \`${name.text}\`.`))
    if (reserved.includes(name.text)) diagnostics.push(c.report("LK0102", name.start, name.end, `\`${name.text}\` is a built-in member of every object; pick another name.`))
    seen.add(name.text)
    const comment = splitTrailingComment(src.slice(st.end, Math.min((src.indexOf("\n", st.end) + 1 || src.length + 1) - 1, d.body.end - 1)))[1]
    const x = builder()
    x.text = `${/^[ \t]*/.exec(lines[a])[0]}${ns}.${K(link ? "link" : "prop")}(`
    x.add(quote(name.text), name.start, name.end)
    if (link) {
      const many = /^\s*\[\]/.test(src.slice(to.end, body.start)), target = `ReturnType<typeof ${to.text}>`
      links.push(`readonly ${name.text}: ${ns}.${K("Fx")}<${many ? `ReadonlyArray<${target}>` : target}>`)
      x.text += ", () => "
      x.add(to.text, to.start, to.end).text += `, ${many}, (self: ${ref}): ${ns}.${K("LinkBody")} => (`
    } else {
      props.push(`${name.text}: ${type.text}`)
      x.text += `, (self: ${ref}): ${ns}.${K("PropBody")}<`
      x.add(type.text, type.start, type.end, 0).text += "> => ("
    }
    x.take(c.code(body)).text += `)),${comment ? ` ${comment}` : ""}`
    out[a] = x
    for (let i = a + 1; i <= a + countNewlines(src.slice(st.start, st.end)); i++) out[i] = undefined
  }
  const k = quote(key), abi = backing ? render(c.form.definition.emit.backing ?? "typeof $value", (n, s) => (n === "value" ? back() : c.value(n, s))) : builder().add("undefined")
  const o = builder()
  o.text = `${d.indent}${c.exp}interface ${ref} extends ${ns}.${K("ObjectRef")}<${quote(d.name)}, ${k}, { ${props.join("; ")} }, `
  o.take(abi).text += `> { ${links.join("; ")} } ${c.exp}const `
  o.add(d.name, d.nameSpan.start, d.nameSpan.end)
  o.text += `: ${ns}.${K("ObjectType")}<${ref}, ${k}> = ${ns}.${K("objectType")}<${ref}, ${k}>({ name: ${quote(d.name)}, key: ${k}`
  if (backing) o.add(", backing: ").take(back())
  o.text += `${title ? `, title: ${quote(title)}` : ""} }, [`
  pad(c, o, d.body.start)
  out.filter((x) => x !== undefined).forEach((x, i) => (i && (o.text += "\n"), typeof x === "string" ? (o.text += x) : o.take(x)))
  o.text += "])"
  o.diagnostics.push(...diagnostics)
  return pad(c, o)
}

export function emitAction(c) {
  const { d, ns } = c, target = state(c, "on")?.spans?.[0], params = state(c, "params")?.island, body = state(c, "body")?.island
  const list = [...(target ? ["\"self\""] : []), ...(params ? parameters(params.text).map((p) => quote(p.name)) : [])]
  const o = builder(), all = [render(c.form.definition.emit.lead ?? "", c.value)]
  o.text = `${d.indent}${c.exp}const `
  o.add(d.name, d.nameSpan.start, d.nameSpan.end).text += ` = ${ns}.${names(c)("actionType")}({ name: ${quote(d.name)}, params: [${list.join(", ")}] }, effect (`
  if (target) all.push(builder().add("self: ReturnType<typeof ", undefined).add(target.text, target.start, target.end).add(">"))
  if (params?.text.trim()) all.push(c.code({ start: params.start + params.text.length - params.text.trimStart().length, end: params.end - params.text.length + params.text.trimEnd().length }))
  all.filter((x) => x.text).forEach((x, i) => (i && (o.text += ", "), o.take(x)))
  o.text += ") => {"
  pad(c, o, d.body.start).take(block(c, body)).text += "})"
  return pad(c, o)
}
