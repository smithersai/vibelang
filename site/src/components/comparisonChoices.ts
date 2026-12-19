import { View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { EFFECT_UI_DOC_CHAPTERS } from '../data/effect-ui-docs.ts'

const modes = ['vibe', 'ts', 'split'] as const
export type ViewMode = typeof modes[number]

export function nextMode(mode: ViewMode): ViewMode {
  return modes[(modes.indexOf(mode) + 1) % modes.length]
}

// The host owns the selection so the header and every visible card stay in sync.
function choices<T extends string>(
  values: readonly T[],
  selected: T,
  label: (value: T) => string,
  style: (active: boolean, value: T) => Record<string, string | number>,
) {
  return values.map(value => View.build(
    new Html.Element<T, never, Html.EventsOf<'button'>>('button').key(value)
      .attr('type', 'button')
      .attr('aria-pressed', String(selected === value))
      .prop('style', style(selected === value, value))
      .on('click', value),
    [label(value)],
  ))
}

const labels = {
  header: { vibe: 'VibeLang + TSRX (.vibex)', ts: 'TypeScript API (.ts)', split: 'Side-by-Side Split' },
  card: { vibe: 'Vibe + TSRX', ts: 'TypeScript', split: 'Side-by-Side' },
}

export function modeChoices(mode: ViewMode, location: keyof typeof labels) {
  const card = location === 'card'
  return choices(modes, mode, value => labels[location][value], active => ({
    cursor: 'pointer',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: card ? 11.5 : 13,
    fontWeight: card && !active ? 500 : 700,
    padding: card ? '4px 10px' : '8px 14px',
    borderRadius: card ? 8 : 10,
    border: active ? '1px solid #818cf8' : card ? '1px solid var(--vocs-color_border, #26304c)' : '1px solid #2b3552',
    background: card
      ? active ? 'rgba(129, 140, 248, 0.2)' : 'transparent'
      : active ? '#818cf8' : 'rgba(255,255,255,0.03)',
    color: active ? card ? '#c7d2fe' : '#080b14' : 'inherit',
  }))
}

const chapterLabels = new Map([
  ['all', `All ${EFFECT_UI_DOC_CHAPTERS.length} Chapters`],
  ...EFFECT_UI_DOC_CHAPTERS.map(c => [c.id, `${c.number}. ${c.title.split(' ')[0]}`] as const),
])

export function chapterChoices(activeId: string) {
  return choices([...chapterLabels.keys()], activeId, id => chapterLabels.get(id)!, (active, id) => ({
    cursor: 'pointer',
    fontSize: 12,
    padding: id === 'all' ? '5px 10px' : '5px 9px',
    borderRadius: 8,
    border: active ? id === 'all' ? '1px solid #2dd4bf' : '1px solid #818cf8' : '1px solid #2b3552',
    background: active ? id === 'all' ? 'rgba(45,212,191,0.16)' : 'rgba(129,140,248,0.16)' : 'transparent',
    color: active ? id === 'all' ? '#5eead4' : '#c7d2fe' : 'inherit',
  }))
}
