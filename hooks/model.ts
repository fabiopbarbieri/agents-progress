import type { AgentRun } from '../types'

export const ACCENT = '#8f8cf4'
export const DONE = '#5fbf8f'
export const WAITING = '#e0a030'

export const TIER_COLOR: Record<string, string> = {
  fable: '#7F77DD',
  heavy: '#D85A30',
  careful: '#BA7517',
  medium: '#378ADD',
  light: '#1D9E75',
  other: '#888780',
}

export const colorOf = (tier: string): string => TIER_COLOR[tier] ?? '#888780'

export const TIER_MODEL: Record<string, string> = {
  fable: 'Fable',
  heavy: 'Opus',
  careful: 'Opus',
  medium: 'Sonnet',
  light: 'Haiku',
}

// Fallback USD per million tokens: input, output, cache read, cache write (5-minute TTL).
// Used when the engine does not report AgentInfo.cost (workflow agents and older engines).
export const PRICES: readonly [RegExp, readonly [number, number, number, number]][] = [
  [/fable-5-2/, [8, 40, 0.2, 10]],
  [/fable|mythos/, [10, 50, 0.25, 12.5]],
  [/opus-5-5/, [4, 20, 0.2, 5]],
  [/opus/, [5, 25, 0.5, 6.25]],
  [/sonnet-5-5/, [2, 10, 0.1, 2.5]],
  [/sonnet/, [2, 10, 0.2, 2.5]],
  [/haiku-5/, [0.1, 0.5, 0.01, 0.125]],
  [/haiku/, [1, 5, 0.1, 1.25]],
]

export type Usage = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

export const priceOf = (model: string): readonly [number, number, number, number] => {
  const lower = model.toLowerCase()
  for (const [re, p] of PRICES) if (re.test(lower)) return p
  return [4, 20, 0.2, 5]
}

export const costOf = (model: string, u: Usage): number => {
  const [i, o, r, w] = priceOf(model)
  return (
    ((u.input_tokens || 0) * i +
      (u.output_tokens || 0) * o +
      (u.cache_read_input_tokens || 0) * r +
      (u.cache_creation_input_tokens || 0) * w) /
    1e6
  )
}

// Haiku 5+ has a 1M context window (Claude Code 2.1.293); older Haiku stays at 200k.
export const windowOf = (model: string): number => (/haiku/i.test(model) && !/haiku-[5-9]/i.test(model) ? 200_000 : 1_000_000)

// A run takes its tier from an agent type named after one (`careful`, `plugin:careful`),
// else from its model: Fable is fable, Opus heavy at xhigh or max effort and careful below,
// Sonnet medium, Haiku light.
export const tierOf = (type: string, model = '', effort = ''): string => {
  const colon = type.indexOf(':')
  const named = (colon >= 0 ? type.slice(colon + 1) : type).toLowerCase()
  if (named in TIER_MODEL) return named
  const m = model.toLowerCase()
  if (m.includes('fable') || m.includes('mythos')) return 'fable'
  if (m.includes('opus')) return effort === 'xhigh' || effort === 'max' ? 'heavy' : 'careful'
  if (m.includes('sonnet')) return 'medium'
  if (m.includes('haiku')) return 'light'
  return 'other'
}

export const tierOfRun = (a: AgentRun): string => tierOf(a.type, a.model, a.effort)

const MODEL_RE = /(fable|mythos|opus|sonnet|haiku)-(\d+)(?:-(\d{1,2})(?!\d))?/i

export const modelName = (id: string): string => {
  const m = MODEL_RE.exec(id)
  if (!m) return id.replace(/^claude-/, '').replace(/\[.*\]$/, '') || '—'
  const [, family = '', major = '', minor] = m
  return `${family.charAt(0).toUpperCase()}${family.slice(1).toLowerCase()} ${major}${minor ? '.' + minor : ''}`
}

export const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()

export const fmtTokens = (n: number): string =>
  n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : `${Math.round(n)}`

export const fmtCost = (usd: number): string => `$${usd < 10 ? usd.toFixed(2) : usd.toFixed(1)}`

export const fmtTime = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const ss = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`
}

export const elapsed = (a: AgentRun, at: number): number => (a.endedAt ?? Math.max(at, a.startedAt)) - a.startedAt

// The time some run was at work: runs side by side count once, and the idle spells
// between them (the session keeps its runs across flows) not at all.
export const busyTime = (list: AgentRun[], at: number): number => {
  if (list.length === 0) return 0
  const spans = list.map(a => [a.startedAt, a.endedAt ?? Math.max(at, a.startedAt)] as const).sort((x, y) => x[0] - y[0])
  let total = 0
  let end = -Infinity
  for (const [from, to] of spans) {
    if (to <= end) continue
    total += to - Math.max(from, end)
    end = to
  }
  return total
}

export type Totals = { cost: number; tokens: number; time: number }

export const totals = (list: AgentRun[], at: number): Totals => {
  let cost = 0
  let tokens = 0
  for (const a of list) {
    cost += a.costUsd
    tokens += a.tokens
  }
  return { cost, tokens, time: busyTime(list, at) }
}

// The header's totals, widest first: each drops one more of them.
export const totalsTiers = (t: Totals, word: string): string[] => {
  const cost = `≈${fmtCost(t.cost)}`
  const tokens = fmtTokens(t.tokens)
  const time = fmtTime(t.time)
  return [`${cost} · ${tokens} ${word} · ${time}`, `${cost} · ${tokens} · ${time}`, `${cost} · ${time}`, cost]
}

export const ctxBar = (pct: number, width: number): string => {
  const clamped = Math.max(0, Math.min(100, pct))
  const filled = Math.round((width * clamped) / 100)
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

const WIDE_RE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]|\p{Extended_Pictographic}/u

// Cells a string takes on the terminal: fast path for ASCII, two cells for CJK and emoji.
export const cellsOf = (s: string): number => {
  let w = 0
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code < 0x80) {
      w += 1
      continue
    }
    const cp = s.codePointAt(i) ?? code
    const ch = cp > 0xffff ? s.slice(i, i + 2) : s[i]!
    if (cp > 0xffff) i++
    w += WIDE_RE.test(ch) ? 2 : 1
  }
  return w
}
