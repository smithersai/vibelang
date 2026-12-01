import { expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { defaultCompiler, extract, linkModules } from "./check-snippets"
import { blockDeadline, runTestLimit } from "./run-snippets"

// The home page leads with a durable workflow and says what it prints. The
// page shows no checker markers, so this test supplies the opt-in a reader
// adds to tsconfig.json, joins the declaration to the block that runs it and
// compares the output with the page's own claim.
const repo = join(import.meta.dir, "../..")
const pages = ["site/src/index.mdx", "site/src/pages/index.mdx"]

async function run(source: string) {
  const temp = mkdtempSync(join(tmpdir(), "docs-home-workflow-"))
  try {
    linkModules(temp)
    writeFileSync(join(temp, "package.json"), JSON.stringify({ type: "module", name: "home-workflow" }))
    writeFileSync(join(temp, "main.vibe"), source)
    writeFileSync(join(temp, "tsconfig.json"), JSON.stringify({
      compilerOptions: { target: "ES2022", module: "NodeNext", strict: true, skipLibCheck: true, types: [], outDir: "dist", noEmitOnError: true },
      files: ["main.vibe"],
      vibe: { experimental: ["builtins"] },
    }))
    const compile = Bun.spawn([defaultCompiler(), "-p", "tsconfig.json"], { cwd: temp, stdout: "pipe", stderr: "pipe", timeout: blockDeadline })
    const [stdout, stderr, code] = await Promise.all([new Response(compile.stdout).text(), new Response(compile.stderr).text(), compile.exited])
    expect({ code, stdout, stderr }).toEqual({ code: 0, stdout: "", stderr: "" })
    const node = Bun.spawn(["node", "dist/main.js"], { cwd: temp, stdout: "pipe", stderr: "pipe", timeout: blockDeadline })
    const [output, errors, exitCode] = await Promise.all([new Response(node.stdout).text(), new Response(node.stderr).text(), node.exited])
    expect({ exitCode, errors }).toEqual({ exitCode: 0, errors: "" })
    return output
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}

for (const page of pages) {
  const text = readFileSync(join(repo, page), "utf8")
  const blocks = extract(text).filter(block => block.language === "vibe")
  const declared = blocks.find(block => block.source.includes("export workflow Release"))
  const started = blocks.find(block => block.source.includes("Experimental.Durable.spawn(Release"))
  const claim = /The program prints `([^`]+)`/.exec(text)?.[1]

  test(page + " leads with the durable workflow, before any Effect comparison", () => {
    expect(declared).toBeDefined()
    expect(started).toBeDefined()
    expect(text.indexOf("export workflow Release")).toBeLessThan(text.indexOf("```ts [Effect]"))
    expect(text).not.toMatch(/Effect, as a language/)
  })

  test(page + " shows a workflow that waits for a person and prints what the page says", async () => {
    expect(claim).toBeDefined()
    expect(await run(declared!.source + "\n" + started!.source)).toBe(claim + "\n")
  }, runTestLimit)

  test(page + " shows a workflow that holds the build when the person says no", async () => {
    const source = declared!.source + "\n" + started!.source
    expect(source).toContain('"ship", true)')
    expect(await run(source.replace('"ship", true)', '"ship", false)'))).toBe("build-42: held\n")
  }, runTestLimit)
}
