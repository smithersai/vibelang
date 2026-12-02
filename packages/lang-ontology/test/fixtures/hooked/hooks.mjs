// The form hook of the `gauge` form: one exported constructor call per declaration, padded to the declaration's lines.
export default {
  forms: {
    gauge({ source, declaration: d, namespace }) {
      const value = (name, fallback) => d.fields[name]?.state === "literal" ? JSON.stringify(d.fields[name].value) : fallback
      const call = `export const ${d.name} = ${namespace}.gauge({ name: ${JSON.stringify(d.name)}, limit: ${value("limit", "0")}, reading: ${value("reading", `${namespace}.BASELINE`)} })`
      return { text: call + "\n".repeat(source.slice(d.start, d.end).split("\n").length - 1), segments: [] }
    },
  },
}
