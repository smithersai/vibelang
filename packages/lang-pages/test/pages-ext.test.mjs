// vibelang-lang-pages/ext: the `explainer` and `playground` commands (equal to their COMMAND_TABLE rows, design 11.2)
// and the two generators of `build` (design 12), on both fixture languages, in scratch copies.
import assert from "node:assert/strict"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, test } from "node:test"
import { COMMAND_TABLE, EXTENSION_MODULES, loadLanguage, main } from "vibelang-lang-cli"
import { captureIo, fixtures, scratchProject } from "vibelang-lang-cli/testing"
import { explainerHtml, playgroundHtml } from "vibelang-lang-pages"
import { extension } from "vibelang-lang-pages/ext"
import { absolutePaths, externalReferences } from "./fixtures/pages/support.mjs"

const run = async (cwd, ...argv) => {
  const io = captureIo(cwd)
  const code = await main(argv, io, { extensions: [extension] })
  return { code, out: io.out.join(""), err: io.err.join("") }
}

test("the extension's commands equal their COMMAND_TABLE rows and it is a known extension module", () => {
  assert.deepEqual(extension.commands.map((c) => c.name), ["explainer", "playground"])
  for (const command of extension.commands) {
    const { run: _run, ...spec } = command
    assert.deepEqual(spec, COMMAND_TABLE.find((c) => c.name === command.name))
    assert.equal(spec.home, "vibelang-lang-pages")
    assert.equal(spec.usage, `${command.name} [--write]`)
  }
  assert.deepEqual(extension.generators.map((g) => g.id), ["explainer", "playground"])
  assert.ok(EXTENSION_MODULES.includes("vibelang-lang-pages/ext"))
})

test("without the extension the commands name their home package", async () => {
  for (const name of ["explainer", "playground"]) {
    const io = captureIo(fixtures().tweet)
    assert.equal(await main([name], io, { extensions: [] }), 2)
    assert.match(io.err.join(""), new RegExp(`"${name}" needs vibelang-lang-pages\\. Install it and retry\\.`))
  }
})

for (const [name, dir] of Object.entries(fixtures())) {
  describe(`pages ext: ${name} fixture`, () => {
    test("`explainer` and `playground` print the pages; `--write` writes them under generated/", async () => {
      const project = scratchProject({ from: dir })
      try {
        const loaded = await loadLanguage({ cwd: project.root })
        for (const [page, make] of [["explainer", explainerHtml], ["playground", playgroundHtml]]) {
          const printed = await run(project.root, page)
          assert.equal(printed.code, 0, printed.err)
          assert.equal(printed.out, await make(loaded))
          const written = await run(project.root, page, "--write")
          assert.equal(written.code, 0, written.err)
          assert.match(written.out, new RegExp(`^wrote generated/${page}\\.html \\(\\d+ bytes\\)\\n$`))
          assert.equal(readFileSync(join(project.root, "generated", `${page}.html`), "utf8"), printed.out)
        }
      } finally {
        project.cleanup()
      }
    })

    test("the generators read only the definition and the sources, never generated/", async () => {
      const project = scratchProject({ from: dir })
      try {
        const loaded = await loadLanguage({ cwd: project.root }), io = captureIo(project.root)
        const context = { loaded, io, commands: COMMAND_TABLE, bin: "vibe-lang", extensions: [extension], files: [] }
        const first = await Promise.all(extension.generators.map((g) => g.generate(context)))
        mkdirSync(join(project.root, "generated"), { recursive: true })
        for (const f of ["explainer.html", "playground.html", "health.json"]) writeFileSync(join(project.root, "generated", f), "stale output that no generator may read\n")
        writeFileSync(join(project.root, "generated", "language.json"), JSON.stringify({ hash: "0".repeat(64), definition: {} }))
        const second = await Promise.all(extension.generators.map((g) => g.generate(context)))
        assert.deepEqual(second, first)
        assert.deepEqual(first.flat().map((f) => f.path), ["generated/explainer.html", "generated/playground.html"])
        for (const f of first.flat()) {
          assert.deepEqual(externalReferences(f.content), [], f.path)
          assert.deepEqual(absolutePaths(f.content, project.root), [], f.path)
        }
      } finally {
        project.cleanup()
      }
    })

    test("`build` writes both pages and the registry field names them; `build --check` is then clean", async () => {
      const project = scratchProject({ from: dir })
      try {
        const built = await run(project.root, "build")
        assert.equal(built.code, 0, built.err)
        for (const page of ["explainer", "playground"]) assert.ok(existsSync(join(project.root, "generated", `${page}.html`)))
        const field = JSON.parse(readFileSync(join(project.root, "package.json"), "utf8")).vibelang
        assert.equal(field.explainer, "generated/explainer.html")
        assert.equal(field.playground, "generated/playground.html")
        const checked = await run(project.root, "build", "--check")
        assert.equal(checked.code, 0, checked.out + checked.err)
        const loaded = await loadLanguage({ cwd: project.root })
        assert.equal(readFileSync(join(project.root, "generated/explainer.html"), "utf8"), await explainerHtml(loaded))
      } finally {
        project.cleanup()
      }
    })
  })
}

test("the self-containment checks catch what they are for", () => {
  for (const bad of ["<img src=\"https://example.com/a.png\">", "<link rel=\"stylesheet\" href=\"/x.css\">", "<script src=\"a.js\"></script>", "<a href=\"https://example.com\">x</a>", "<style>a { background: url(https://example.com/x.png) }</style>", "<style>@import \"x.css\";</style>", "<script type=\"module\">fetch(\"https://example.com\")</script>"]) {
    assert.notDeepEqual(externalReferences(bad), [], bad)
  }
  assert.deepEqual(externalReferences("<a href=\"#rules\">Rules</a><path marker-end=\"url(#arrow)\"/><script type=\"module\">fetch(\"/playground/vibelang.wasm.gz\")</script>"), [])
  assert.notDeepEqual(absolutePaths("<pre>/Users/someone/x</pre>"), [])
})
