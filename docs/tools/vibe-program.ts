import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { defaultCompiler, linkModules } from "./check-snippets"
import { blockDeadline } from "./run-snippets"

export type ProgramRun = { stdout: string; stderr: string; exitCode: number }

// Compiles `files` as one project with the experimental builtins a reader
// turns on in tsconfig.json, then runs dist/main.js once for each argument
// list in `runs`, one process after another. A failed compile throws with the
// compiler's output; a run reports its own output and exit code.
export async function runProgram(files: Record<string, string>, runs: string[][] = [[]]): Promise<ProgramRun[]> {
  const temp = mkdtempSync(join(tmpdir(), "docs-vibe-program-"))
  try {
    linkModules(temp)
    writeFileSync(join(temp, "package.json"), JSON.stringify({ type: "module", name: "docs-vibe-program" }))
    for (const [name, source] of Object.entries(files)) {
      mkdirSync(dirname(join(temp, name)), { recursive: true })
      writeFileSync(join(temp, name), source)
    }
    writeFileSync(join(temp, "tsconfig.json"), JSON.stringify({
      compilerOptions: { target: "ES2022", module: "NodeNext", strict: true, skipLibCheck: true, types: [], outDir: "dist", declaration: true, noEmitOnError: true },
      files: ["main.vibe"],
      vibe: { experimental: ["builtins"] },
    }))
    const compile = Bun.spawn([defaultCompiler(), "-p", "tsconfig.json"], { cwd: temp, stdout: "pipe", stderr: "pipe", timeout: blockDeadline })
    const [out, err, code] = await Promise.all([new Response(compile.stdout).text(), new Response(compile.stderr).text(), compile.exited])
    if (code !== 0 || out !== "" || err !== "") throw new Error(`compile failed (${code}):\n${out}${err}`)
    const results: ProgramRun[] = []
    for (const args of runs) {
      const node = Bun.spawn(["node", "dist/main.js", ...args], { cwd: temp, stdout: "pipe", stderr: "pipe", timeout: blockDeadline })
      const [stdout, stderr, exitCode] = await Promise.all([new Response(node.stdout).text(), new Response(node.stderr).text(), node.exited])
      results.push({ stdout, stderr, exitCode })
    }
    return results
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
