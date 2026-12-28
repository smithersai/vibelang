'use client'

import { useEffect, useRef, useState } from 'react'
import { highlightCode } from './PlaygroundHighlight'
import { sample, type Project } from './play/project.ts'
import { importProject } from './play/github.ts'
import type { Report } from './play/analyze.ts'
import { archive } from './play/export.ts'
import plugin from './play/dialect.mjs?raw'
import './Playground.css'

const views = ['VibeLang', 'TypeScript', 'Ontology', 'Dependencies', 'Plugin'] as const
type View = typeof views[number]

function Code({ source, edit }: { source: string; edit?: (value: string) => void }) {
  const highlight = useRef<HTMLPreElement>(null)
  return <div className="vp-editor-canvas">
    <pre ref={highlight} aria-hidden={!!edit} className="vp-editor-highlight"
      dangerouslySetInnerHTML={{ __html: highlightCode(source) }} />
    {edit && <textarea className="vp-editor-input" aria-label="TypeScript source"
      autoCapitalize="off" autoComplete="off" spellCheck={false} wrap="off"
      maxLength={100000} value={source} onChange={event => edit(event.target.value)}
      onScroll={({ currentTarget }) => highlight.current?.scrollTo(currentTarget.scrollLeft, currentTarget.scrollTop)} />}
  </div>
}

function Inspector({ report, view, select }: { report: Report; view: View; select: (path: string) => void }) {
  if (view === 'Ontology') return <div className="vp-report">
    <h2>Project ontology</h2>
    <p>Top-level declarations → type references and base types. Names are syntactic and may include external types.</p>
    {!report.concepts.length && <p>No supported named declarations found.</p>}
    {report.concepts.map(({ name, path, line, relations, role, targets }, index) =>
      <button key={index} onClick={() => select(path)}>
        <strong>{name}</strong> · {role} {relations.length > 0 && ' → ' + relations.join(', ')}
        <small>{path}:{line}</small>
        {targets.map(target => <small key={target.reference}>
          {target.reference} → {target.name} · {target.path}:{target.line}
        </small>)}
      </button>)}
  </div>
  if (view === 'Dependencies') return <div className="vp-report">
    <h2>Smithers</h2>
    <p>{report.smithers}</p>
    <h2>Effect</h2>
    <p>{report.effect ? 'Effect detected. Keep library imports. Review Effect.gen blocks for optional effect function syntax.' :
      'No Effect dependency detected in the files read. This dialect requires no Effect runtime.'}</p>
    <a href="/setup/language-plugins">Explore Effect and Smithers plugins ↗</a>
    <h2>Packages · {report.dependencies.length}</h2>
    <p>Manifest entries and bare imports. Versions are declared ranges. Imports can include aliases and built-ins.</p>
    {report.dependencies.map(({ name, origins }) => <div key={name}>
      <strong>{name}</strong><small>{origins.join(' · ')}</small>
    </div>)}
  </div>
  return <div className="vp-report">
    <h2>vibe.config.json</h2>
    <p>The project vocabulary maps each new form to its original declaration. The ZIP includes this config and the plugin for the modular development compiler.</p>
    <pre>{JSON.stringify(report.config, null, 2)}</pre>
    <h2>project.mjs</h2><pre>{plugin}</pre>
  </div>
}

export function Playground() {
  const [project, setProject] = useState<Project>(sample)
  const [pending, setPending] = useState<Project>()
  const [index, setIndex] = useState(0)
  const [view, setView] = useState<View>('VibeLang')
  const [report, setReport] = useState<Report>()
  const [analysisFailed, setAnalysisFailed] = useState(false)
  const [importFailure, setImportFailure] = useState('')
  const [progress, setProgress] = useState('')
  const [url, setUrl] = useState('')
  const request = useRef<AbortController | null>(null)
  const worker = useRef<Worker | null>(null)
  const revision = useRef(0)
  const loadedRevision = useRef(0)
  const chooseFile = useRef(false)

  useEffect(() => {
    const analyzer = new Worker(new URL('./play/worker.ts', import.meta.url), { type: 'module' })
    worker.current = analyzer
    analyzer.onmessage = ({ data }) => {
      if (revision.current !== data.id) return
      if (chooseFile.current) {
        const files: Report['files'] = data.report.files
        setIndex(Math.max(0, files.findIndex(file => file.count > 0)))
        chooseFile.current = false
      }
      setReport(data.report)
      setAnalysisFailed(false)
    }
    analyzer.onerror = () => setAnalysisFailed(true)
    return () => {
      analyzer.terminate()
      request.current?.abort()
    }
  }, [])

  useEffect(() => {
    const id = revision.current
    const timer = setTimeout(() => worker.current?.postMessage({ project, id }), 150)
    return () => clearTimeout(timer)
  }, [project])

  function load(next: Project) {
    setPending(undefined)
    if (next === sample) setUrl('')
    setReport(undefined)
    setImportFailure('')
    revision.current++
    loadedRevision.current = revision.current
    chooseFile.current = true
    setIndex(0)
    setView('VibeLang')
    setProject({ ...next })
  }

  function offerProject(next: Project) {
    // Read the live revision so edits made while GitHub was responding count too.
    if (revision.current !== loadedRevision.current) setPending(next)
    else load(next)
  }

  async function analyzeRepo() {
    setImportFailure('')
    const controller = new AbortController()
    request.current = controller
    const timeout = setTimeout(() => controller.abort(), 60000)
    try {
      const next = await importProject(url, controller.signal, setProgress)
      controller.signal.throwIfAborted()
      offerProject(next)
    } catch (error) {
      setImportFailure(controller.signal.aborted ? 'Import canceled or timed out.' :
        error instanceof Error ? error.message : 'Could not read GitHub.')
    } finally {
      clearTimeout(timeout)
      request.current = null
      setProgress('')
    }
  }

  function download() {
    if (!report) return
    const blob = new Blob([new Uint8Array(archive(project, report, plugin))], { type: 'application/zip' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = 'vibelang-preview.zip'
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 10000)
  }

  const current = report?.files[index]
  const total = report?.files.reduce((sum, file) => sum + file.count, 0)
  const verified = report?.files.filter(file => file.output !== undefined).length
  const selected = project.files[index]
  const busy = !!progress || !!pending
  return <main className="vibe-playground">
    <header className="vp-header">
      <div className="vp-header__title">
        <div className="vp-header__eyebrow">VibeLang</div>
        <h1>TypeScript playground</h1>
        <p className="vp-header__sub">Edit TypeScript or import a public GitHub repo to build your dialect.</p>
      </div>
      <div className="vp-header__status">
        <button className="vp-btn" disabled={busy} onClick={() => offerProject(sample)}>Reset example</button>
        <button className="vp-btn" disabled={!verified || !!progress} onClick={download}>Export ZIP ↓</button>
      </div>
    </header>

    <form className="vp-toolbar" onSubmit={event => { event.preventDefault(); if (!busy) void analyzeRepo() }}>
      <input aria-label="Public GitHub repository" placeholder="Public GitHub URL" required
        disabled={busy} value={url} onChange={event => setUrl(event.target.value)} />
      <button className="vp-btn vp-btn--primary" disabled={busy}>Analyze &amp; rewrite →</button>
      {progress && <button className="vp-btn" type="button" onClick={() => request.current?.abort()}>Cancel</button>}
    </form>
    {pending && <div className="vp-toolbar">
      <span role="status">Open <strong>{pending.name}</strong>? This will discard your edits in all files.</span>
      <div className="vp-actions">
        <button className="vp-btn" onClick={() => setPending(undefined)}>Keep edits</button>
        <button className="vp-btn" onClick={() => load(pending)}>Discard edits and open</button>
      </div>
    </div>}
    <div className="vp-caption">Read-only · Imported code never runs · Preview up to 40 TypeScript files and 8 manifests · 100 KB per file, 1 MB total</div>
    <details className="vp-report vp-full">
      <summary>Full project or private repository</summary>
      <p><a href="/vibe-project.zip" download>Download the project tool (ZIP)</a> and extract it outside your project.
        Run one command in the extracted folder with Node.js 22.24+, 24.24+ or 26.15+. No install needed.</p>
      <pre>node scripts/vibe-project.mjs {project.revision ? 'https://github.com/' + project.name : 'https://github.com/owner/repo'} result.zip</pre>
      <pre>node scripts/vibe-project.mjs "/path/to/local/folder" local.zip</pre>
      <p>For private code, use the local folder command. It works offline and reads untracked files too.
        Keep the ZIP private. Use a new output path outside the source folder.</p>
      <p>Up to 5,000 TypeScript files and 500 manifests, 1 MB per file and 32 MB total.
        Check analysis.json for skipped files, cross-file references and dependencies.
        Compare dialect/ with typescript/ for exact round trips.</p>
    </details>
    {progress && <p role="status">{progress}</p>}
    {importFailure && <p role="alert">{importFailure}</p>}

    <div className="vp-summary">
      <strong>{project.name} {project.revision?.slice(0, 8)}</strong>
      {analysisFailed ? <span role="alert">Analysis failed. Reload to retry.</span> :
        <span role="status">{report ? verified + '/' + report.files.length + ' files round-tripped · ' + total + (total === 1 ? ' rewrite' : ' rewrites') : 'Analyzing TypeScript…'}</span>}
      {report && <button className="vp-tab" onClick={() => setView('Dependencies')}>
        {report.effect ? 'Effect detected' : 'Effect not detected'} · Smithers review ↗
      </button>}
    </div>
    {report && report.skipped.length > 0 && <details className="vp-report">
      <summary>Import coverage &amp; skipped files</summary>
      {report.skipped.map((item, i) => <small key={i}>{item}</small>)}
    </details>}
    <div className="vp-workbench">
      <section className="vp-pane" aria-label="Source">
        <div className="vp-pane__bar">
          <strong>TypeScript</strong>
          <select className="vp-preset-select" aria-label="Source file" value={index}
            onChange={event => { chooseFile.current = false; setIndex(Number(event.target.value)) }}>
            {project.files.map(({ path }, i) => <option key={path} value={i}>{path}</option>)}
          </select>
        </div>
        <Code key={selected.path} source={selected.source} edit={source => {
          revision.current++
          chooseFile.current = false
          setReport(undefined)
          setProject({ ...project, files: project.files.map((file, i) => i === index ? { ...file, source } : file) })
        }} />
      </section>
      <section className="vp-pane" aria-label="Results">
        <div className="vp-pane__bar">
          <div className="vp-tabs">{views.map(item => <button key={item}
            className={'vp-tab' + (view === item ? ' is-active' : '')} aria-pressed={view === item}
            onClick={() => setView(item)}>{item}</button>)}</div>
        </div>
        {report && current && (view === 'VibeLang' || view === 'TypeScript'
          ? current.error ? <p role="alert">{current.error} Skipped in export.</p>
            : <>
              <Code key={selected.path} source={(view === 'VibeLang' ? current.dialect : current.output) ?? ''} />
              <div className="vp-pane__bar vp-caption">
                {current.count ? current.count + (current.count === 1 ? ' declaration rewritten' : ' declarations rewritten') : 'No eligible declarations · unchanged'} · Exact TypeScript match
              </div>
            </>
          : <Inspector view={view} report={report} select={path => setIndex(project.files.findIndex(file => file.path === path))} />)}
      </section>
    </div>
    <p className="vp-caption">Round trips compare text after plugin lowering. No type checking or runtime tests.
      {' '}<a href="/001-onboarding">First lesson</a> · <a href="/setup/language-plugins">Plugin guide</a>
      {' '}· <a href="https://www.typescriptlang.org/play/?ts=6.0.3">TypeScript.org</a></p>
  </main>
}
