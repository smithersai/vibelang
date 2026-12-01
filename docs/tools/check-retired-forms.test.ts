import { expect, test } from "bun:test"
import { checkRetiredFormPrograms } from "./check-retired-forms"
import { retiredForms } from "./retired-forms.mjs"

test("each retired form's program reports the entry's retirement diagnostic", async () => {
  expect(retiredForms.length).toBeGreaterThan(5)
  expect(await checkRetiredFormPrograms()).toEqual([])
}, 120_000)

test("an entry whose form the compiler still accepts fails", async () => {
  // A bare fork block still compiles (Appendix B holds EK1707), so the
  // registry cannot claim it as retired.
  const planted = [{ code: "EK1707", form: "fork { … }", spelling: "(?<![\\w.])fork\\s*\\{", program: "export effect function main() {\n  const fiber = fork { return 1 }\n  return [join fiber]\n}\n" }]
  const problems = await checkRetiredFormPrograms(undefined, planted)
  expect(problems.join("\n")).toMatch(/`fork \{ … \}` is listed as retired with EK1707, but its program reports nothing/)
}, 120_000)
