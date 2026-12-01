// Compiles each program of docs/tools/retired-forms.mjs and fails unless the
// compiler reports the entry's retirement diagnostic for it, so the spellings
// the `retired-forms` docs check rejects are forms the compiler retires.
//
//   bun docs/tools/check-retired-forms.ts [--compiler path]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { defaultCompiler, linkModules, parseDiagnostics } from "./check-snippets"
import { type RetiredForm, retiredForms } from "./retired-forms.mjs"

/** Compiles each entry's program in its own project and returns every problem. */
export async function checkRetiredFormPrograms(compiler = defaultCompiler(), forms: RetiredForm[] = retiredForms): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "retired-forms-"))
  try {
    linkModules(root)
    const runs = forms.map(async (form, index) => {
      const dir = join(root, `form-${index + 1}`)
      mkdirSync(dir)
      writeFileSync(join(dir, "package.json"), '{"type":"module"}')
      writeFileSync(join(dir, "main.vibe"), form.program)
      writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ compilerOptions: {
        strict: true, target: "ESNext", module: "NodeNext", moduleResolution: "NodeNext", skipLibCheck: true, noEmit: true, types: []
      }, files: ["main.vibe"] }))
      const child = Bun.spawn([compiler, "--noEmit", "--pretty", "false", "-p", "tsconfig.json"], { cwd: dir, stdout: "pipe", stderr: "pipe" })
      const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
      const codes = parseDiagnostics(stdout + "\n" + stderr).map(({ diagnostic }) => diagnostic.code)
      return codes.includes(form.code) ? [] : [`docs/tools/retired-forms.mjs: \`${form.form}\` is listed as retired with ${form.code}, but its program reports ${codes.join(", ") || "nothing"}`]
    })
    return (await Promise.all(runs)).flat()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const compiler = args.includes("--compiler") ? args[args.indexOf("--compiler") + 1] : defaultCompiler()
  const problems = await checkRetiredFormPrograms(compiler)
  for (const problem of problems) console.error(problem)
  console.log(`retired forms: ${retiredForms.length} forms, ${problems.length} problem(s)`)
  process.exitCode = problems.length ? 1 : 0
}
