import type { AgentRun, Flow } from '../types'
import { label, ratio } from './flow'
import { ACCENT, DONE, TIER_COLOR, TIER_MODEL, WAITING, colorOf, elapsed, fmtCost, fmtTime, fmtTokens, modelName, tierOfRun } from './model'
import type { Totals } from './model'
import { MAX_DEPTH, ctxOf, isGroupRow, progressOf, stepsOf } from './runs'
import type { Planned } from './runs'
import type { Strings } from './strings'
import { costumeOf, crab, crabCss } from './svg-crabs'

// The whole row is one SVG: the desktop wraps sibling elements onto new lines,
// so title, bar, percent and the crab live in one drawing; only the count and
// the dismiss are Buttons beside it.
export const H = 22
const BAR_H = 16
const CRAB_W = 26
const CELL = 3
const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"

// A run another subagent started sits under it, this many pixels in per level.
const INDENT = 16

const XML_MAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }

export const xml = (s: string): string => s.replace(/[&<>"]/g, c => XML_MAP[c] ?? c)

// Rough advance of system UI text, in em; fast ASCII path for no-JIT runtimes.
const WIDE_CHAR_RE = /[А-ЯЁшщжюМШЩЖЮ]/

const charEm = (ch: string): number => {
  const code = ch.charCodeAt(0)
  if (code < 0x80) {
    if (
      code === 32 ||
      code === 9 ||
      code === 46 ||
      code === 44 ||
      code === 58 ||
      code === 59 ||
      code === 39 ||
      code === 124 ||
      code === 33 ||
      code === 105 ||
      code === 108 ||
      code === 49 ||
      code === 40 ||
      code === 41 ||
      code === 91 ||
      code === 93
    ) {
      return 0.3
    }
    if ((code >= 65 && code <= 90) || code === 109 || code === 119 || code === 64 || code === 37) return 0.72
    return 0.56
  }
  return WIDE_CHAR_RE.test(ch) ? 0.72 : 0.56
}

export const textWidth = (s: string, size: number): number => {
  let w = 0
  for (const ch of s) w += charEm(ch) * size
  return w
}

// Single-pass O(L) truncation to fit `maxW` pixels, with an ellipsis when cut.
export const fitText = (s: string, size: number, maxW: number): string => {
  if (maxW <= 0) return ''
  let total = 0
  for (const ch of s) total += charEm(ch) * size
  if (total <= maxW) return s
  const ellW = 0.56 * size
  const limit = maxW - ellW
  let out = ''
  let w = 0
  for (const ch of s) {
    const cw = charEm(ch) * size
    if (w + cw > limit) break
    out += ch
    w += cw
  }
  return out + '…'
}

// Deterministic noise so the dither does not shimmer between redraws.
const noise = (x: number, y: number): number => {
  const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return s - Math.floor(s)
}

const cacheSet = (map: Map<string, string>, key: string, val: string, limit: number): string => {
  if (map.size >= limit) {
    const first = map.keys().next().value
    if (first !== undefined) map.delete(first)
  }
  map.set(key, val)
  return val
}

const ROW_SVG_CACHE = new Map<string, string>()

export const rowSvg = (f: Flow, W: number, running: number, s: Strings): string => {
  const isWorking = running > 0
  const text = label(f, running, s)
  const cacheKey = `${W}|${f.title}|${f.total}|${f.done}|${f.phase}|${f.isFinished ? 1 : 0}|${running}|${text}`
  const cached = ROW_SVG_CACHE.get(cacheKey)
  if (cached !== undefined) return cached

  // The title takes what it needs, up to 40% of the row; the bar takes the rest.
  const title = fitText(f.title, 13, Math.max(40, Math.min(W * 0.4, W - 46 - CRAB_W - 60 - 28)))
  const BAR_X = Math.round(16 + textWidth(title, 13) + 12)
  const BAR_W = Math.max(36, W - BAR_X - 46 - CRAB_W)
  const color = f.isFinished ? DONE : ACCENT
  const y0 = (H - BAR_H) / 2
  const fillW = Math.round(BAR_W * ratio(f))
  const runW = f.total ? Math.round((BAR_W * Math.min(f.total, f.done + running)) / f.total) : 0
  // Each layer's cells go into four paths, one per twinkle group: four animated
  // elements however wide the bar, where every cell was one before.
  const dots = ['', '', '', '']
  const faint = ['', '', '', '']
  const cell = (x: number, y: number, size: number) => `M${x} ${y}h${size}v${size}h${-size}z`

  // Dithered fill: sparse at the start, dense toward the head.
  const cols = Math.floor(fillW / CELL)
  const rows = Math.floor(BAR_H / CELL)
  for (let c = 0; c < cols; c++) {
    const density = 0.35 + 0.6 * Math.pow(c / Math.max(1, cols), 1.2)
    for (let r = 0; r < rows; r++) {
      if (noise(c, r) < density) dots[Math.floor(noise(r, c) * 4)] += cell(c * CELL + 1, r * CELL + 1, 2)
    }
  }
  // Handed to workers, not yet accepted: a faint second layer.
  for (let c = cols; c < Math.floor(runW / CELL); c++) {
    for (let r = 0; r < rows; r++) {
      if (noise(c + 7, r + 3) < 0.2) faint[Math.floor(noise(r + 5, c) * 4)] += cell(c * CELL + 1, r * CELL + 1, 1.7)
    }
  }

  const ticks: string[] = []
  for (let i = 1; i < f.total; i++) {
    const x = Math.round((BAR_W * i) / f.total)
    if (x > fillW + 4) ticks.push(`<rect x="${x}" y="${BAR_H / 2 - 4}" width="1.5" height="8" rx="0.75"/>`)
  }

  const pillW = Math.min(BAR_W, Math.round(18 + text.length * 6.6))
  const pillX = Math.max(0, Math.min(BAR_W - pillW, fillW - pillW))
  const percent = `${Math.round(ratio(f) * 100)}%`
  const walker = crab(W - CRAB_W + 1, 0, 'other', false, isWorking, 0.8)
  const walking = isWorking ? new Set(['other']) : EMPTY_SET
  const layer = (groups: string[]) => groups.map((d, k) => (d ? `<path class="t${k}" d="${d}"/>` : '')).join('')
  // Pixels twinkle in four out-of-phase groups while runs are at work; otherwise the bar stands still.
  const twinkle =
    isWorking && !f.isFinished
      ? `.t0,.t1,.t2,.t3{animation:tw 2.2s ease-in-out infinite}
.t1{animation-duration:2.8s;animation-delay:-.7s}.t2{animation-duration:1.9s;animation-delay:-1.3s}.t3{animation-duration:3.3s;animation-delay:-.4s}
@keyframes tw{0%,100%{opacity:1}50%{opacity:0.3}}
@media (prefers-reduced-motion: reduce){.t0,.t1,.t2,.t3{animation:none}}`
      : ''

  const out = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>
.t{fill:#1f1f1f}.m{fill:#8a8a8a}.k{fill:#e4e4e2}.tk{fill:#b4b4b0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.m{fill:#9a9a9a}.k{fill:#2c2c2c}.tk{fill:#5a5a5a}}
${twinkle}
</style>
<defs><clipPath id="c"><rect x="0" y="0" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/></clipPath></defs>
<circle cx="5" cy="${H / 2}" r="4" fill="${color}"/>
<text class="t" x="16" y="${H / 2 + 4.5}" font-family="${FONT}" font-size="13" font-weight="500">${xml(title)}</text>
<g transform="translate(${BAR_X},${y0})">
<rect class="k" width="${BAR_W}" height="${BAR_H}" rx="${BAR_H / 2}"/>
<g clip-path="url(#c)">
<g fill="${color}">${layer(dots)}</g>
<g fill="${color}" opacity="0.45">${layer(faint)}</g>
<g class="tk">${ticks.join('')}</g>
</g>
<rect x="${pillX}" width="${pillW}" height="${BAR_H}" rx="${BAR_H / 2}" fill="${color}"/>
<text x="${pillX + pillW / 2}" y="${BAR_H / 2 + 4}" text-anchor="middle" font-family="${FONT}" font-size="11" font-weight="600" fill="#ffffff">${xml(text)}</text>
</g>
<text class="m" x="${W - CRAB_W - 6}" y="${H / 2 + 4.5}" text-anchor="end" font-family="${FONT}" font-size="12.5" font-variant-numeric="tabular-nums">${percent}</text>
${crabCss(walking)}${walker}
</svg>`
  return cacheSet(ROW_SVG_CACHE, cacheKey, out, 16)
}

const EMPTY_SET: ReadonlySet<string> = new Set()

const PANE_CSS = `<style>
.t{fill:#1f1f1f}.s{fill:#6b6b68}.m{fill:#9a9a96}.k{fill:#ecebe8}.ln{stroke:#e4e4e1}.tile{fill:#f4f3f0}
@media (prefers-color-scheme: dark){.t{fill:#ececec}.s{fill:#a8a8a4}.m{fill:#7d7d79}.k{fill:#2c2c2b}.ln{stroke:#333331}.tile{fill:#262625}}
.live{animation:p 1.6s ease-in-out infinite}@keyframes p{50%{opacity:.3}}
@media (prefers-reduced-motion: reduce){.live{animation:none}}
</style>`

const statusMark = (x: number, y: number, status: string, color: string): string => {
  if (status === 'waiting') return `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${WAITING}"/>`
  if (status === 'running') return `<circle class="live" cx="${x}" cy="${y}" r="3.5" fill="${color}"/>`
  if (status === 'done') return `<path d="M${x - 5} ${y}l3.5 3.5 6.5-7" fill="none" stroke="#3B9C5F" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>`
  if (status === 'failed') return `<path d="M${x - 4} ${y - 4}l8 8M${x + 4} ${y - 4}l-8 8" stroke="#D0453F" stroke-width="1.8" stroke-linecap="round"/>`
  return `<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="#9a9a96" stroke-width="1.4"/><path d="M${x} ${y - 2.5}v2.8l1.8 1.2" fill="none" stroke="#9a9a96" stroke-width="1.4" stroke-linecap="round"/>`
}

const svgDoc = (W: number, height: number, body: string, walking: ReadonlySet<string>): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}">${PANE_CSS}${crabCss(walking)}${body}</svg>`

export const headerHeight = (title: string): number => (title ? 72 : 44)

// The pane's own title already says "Agents": the header names the flow, if any.
export const headerSvg = (W: number, title: string, t: Totals, s: Strings): string => {
  const gap = 6
  const tw = (W - gap * 2) / 3
  const top = title ? 28 : 0
  const tile = (i: number, k: string, v: string) =>
    `<rect class="tile" x="${i * (tw + gap)}" y="${top}" width="${tw}" height="40" rx="8"/>
<text class="s" x="${i * (tw + gap) + 9}" y="${top + 16}" font-family="${FONT}" font-size="11">${xml(k)}</text>
<text class="t" x="${i * (tw + gap) + 9}" y="${top + 33}" font-family="${FONT}" font-size="15" font-weight="600" font-variant-numeric="tabular-nums">${xml(v)}</text>`
  return svgDoc(
    W,
    headerHeight(title),
    `${title ? `<text class="t" x="0" y="15" font-family="${FONT}" font-size="14" font-weight="600">${xml(fitText(title, 14, W))}</text>` : ''}
${tile(0, s.cost, '≈' + fmtCost(t.cost))}${tile(1, s.tokens, fmtTokens(t.tokens))}${tile(2, s.time, fmtTime(t.time))}`,
    EMPTY_SET,
  )
}

const AGENT_SVG_CACHE = new Map<string, string>()

export const agentSvg = (
  full: number,
  a: AgentRun,
  at: number,
  s: Strings,
  depth = 0,
  isViewed = false,
  liveStatus?: string,
): string => {
  const isWaiting = a.status === 'running' && liveStatus === 'waiting'
  const isIdle = a.status === 'running' && liveStatus === 'idle'
  const isFinished = a.status !== 'running'
  const cacheKey = isFinished
    ? `${full}|${a.id}|${a.description}|${a.type}|${a.model}|${a.effort ?? ''}|${a.status}|${a.startedAt}|${a.endedAt ?? ''}|${a.contextTokens}|${a.contextMax}|${a.tokens}|${a.costUsd}|${a.round}|${a.stepDone ?? ''}|${a.stepTotal ?? ''}|${a.stepNote ?? ''}|${depth}|${isViewed ? 1 : 0}|${s.pane}`
    : ''
  if (cacheKey) {
    const cached = AGENT_SVG_CACHE.get(cacheKey)
    if (cached !== undefined) return cached
  }

  const ind = Math.min(depth, MAX_DEPTH) * INDENT
  const W = full - ind
  const tier = tierOfRun(a)
  const color = colorOf(tier)
  const ctx = ctxOf(a)
  const textW = W - 42 - 22
  const isGroup = isGroupRow(a)
  const meta = isGroup
    ? [`${a.stepTotal ?? 0} ${s.agentsCount}`]
    : [a.effort ? `${modelName(a.model)} · ${a.effort}` : modelName(a.model)]
  if (a.round > 1) meta.push(`${s.round} ${a.round}`)
  if (a.status === 'failed') meta.push(s.failed)
  else if (isWaiting) meta.push(s.waiting)
  else if (isIdle) meta.push(s.idle)
  // The tier shows in the crab and the color, not in words; a workflow or an agent type
  // of no tier still names its type.
  const lead = isGroup || tier === 'other' ? a.type : ''
  const barW = textW
  const progress = progressOf(a)
  const stats = isGroup
    ? `${fmtTokens(a.tokens)}  ≈${fmtCost(a.costUsd)}  ${fmtTime(elapsed(a, at))}`
    : `ctx ${ctx}% · ${fmtTokens(a.contextTokens)}  ≈${fmtCost(a.costUsd)}  ${fmtTime(elapsed(a, at))}`
  const steps = stepsOf(a, ' · ')
  const stepsW = Math.max(0, barW - textWidth(stats, 11) - 12)
  // Without reported steps the bar falls back to the context, drawn grey.
  const fillW = Math.round(barW * (progress ?? ctx / 100))
  // The run in the main view sits on a tile; a nested one hangs from an elbow.
  const tile = isViewed ? `<rect class="tile" x="-4" y="1" width="${W + 4}" height="63" rx="8"/>` : ''
  const elbow = ind ? `<path class="ln" d="M${ind - 10} 0v24h6" fill="none"/>` : ''
  const costume = costumeOf(a)
  const isWalking = a.status === 'running' && !isIdle
  const walking = isWalking ? new Set([costume]) : EMPTY_SET
  const markState = isWaiting ? 'waiting' : a.status
  const out = svgDoc(
    full,
    66,
    `${elbow}<g transform="translate(${ind},0)">${tile}${crab(0, 14, costume, isIdle, isWalking)}
<text class="t" x="42" y="18" font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(a.description || a.type, 13, textW))}</text>
<text x="42" y="34" font-family="${FONT}" font-size="11">${lead ? `<tspan fill="${color}">${xml(lead)}</tspan>  ` : ''}<tspan class="s">${xml(meta.join('  ·  '))}</tspan></text>
${steps && stepsW > 30 ? `<text class="t" x="42" y="49" font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${xml(fitText(steps, 11, stepsW))}</text>` : ''}
<text class="s" x="${42 + barW}" y="49" text-anchor="end" font-family="${FONT}" font-size="11" font-variant-numeric="tabular-nums">${xml(stats)}</text>
<rect class="k" x="42" y="55" width="${barW}" height="4" rx="2"/><rect${progress === null ? ' class="m"' : ''} x="42" y="55" width="${fillW}" height="4" rx="2"${progress === null ? '' : ` fill="${color}"`}/>
${statusMark(W - 8, 16, markState, color)}
<line class="ln" x1="0" y1="65.5" x2="${W}" y2="65.5"/></g>`,
    walking,
  )
  return cacheKey ? cacheSet(AGENT_SVG_CACHE, cacheKey, out, 64) : out
}

const PLANNED_SVG_CACHE = new Map<string, string>()

export const plannedSvg = (W: number, p: Planned, s: Strings): string => {
  const cacheKey = `${W}|${p.n}|${p.title}|${p.tier}|${p.after.join(',')}|${s.after}`
  const cached = PLANNED_SVG_CACHE.get(cacheKey)
  if (cached !== undefined) return cached

  const tier = p.tier in TIER_COLOR ? p.tier : 'other'
  const color = colorOf(tier)
  const textW = W - 42 - 22
  const meta = [TIER_MODEL[tier] ?? '']
  if (p.after.length) meta.push(`${s.after} ${p.after.join(', ')}`)
  const out = svgDoc(
    W,
    46,
    `${crab(0, 6, tier, true)}
<text class="s" x="42" y="18" font-family="${FONT}" font-size="13" font-weight="600">${xml(fitText(`${p.n}. ${p.title}`, 13, textW))}</text>
<text x="42" y="34" font-family="${FONT}" font-size="11"><tspan class="m">${xml(meta.filter(Boolean).join('  ·  '))}</tspan></text>
${statusMark(W - 8, 16, 'planned', color)}
<line class="ln" x1="0" y1="45.5" x2="${W}" y2="45.5"/>`,
    EMPTY_SET,
  )
  return cacheSet(PLANNED_SVG_CACHE, cacheKey, out, 32)
}

export const compactSvg = (W: number, list: AgentRun[], planned: Planned[], t: Totals): string => {
  const icons = [
    ...list.filter(a => a.status === 'running').map(a => ({ k: costumeOf(a), c: colorOf(tierOfRun(a)), s: 'running', dim: false })),
    ...list.filter(a => a.status !== 'running').map(a => ({ k: costumeOf(a), c: colorOf(tierOfRun(a)), s: a.status, dim: false })),
    ...planned.map(p => ({ k: p.tier in TIER_COLOR ? p.tier : 'other', c: colorOf(p.tier), s: 'planned', dim: true })),
  ]
  const fit = Math.max(1, Math.floor((W - 150) / 36))
  const shown = icons.slice(0, fit)
  const more = icons.length - shown.length
  const walking = new Set<string>()
  const body = shown
    .map((ic, i) => {
      const isRun = ic.s === 'running'
      if (isRun) walking.add(ic.k)
      return crab(i * 36, 0, ic.k, ic.dim, isRun) + (isRun ? `<circle class="live" cx="${i * 36 + 32}" cy="4" r="3" fill="${ic.c}"/>` : '')
    })
    .join('')
  const x = shown.length * 36 + (more ? 4 : 0)
  return svgDoc(
    W,
    32,
    `${body}${more ? `<text class="s" x="${x}" y="21" font-family="${FONT}" font-size="12">+${more}</text>` : ''}
<text class="s" x="${W}" y="21" text-anchor="end" font-family="${FONT}" font-size="12" font-variant-numeric="tabular-nums">≈${fmtCost(t.cost)} · ${fmtTokens(t.tokens)} · ${fmtTime(t.time)}</text>`,
    walking,
  )
}
