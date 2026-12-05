import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { checkSkillForms, inlineForms, skillPath } from "./check-skill-forms"
import { formContexts } from "./skill-forms"

const skill = readFileSync(skillPath, "utf8")

test("every inline form in SKILL.md's Forms table compiles in its context", async () => {
  expect(inlineForms(skill).length).toBeGreaterThan(40)
  expect(inlineForms(skill)).toContain('schema User { id: string; nick?: string; role: "admin" | "member"; home: Address }')
  expect(await checkSkillForms(skill)).toEqual([])
}, 120_000)

test("a code span opened by two backticks is one form, with its padding spaces stripped", () => {
  const table = "\n## Forms\n\n| Effect | Vibe |\n| --- | --- |\n| `sql` | `schema Db`, then `` try Db.sql`SELECT 1` `` infers rows (`.one`) |\n"
  expect(inlineForms(table)).toEqual(["schema Db", "try Db.sql`SELECT 1`", ".one"])
})

test("an inline form the compiler rejects fails, even when its paths and fenced blocks are intact", async () => {
  // The cell now teaches `await` in effect code, which the compiler rejects.
  const planted = skill.replace("| `try.all [a(), b()]` (", "| `await a()` (")
  expect(planted).not.toBe(skill)
  const contexts = [...formContexts, { form: "await a()", program: "declare function a(): number!!\nexport effect function example() { return %FORM% }\n" }]
  const problems = await checkSkillForms(planted, undefined, contexts)
  expect(problems.join("\n")).toMatch(/the form `await a\(\)` does not compile: EK\d+/)
  // A form that names nothing its context declares is not passed off as a fragment.
  const missing = skill.replace("| `try.all [a(), b()]` (", "| `try.all [a(), c()]` (")
  const missingContexts = [...formContexts, { form: "try.all [a(), c()]", program: "declare function a(): number!!\nexport effect function example() { return %FORM% }\n" }]
  expect((await checkSkillForms(missing, undefined, missingContexts)).join("\n")).toMatch(/`try\.all \[a\(\), c\(\)\]` does not compile: TS2304/)
}, 120_000)

test("a new form with no context, or a context for a form the table dropped, fails", async () => {
  const planted = skill.replace("| `try.all [a(), b()]` (", "| `try.all a(), b()` (")
  const problems = (await checkSkillForms(planted)).join("\n")
  expect(problems).toMatch(/shows `try\.all a\(\), b\(\)`, which docs\/tools\/skill-forms\.ts gives no context/)
  expect(problems).toMatch(/`try\.all \[a\(\), b\(\)\]` is no longer in SKILL\.md's Forms table/)
}, 120_000)

test("a diagnostic code in the table is checked against the compiler's declared codes, not compiled", async () => {
  // EK7601 is a code the parser reports without declaring it in the registry.
  const planted = skill.replace("| `try.all [a(), b()]` (", "| `try.all [a(), b()]` (`EK7601`, `EK8001`) (")
  expect(planted).not.toBe(skill)
  const problems = (await checkSkillForms(planted)).join("\n")
  expect(problems).toMatch(/cites `EK7601`, which the compiler's code registry does not declare/)
  expect(problems).not.toMatch(/EK8001/)
}, 120_000)

test("a form the table shows as an error must fail with its code, and a context's files sit beside it", async () => {
  const planted = skill.replace("| `try.all [a(), b()]` (", "| `try.all [a(), b()]` (`await a()`, `add(1, 2)`) (")
  expect(planted).not.toBe(skill)
  const awaitContext = { form: "await a()", program: "declare function a(): number!!\nexport effect function example() { return %FORM% }\n" }
  const add = { form: "add(1, 2)", program: "import { add } from \"./math.c\" with { type: \"ffi\" }\nexport const example: number = %FORM%\n", files: { "math.c": "int add(int a, int b) { return a + b; }\n" } }
  const expected = await checkSkillForms(planted, undefined, [...formContexts, { ...awaitContext, expect: "EK0102" }, add])
  expect(expected.join("\n")).not.toMatch(/await a\(\)|add\(1, 2\)/)
  const compiles = await checkSkillForms(planted, undefined, [...formContexts, { form: "await a()", program: "export const example = 1 // %FORM%\n", expect: "EK0102" }, add])
  expect(compiles.join("\n")).toMatch(/the form `await a\(\)` should fail with EK0102, but it compiles/)
}, 120_000)
