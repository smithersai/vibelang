// The playground's own script, inlined by playground.mjs after the kit bundle (which sets globalThis.vibelangKit).
// It lowers the source pane on every edit with untrusted-source rules (noFiles; the hooks module's literal hooks
// and loaders only when it was bundled, else loaders are unavailable), lists the kit diagnostics, and type-checks
// the lowered text through window.vibelangCompile when the site's WebAssembly compiler is reachable. No import, no export.
(() => {
  const kit = globalThis.vibelangKit, $ = (id) => document.getElementById(id)
  const data = JSON.parse($("language").textContent), samples = JSON.parse($("examples").textContent)
  const language = kit.compileDefinition(data.definition)
  const source = $("source"), lowered = $("lowered"), list = $("diagnostics"), badge = $("badge"), picker = $("example"), status = $("status")
  const file = `playground${language.extension}`
  const unavailable = () => {
    throw new Error("loader unavailable in the browser")
  }
  const loaders = Object.fromEntries(Object.keys(language.definition.loaders ?? {}).map((name) => [name, kit.loaders?.[name] ?? unavailable]))
  const options = { file, noFiles: true, hooks: { literals: kit.literals ?? {} } }
  let compile, turn = 0

  // Compiler diagnostics of the lowered text, moved to the source. The runtime module is not in the in-browser
  // compiler's file system, so "cannot find module" (TS2307) is left out.
  function typecheck(result) {
    try {
      const out = compile({ filename: `${file}.vibe`, source: result.code })
      return (out.diagnostics ?? []).filter((d) => !/2307$/.test(String(d.code))).map((d) => {
        const at = kit.toSource(result, { line: d.line, column: d.col })
        return { file, line: at.line, column: at.column, category: d.severity === "error" ? "error" : "warning", code: String(d.code), text: d.message, origin: "compiler" }
      })
    } catch {
      compile = undefined
      return []
    }
  }

  async function update() {
    const mine = ++turn, text = source.value
    const result = language.needsCode ? await kit.lowerAsync(language, text, { ...options, services: { loaders } }) : kit.lower(language, text, options)
    if (mine !== turn) return
    const found = [...result.diagnostics, ...kit.checkOntology(language, [result.program]).diagnostics]
    if (compile) found.push(...typecheck(result))
    const sorted = kit.sortDiagnostics(found), errors = sorted.filter((d) => d.category === "error").length
    lowered.textContent = result.code
    list.textContent = sorted.length ? sorted.map((d) => kit.formatDiagnostic(d)).join("\n") : "No diagnostics."
    list.className = errors ? "errors" : "clean"
    badge.textContent = compile ? "type-checked" : "lowering only"
    status.textContent = `${errors} error${errors === 1 ? "" : "s"}, ${sorted.length - errors} other diagnostic${sorted.length - errors === 1 ? "" : "s"}${language.hash === data.hash ? "" : " (language.json hash differs from the definition)"}`
  }

  // The site's compiler (/playground/vibelang.wasm.gz with wasm_exec.js), loaded only when the page is served over
  // HTTP next to it; anywhere else the page stays "lowering only".
  async function probe() {
    if (typeof window.vibelangCompile === "function") return window.vibelangCompile
    if (!/^https?:$/.test(globalThis.location?.protocol ?? "") || typeof fetch !== "function" || typeof DecompressionStream !== "function" || typeof WebAssembly !== "object") return undefined
    try {
      if (!(await fetch("/playground/vibelang.wasm.gz", { method: "HEAD" })).ok) return undefined
      await new Promise((resolve, reject) => {
        const script = document.createElement("script")
        script.src = "/playground/wasm_exec.js"
        script.onload = resolve
        script.onerror = reject
        document.head.appendChild(script)
      })
      const go = new window.Go(), body = (await fetch("/playground/vibelang.wasm.gz")).body.pipeThrough(new DecompressionStream("gzip"))
      const { instance } = await WebAssembly.instantiate(await new Response(body).arrayBuffer(), go.importObject)
      go.run(instance)
      for (let i = 0; i < 320 && typeof window.vibelangCompile !== "function"; i++) await new Promise((r) => setTimeout(r, 25))
      return typeof window.vibelangCompile === "function" ? window.vibelangCompile : undefined
    } catch {
      return undefined
    }
  }

  picker.addEventListener("change", () => {
    const sample = samples.find((s) => s.file === picker.value)
    if (sample) source.value = sample.source
    update()
  })
  source.addEventListener("input", () => update())
  // Lowering keeps line numbers, and both panes share font, line height and height: line N stays beside line N.
  source.addEventListener("scroll", () => {
    lowered.scrollTop = source.scrollTop
  })
  if (!source.value && samples.length) source.value = samples[0].source
  update()
  probe().then((found) => {
    if (found) (compile = found), update()
  })
})()
