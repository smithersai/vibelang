// The playground page (feature 7): one static file with the kit's browser bundle (bun build --target browser),
// language.json, the example programs and the page script. Lowering in the page is live and untrusted (noFiles).
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { compilerInfo, generatedNotice } from "vibelang-lang-cli"
import { esc, examples, jsonScript, page, slash } from "./html.mjs"

const require = createRequire(import.meta.url)
const PAGE_SCRIPT = readFileSync(new URL("./page.mjs", import.meta.url), "utf8")
const at = (specifier) => JSON.stringify(require.resolve(specifier))

/**
 * The kit for one language, bundled for the browser: vibelang-lang, vibelang-lang-ontology and, when the language
 * needs it, vibelang-lang-code, plus the hooks module when its static imports need nothing from Node: then its
 * literal hooks and its loaders run in the page, on inline source only (noFiles). The bundle sets `globalThis.vibelangKit`.
 */
export function playgroundBundle(loaded) {
  const L = loaded.language, h = L.definition.hooks, module = typeof h === "string" ? h : h?.module
  const hooksPath = module && resolve(dirname(loaded.definitionPath), module)
  const dir = mkdtempSync(join(tmpdir(), "vibelang-pages-"))
  const build = (withHooks) => {
    const name = withHooks ? "hooks" : "kit", entry = join(dir, `${name}.mjs`), out = join(dir, `${name}.js`)
    writeFileSync(entry, [
      `import { compileDefinition, formatDiagnostic, lower, sortDiagnostics, toSource } from ${at("vibelang-lang")}`,
      `import { checkOntology } from ${at("vibelang-lang-ontology")}`,
      L.needsCode ? `import { lowerAsync } from ${at("vibelang-lang-code")}` : "const lowerAsync = undefined",
      withHooks ? `import * as hooks from ${JSON.stringify(hooksPath)}` : "const hooks = {}",
      "const own = hooks.default ?? hooks",
      "globalThis.vibelangKit = { compileDefinition, formatDiagnostic, lower, lowerAsync, sortDiagnostics, toSource, checkOntology, literals: own.literals, loaders: own.loaders }",
      "",
    ].join("\n"))
    const r = spawnSync("bun", ["build", entry, "--target", "browser", "--format", "esm", "--minify", "--outfile", out, `--metafile=${out}.json`], { encoding: "utf8" })
    if (r.error || r.status !== 0) return { error: r.error ? `${r.error.message} (the playground is bundled with bun build; install bun)` : r.stderr.trim() }
    // A static import the browser build had to leave out (or stub) is a Node dependency; dynamic ones never run here.
    const node = [...new Set(Object.values(JSON.parse(readFileSync(`${out}.json`, "utf8")).inputs).flatMap((i) => i.imports).filter((i) => i.external && i.kind !== "dynamic-import").map((i) => i.path))].sort()
    return { code: readFileSync(out, "utf8"), node }
  }
  try {
    const withHooks = hooksPath ? build(true) : undefined
    const safe = withHooks && !withHooks.error && !withHooks.node.length
    const kit = safe ? withHooks : build(false)
    if (kit.error) throw new Error(`playground: bun build failed: ${kit.error}`)
    if (kit.node.length) throw new Error(`playground: the kit's browser bundle imports ${kit.node.join(", ")}`)
    return {
      code: kit.code,
      hooks: !hooksPath ? "none" : safe ? "bundled" : "not browser-safe",
      ...(hooksPath && { hooksFile: slash(relative(loaded.root, hooksPath)) }),
      ...(withHooks && !safe && { hooksProblem: withHooks.error ?? `it imports ${withHooks.node.join(", ")}` }),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Script text inside an inline <script>: nothing in it may end the element or open an HTML comment. */
const inline = (code) => code.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\x21--")
const code = (text) => `<code>${esc(text)}</code>`

export async function playgroundHtml(loaded) {
  const L = loaded.language, bundle = playgroundBundle(loaded), samples = examples(loaded).map(({ file, source }) => ({ file, source }))
  const language = { "//": generatedNotice(loaded), kit: "0.0.1", vibelang: compilerInfo().version, hash: L.hash, definition: L.definition }
  const loaders = Object.keys(L.definition.loaders ?? {}), hooked = (L.definition.rewrite?.literals ?? []).filter((r) => r.hook)
  const notes = [
    `Lowering here treats the source as untrusted: a ${code("from \"file\"")} input reports LK0111 and nothing is read from disk.`,
    loaders.length && (bundle.hooks === "bundled"
      ? `Loaders (${loaders.map(code).join(", ")}) of ${code(bundle.hooksFile)} run here on inline source; one the module does not export reports LK0109.`
      : `Loaders (${loaders.map(code).join(", ")}) do not run in the browser: a declaration that needs one reports LK0109, "loader unavailable in the browser".`),
    hooked.length && (bundle.hooks === "bundled"
      ? `Literal hooks of ${code(bundle.hooksFile)} run here: ${hooked.map((r) => code(r.hook)).join(", ")}.`
      : `${code(bundle.hooksFile ?? "the hooks module")} is not browser-safe (${esc(bundle.hooksProblem ?? "no hooks module")}), so these rewrites run without their hook: ${hooked.map((r) => `${code(r.id ?? r.match)} (${code(r.hook)})`).join(", ")}.`),
    `Kit diagnostics cover syntax, fields, rewrites and the ontology. Type errors need the VibeLang WebAssembly compiler: served next to it (${code("/playground/vibelang.wasm.gz")}) the badge reads "type-checked"; anywhere else it reads "lowering only".`,
  ].filter(Boolean)
  const body = `<h1>${esc(L.name)} playground <span class="badge" id="badge">lowering only</span></h1>
<p class="lead">${esc(L.definition.doc ?? "A language built with the VibeLang language kit.")} Edit the ${esc(L.extension)} source; the lowered VibeLang and the diagnostics update as you type.</p>
<div class="bar"><label>Example <select id="example">${samples.map((s) => `<option value="${esc(s.file)}">${esc(s.file)}</option>`).join("")}</select></label><span id="status" class="muted"></span></div>
<div class="play">
<figure><figcaption>Source (${esc(L.extension)})</figcaption><textarea id="source" spellcheck="false" wrap="off" aria-label="${esc(L.name)} source">
${esc(samples[0]?.source ?? "")}</textarea></figure>
<figure><figcaption>Lowered VibeLang</figcaption><pre id="lowered"></pre></figure>
</div>
<h2>Diagnostics</h2>
<pre id="diagnostics"></pre>
<ul class="notes">${notes.map((n) => `<li>${n}</li>`).join("")}</ul>
${jsonScript("language", language)}
${jsonScript("examples", samples)}
<script type="module">${inline(bundle.code)}</script>
<script type="module">${inline(PAGE_SCRIPT)}</script>`
  return page(loaded, `${L.name} playground`, body)
}
