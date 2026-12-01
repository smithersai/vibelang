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
