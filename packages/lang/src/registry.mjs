// The `vibelang` field of a language package's package.json (feature 13): its shape is `registry` in shape.json.
import SHAPE from "./shape.json" with { type: "json" }
import { check } from "./definition.mjs"

export function validateRegistryField(value) {
  const out = []
  check(value, SHAPE.registry, "vibelang", out)
  if (typeof value?.name === "string" && !/^[a-z][a-z0-9-]*$/.test(value.name)) out.push({ path: "vibelang.name", text: "expected a package-style name." })
  if (typeof value?.hash === "string" && !/^[0-9a-f]{64}$/.test(value.hash)) out.push({ path: "vibelang.hash", text: "expected a sha256 hex digest." })
  const errors = out.map((e) => `\`${e.path}\`: ${e.text}`)
  return errors.length ? { errors } : { field: value, errors }
}

// The `compiler` range of the field (feature 6: `skills get` checks the installed vibelang against it).
const parse = (v) => /^v?(\d+)\.(\d+)\.(\d+)(?:-([\w.-]+))?$/.exec(v.trim())?.slice(1).map((x, i) => (i < 3 ? Number(x) : x))
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (a[3] === b[3] ? 0 : a[3] === undefined ? 1 : b[3] === undefined || a[3] < b[3] ? -1 : 1)

/** npm-style ranges: exact, =, ^, ~, comparisons, x wildcards, `*`, spaces (and) and `||` (or). */
export function satisfies(version, range) {
  const v = parse(version)
  return !!v && range.split("||").some((alt) => alt.trim().split(/\s+/).every((c) => {
    const m = /^(\^|~|>=|<=|>|<|=)?v?(\d+|x|\*)?(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?(?:-([\w.-]+))?$/.exec(c)
    if (!m) return false
    const op = m[1] ?? "", nums = m.slice(2, 5), w = nums.findIndex((n) => n === undefined || n === "x" || n === "*"), b = [...nums.map((n) => +n || 0), m[5]]
    if (w >= 0 && !op) return v.slice(0, w).every((n, i) => n === b[i])
    if (op === "^" || op === "~") {
      let i = op === "~" ? (w === 1 ? 0 : 1) : b[0] ? 0 : b[1] ? 1 : 2
      if (op === "^" && w >= 0) i = Math.max(0, Math.min(i, w - 1))
      return cmp(v, b) >= 0 && v.slice(0, i + 1).every((n, k) => n === b[k])
    }
    const d = cmp(v, b)
    return { "": !d, "=": !d, ">": d > 0, ">=": d >= 0, "<": d < 0, "<=": d <= 0 }[op]
  }))
}
