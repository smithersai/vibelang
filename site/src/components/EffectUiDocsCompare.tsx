'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { EFFECT_UI_DOC_CHAPTERS, type EffectUiDocChapter } from '../data/effect-ui-docs'

type ViewMode = 'vibe' | 'ts' | 'split'

const KEYWORDS = new Set([
  'import', 'export', 'from', 'const', 'let', 'var', 'function', 'return', 'if', 'else',
  'for', 'of', 'in', 'switch', 'case', 'default', 'class', 'extends', 'static', 'readonly',
  'type', 'typeof', 'as', 'new', 'null', 'undefined', 'true', 'false', 'throw', 'yield',
  'async', 'await', 'schema', 'service', 'error', 'effect', 'try', 'catch', 'match', 'when', 'key', 'index',
])

function HighlightedCode({ code }: { code: string }) {
  const tokenRe =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@(?:if|else|for|empty|switch|case|default|try|pending|catch)\b|@(?=\{|\()|<\/?(?:[A-Za-z][A-Za-z0-9_.:-]*)|\/?>|\b(?:on|prop|attr|call|aria|data):?[A-Za-z0-9_:-]*(?=\s*=)|\b[A-Za-z_][A-Za-z0-9_-]*(?=\s*=(?!=))|\|>|=>|\b\d+(?:\.\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g
  const nodes: ReactNode[] = []
  let last = 0
  let idx = 0
  let m: RegExpExecArray | null
  while ((m = tokenRe.exec(code)) !== null) {
    if (m.index > last) nodes.push(code.slice(last, m.index))
    const t = m[0]
    const k = idx++
    if (t.startsWith('//') || t.startsWith('/*')) {
      nodes.push(<span key={k} style={{ color: '#64749c', fontStyle: 'italic' }}>{t}</span>)
    } else if (t[0] === '`' || t[0] === '"' || t[0] === "'") {
      nodes.push(<span key={k} style={{ color: '#6ee7b7' }}>{t}</span>)
    } else if (t[0] === '@') {
      nodes.push(<span key={k} style={{ color: '#c084fc', fontWeight: 700 }}>{t}</span>)
    } else if (t.startsWith('<')) {
      const slash = t.startsWith('</') ? '</' : '<'
      const name = t.slice(slash.length)
      const isComp = /^[A-Z]/.test(name)
      nodes.push(
        <span key={k}>
          <span style={{ color: '#f472b6' }}>{slash}</span>
          <span style={{ color: isComp ? '#38bdf8' : '#f472b6', fontWeight: isComp ? 600 : 400 }}>{name}</span>
        </span>,
      )
    } else if (t === '/>' || t === '>') {
      nodes.push(<span key={k} style={{ color: '#f472b6' }}>{t}</span>)
    } else if (t === '|>' || t === '=>') {
      nodes.push(<span key={k} style={{ color: '#2dd4bf' }}>{t}</span>)
    } else if (/^\d/.test(t)) {
      nodes.push(<span key={k} style={{ color: '#fb923c' }}>{t}</span>)
    } else if (code[tokenRe.lastIndex] === '=' && code[tokenRe.lastIndex + 1] !== '=') {
      nodes.push(<span key={k} style={{ color: '#fcd34d' }}>{t}</span>)
    } else if (KEYWORDS.has(t)) {
      nodes.push(<span key={k} style={{ color: '#a5b4fc', fontWeight: 600 }}>{t}</span>)
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(t)) {
      nodes.push(<span key={k} style={{ color: '#5eead4' }}>{t}</span>)
    } else {
      nodes.push(t)
    }
    last = tokenRe.lastIndex
  }
  if (last < code.length) nodes.push(code.slice(last))
  return <code>{nodes}</code>
}

function countLines(code: string): number {
  return code.trim().split('\n').length
}

function ChapterCard({
  chapter,
  mode,
  onSelectMode,
}: {
  chapter: EffectUiDocChapter
  mode: ViewMode
  onSelectMode: (m: ViewMode) => void
}) {
  const [copied, setCopied] = useState<'vibe' | 'ts' | null>(null)
  const tsLines = countLines(chapter.tsCode)
  const vibeLines = countLines(chapter.vibeCode)
  const delta = Math.round(((vibeLines - tsLines) / tsLines) * 100)

  const copy = (kind: 'vibe' | 'ts', text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopied(kind)
    setTimeout(() => setCopied(null), 1500)
  }

  return (
    <section
      id={chapter.id}
      style={{
        border: '1px solid var(--vocs-color_border, #252d46)',
        borderRadius: 16,
        padding: '22px 24px',
        background: 'var(--vocs-color_background2, #111521)',
        marginBottom: 24,
      }}
    >
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          flexWrap: 'wrap',
          gap: 12,
          marginBottom: 12,
        }}
      >
        <div>
          <div
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 11.5,
              color: '#2dd4bf',
              marginBottom: 4,
            }}
          >
            CHAPTER {chapter.number} · Effect-TS/ui/{chapter.sourcePath}
          </div>
          <h2 style={{ margin: 0, fontSize: 21, letterSpacing: '-0.02em' }}>
            {chapter.title}
          </h2>
        </div>

        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <span
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 11,
              padding: '3px 8px',
              borderRadius: 999,
              background: 'rgba(52, 211, 153, 0.14)',
              color: '#34d399',
              border: '1px solid rgba(52, 211, 153, 0.3)',
            }}
          >
            {vibeLines} lines vs {tsLines} TS ({delta <= 0 ? `${delta}%` : `+${delta}%`})
          </span>
          {(['vibe', 'ts', 'split'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => onSelectMode(m)}
              style={{
                cursor: 'pointer',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 11.5,
                padding: '4px 10px',
                borderRadius: 8,
                border:
                  mode === m
                    ? '1px solid #818cf8'
                    : '1px solid var(--vocs-color_border, #26304c)',
                background: mode === m ? 'rgba(129, 140, 248, 0.2)' : 'transparent',
                color: mode === m ? '#c7d2fe' : 'inherit',
                fontWeight: mode === m ? 700 : 500,
              }}
            >
              {m === 'vibe' ? 'Vibe + TSRX' : m === 'ts' ? 'TypeScript' : 'Side-by-Side'}
            </button>
          ))}
        </div>
      </div>

      <p style={{ margin: '0 0 12px', opacity: 0.85, fontSize: 14.5 }}>{chapter.summary}</p>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
        {chapter.guarantees.map((g) => (
          <span
            key={g}
            style={{
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 11,
              padding: '2px 8px',
              borderRadius: 6,
              background: 'rgba(129, 140, 248, 0.12)',
              border: '1px solid rgba(129, 140, 248, 0.28)',
              color: '#a5b4fc',
            }}
          >
            ✓ {g}
          </span>
        ))}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: mode === 'split' ? 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))' : 'minmax(0, 1fr)',
          gap: 14,
        }}
      >
        {(mode === 'ts' || mode === 'split') && (
          <div
            style={{
              border: '1px solid var(--vocs-color_border, #252d46)',
              borderRadius: 12,
              overflow: 'hidden',
              background: '#0b0e17',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '8px 14px',
                borderBottom: '1px solid #1e263d',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 12,
                color: '#98a4c2',
              }}
            >
              <span>{chapter.tsFilename} · @effect/ui TypeScript API</span>
              <button
                type="button"
                onClick={() => copy('ts', chapter.tsCode)}
                style={{
                  cursor: 'pointer',
                  background: 'transparent',
                  border: '1px solid #2b3552',
                  color: '#cbd5e1',
                  borderRadius: 6,
                  padding: '2px 8px',
                  fontSize: 11,
                }}
              >
                {copied === 'ts' ? 'Copied' : 'Copy TS'}
              </button>
            </div>
            <pre
              style={{
                margin: 0,
                padding: '14px 16px',
                overflowX: 'auto',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 12.2,
                lineHeight: 1.52,
                color: '#e6ecff',
              }}
            >
              <HighlightedCode code={chapter.tsCode} />
            </pre>
          </div>
        )}

        {(mode === 'vibe' || mode === 'split') && (
          <div
            style={{
              border: '1px solid rgba(129, 140, 248, 0.55)',
              borderRadius: 12,
              overflow: 'hidden',
              background: '#0a0d16',
              boxShadow: '0 0 24px rgba(129, 140, 248, 0.1)',
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                padding: '8px 14px',
                borderBottom: '1px solid #1e263d',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 12,
                color: '#c7d2fe',
              }}
            >
              <span>{chapter.vibeFilename} · VibeLang + TSRX Typed JSX</span>
              <button
                type="button"
                onClick={() => copy('vibe', chapter.vibeCode)}
                style={{
                  cursor: 'pointer',
                  background: 'rgba(129, 140, 248, 0.18)',
                  border: '1px solid rgba(129, 140, 248, 0.45)',
                  color: '#e0e7ff',
                  borderRadius: 6,
                  padding: '2px 8px',
                  fontSize: 11,
                }}
              >
                {copied === 'vibe' ? 'Copied' : 'Copy Vibe'}
              </button>
            </div>
            <pre
              style={{
                margin: 0,
                padding: '14px 16px',
                overflowX: 'auto',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 12.2,
                lineHeight: 1.52,
                color: '#eef2ff',
              }}
            >
              <HighlightedCode code={chapter.vibeCode} />
            </pre>
          </div>
        )}
      </div>

      <ul style={{ margin: '12px 0 0', paddingLeft: 18, fontSize: 13.5, opacity: 0.85 }}>
        {chapter.highlights.map((h) => (
          <li key={h} style={{ marginBottom: 4 }}>
            {h}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function EffectUiDocsCompare() {
  const [mode, setMode] = useState<ViewMode>('split')
  const [activeId, setActiveId] = useState<string>('all')

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return
      if (e.key === 't' || e.key === 'T') {
        setMode((prev) => (prev === 'vibe' ? 'ts' : prev === 'ts' ? 'split' : 'vibe'))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const visible =
    activeId === 'all'
      ? EFFECT_UI_DOC_CHAPTERS
      : EFFECT_UI_DOC_CHAPTERS.filter((c) => c.id === activeId)

  return (
    <div style={{ maxWidth: 1240, margin: '0 auto', padding: '24px 20px 80px' }}>
      <header
        style={{
          border: '1px solid var(--vocs-color_border, #252d46)',
          borderRadius: 18,
          padding: '28px 30px',
          marginBottom: 22,
          background:
            'radial-gradient(800px 260px at 88% -10%, rgba(129, 140, 248, 0.18), transparent 65%), var(--vocs-color_background2, #111521)',
        }}
      >
        <div
          style={{
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: 11.5,
            color: '#2dd4bf',
            textTransform: 'uppercase',
            letterSpacing: '0.08em',
            marginBottom: 8,
          }}
        >
          VIP-76 · Formally Verified (Z3 + Lean 4) · Effect-TS/ui Official Docs Rewritten
        </div>
        <h1 style={{ margin: '0 0 10px', fontSize: 34, letterSpacing: '-0.03em', lineHeight: 1.12 }}>
          Effect UI Docs: TypeScript API vs. VibeLang + TSRX
        </h1>
        <p style={{ margin: '0 0 18px', maxWidth: '76ch', opacity: 0.85, fontSize: 15.5 }}>
          Every chapter below comes directly from <code>Effect-TS/ui/ai-docs</code>. Flip the toggle
          (or press <kbd>T</kbd>) to switch the documentation between the standard{' '}
          <code>@effect/ui</code> TypeScript API and VibeLang&apos;s TSRX Typed JSX, with{' '}
          <strong>identical type safety</strong> across <code>Msg</code>, <code>R</code>{' '}
          bubbling, exact DOM tag identity, <code>VoidElement</code>, <code>keepAlive</code>, and{' '}
          <code>OpenTui</code>.
        </p>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {(['vibe', 'ts', 'split'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMode(m)}
                style={{
                  cursor: 'pointer',
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 13,
                  fontWeight: 700,
                  padding: '8px 14px',
                  borderRadius: 10,
                  border: mode === m ? '1px solid #818cf8' : '1px solid #2b3552',
                  background: mode === m ? '#818cf8' : 'rgba(255,255,255,0.03)',
                  color: mode === m ? '#080b14' : 'inherit',
                }}
              >
                {m === 'vibe'
                  ? 'VibeLang + TSRX (.vibex)'
                  : m === 'ts'
                  ? 'TypeScript API (.ts)'
                  : 'Side-by-Side Split'}
              </button>
            ))}
          </div>

          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setActiveId('all')}
              style={{
                cursor: 'pointer',
                fontSize: 12,
                padding: '5px 10px',
                borderRadius: 8,
                border: activeId === 'all' ? '1px solid #2dd4bf' : '1px solid #2b3552',
                background: activeId === 'all' ? 'rgba(45,212,191,0.16)' : 'transparent',
                color: activeId === 'all' ? '#5eead4' : 'inherit',
              }}
            >
              All 10 Chapters
            </button>
            {EFFECT_UI_DOC_CHAPTERS.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setActiveId(c.id)}
                style={{
                  cursor: 'pointer',
                  fontSize: 12,
                  padding: '5px 9px',
                  borderRadius: 8,
                  border: activeId === c.id ? '1px solid #818cf8' : '1px solid #2b3552',
                  background: activeId === c.id ? 'rgba(129,140,248,0.16)' : 'transparent',
                  color: activeId === c.id ? '#c7d2fe' : 'inherit',
                }}
              >
                {c.number}. {c.title.split(' ')[0]}
              </button>
            ))}
          </div>
        </div>
      </header>

      {visible.map((chapter) => (
        <ChapterCard
          key={chapter.id}
          chapter={chapter}
          mode={mode}
          onSelectMode={setMode}
        />
      ))}
    </div>
  )
}
