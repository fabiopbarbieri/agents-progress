import type { AgentRun, AgentStatus, Flow, PlannedTask } from '../types'
import { costOf, elapsed, fmtCost, fmtTime, fmtTokens, modelName, norm, totals, windowOf } from './model'
import type { Usage } from './model'
import type { Strings } from './strings'

// How many runs the session keeps; past it, finished workflow agents go first.
export const MAX_RUNS = 200

// How deep the pane indents a run started by another subagent; deeper ones stay at it.
export const MAX_DEPTH = 3

// The pane draws the latest finished runs; the totals still count every run.
export const FINISHED_SHOWN = 10

export const GROUP_PREFIX = 'wf:'
export const isGroupRow = (a: AgentRun): boolean => a.id.startsWith(GROUP_PREFIX)

export type Planned = PlannedTask & { n: number }
export type Nested = { a: AgentRun; depth: number }
export type Group = { runId: string; rows: AgentRun[] }
export type Units = { runs: AgentRun[]; groups: Map<string, Group> }

export type LiveAgentMeta = {
  status?: string
  costUsd?: number
  contextMax?: number
  label?: string
}

// Runs still at work. The Agent tool answers as soon as a background run starts,
// so only the runs' own status says how many are out.
export const runningOf = (list: AgentRun[]): number => {
  let n = 0
  for (const a of list) if (a.status === 'running') n++
  return n
}

// The runs started since the flow began: earlier runs of the session are not its tasks.
export const runsOf = (f: Flow, list: AgentRun[]): AgentRun[] => {
  const since = f.startedAt ?? 0
  return list.filter(a => a.startedAt >= since)
}

export const plannedOf = (f: Flow | null, list: AgentRun[]): Planned[] => {
  if (!f || f.isFinished) return []
  const started = new Set(runsOf(f, list).map(a => norm(a.description)))
  return (f.tasks ?? []).map((t, i) => ({ ...t, n: i + 1 })).filter(t => !started.has(norm(t.title)))
}

// The task's own progress when the worker reports steps; a finished run is full.
export const progressOf = (a: AgentRun): number | null => {
  if (a.status === 'done') return 1
  if (a.stepTotal) return Math.min(1, (a.stepDone ?? 0) / a.stepTotal)
  return null
}

// The task's own percentage, for a run that reports its steps. A run that answered is
// full, though it may answer before reporting its last step; a failed one keeps its count.
export const stepsOf = (a: AgentRun, sep: string): string => {
  if (!a.stepTotal) return ''
  const done = a.status === 'done' ? a.stepTotal : (a.stepDone ?? 0)
  return `${Math.round((progressOf(a) ?? 0) * 100)}% · ${done}/${a.stepTotal}${a.stepNote ? sep + a.stepNote : ''}`
}

export const ctxOf = (a: AgentRun): number => (a.contextMax ? Math.min(100, Math.round((a.contextTokens / a.contextMax) * 100)) : 0)

// O(N) nesting: each run followed by the runs it started, a level deeper, when they
// share its section; one whose parent is drawn elsewhere, or not at all, starts a tree of its own.
export const nest = (rows: AgentRun[]): Nested[] => {
  if (rows.length === 0) return []
  const ids = new Set<string>()
  const children = new Map<string, AgentRun[]>()
  for (const a of rows) {
    if (a.agentId) ids.add(a.agentId)
    if (a.parentId) {
      let bucket = children.get(a.parentId)
      if (!bucket) children.set(a.parentId, (bucket = []))
      bucket.push(a)
    }
  }
  const out: Nested[] = []
  const seen = new Set<AgentRun>()
  const walk = (a: AgentRun, depth: number): void => {
    if (seen.has(a)) return
    seen.add(a)
    out.push({ a, depth })
    const kids = a.agentId ? children.get(a.agentId) : undefined
    if (kids) for (const c of kids) walk(c, depth + 1)
  }
  for (const a of rows) if (!a.parentId || !ids.has(a.parentId)) walk(a, 0)
  for (const a of rows) walk(a, 0)
  return out
}

// The workflow run a row belongs to: its own, else the one of the run that started it.
export const runIdOf = (list: AgentRun[]): Map<AgentRun, string> => {
  const byId = new Map<string, AgentRun>()
  for (const a of list) if (a.agentId) byId.set(a.agentId, a)
  const out = new Map<AgentRun, string>()
  const find = (a: AgentRun, hops: number): string | undefined => {
    const cached = out.get(a)
    if (cached !== undefined) return cached
    if (a.workflow) return a.workflow.runId
    const parent = a.parentId ? byId.get(a.parentId) : undefined
    return parent && hops < MAX_RUNS ? find(parent, hops + 1) : undefined
  }
  for (const a of list) {
    const runId = find(a, 0)
    if (runId !== undefined) out.set(a, runId)
  }
  return out
}

// Keeps at most MAX_RUNS: evicts finished workflow agents (including their nested children)
// first, then finished non-workflow runs, preserving still-running runs whenever possible.
export const prune = (list: AgentRun[]): AgentRun[] => {
  let extra = list.length - MAX_RUNS
  if (extra <= 0) return list
  const wfOf = runIdOf(list)
  const drop = new Set<AgentRun>()
  for (const a of list) {
    if (extra <= 0) break
    if (a.status !== 'running' && wfOf.has(a)) {
      drop.add(a)
      extra--
    }
  }
  if (extra > 0) {
    for (const a of list) {
      if (extra <= 0) break
      if (a.status !== 'running' && !drop.has(a)) {
        drop.add(a)
        extra--
      }
    }
  }
  if (extra > 0) {
    for (const a of list) {
      if (extra <= 0) break
      if (!drop.has(a)) {
        drop.add(a)
        extra--
      }
    }
  }
  return list.filter(a => !drop.has(a))
}

const EFFORT_RANK: Record<string, number> = { low: 1, medium: 2, high: 3, xhigh: 4, max: 5 }

// One row standing for a workflow run: its agents' sums, and how many of them succeeded
// as its steps, so the bar and the percentage read as they do for a reporting run.
export const standIn = (g: Group, name: string, s: Strings): AgentRun => {
  let tokens = 0
  let costUsd = 0
  let steps = 0
  let running = 0
  let done = 0
  let failed = 0
  let startedAt = Infinity
  let endedAt = -Infinity
  let effort: string | undefined
  let bestRank = 0
  for (const a of g.rows) {
    tokens += a.tokens
    costUsd += a.costUsd
    steps += a.steps
    if (a.status === 'running') running++
    else if (a.status === 'done') done++
    else failed++
    if (a.startedAt < startedAt) startedAt = a.startedAt
    const end = a.endedAt ?? a.startedAt
    if (end > endedAt) endedAt = end
    if (a.effort) {
      const rank = EFFORT_RANK[a.effort] ?? 1
      if (rank > bestRank) {
        bestRank = rank
        effort = a.effort
      }
    }
  }
  const status: AgentStatus = running ? 'running' : failed ? 'failed' : 'done'
  return {
    id: GROUP_PREFIX + g.runId,
    type: 'workflow',
    description: name || `workflow ${g.runId.replace(/^wf_/, '').slice(0, 8)}`,
    model: g.rows[0]?.model ?? '',
    ...(effort ? { effort } : {}),
    status,
    startedAt: Number.isFinite(startedAt) ? startedAt : 0,
    ...(running ? {} : { endedAt: Number.isFinite(endedAt) ? endedAt : 0 }),
    contextTokens: 0,
    contextMax: 0,
    tokens,
    costUsd,
    steps,
    round: 1,
    stepDone: done,
    stepTotal: g.rows.length,
    ...(running ? { stepNote: `${running} ${s.isRunning}` } : {}),
  }
}

// The session's runs as the pane and the band count them, in start order: each run
// on its own, and each workflow run once, where its first agent started.
export const unitsOf = (list: AgentRun[], names: Record<string, string>, s: Strings): Units => {
  const of = runIdOf(list)
  const groups = new Map<string, Group>()
  const order: (AgentRun | Group)[] = []
  for (const a of list) {
    const runId = of.get(a)
    if (runId === undefined) {
      order.push(a)
      continue
    }
    let g = groups.get(runId)
    if (!g) {
      g = { runId, rows: [] }
      groups.set(runId, g)
      order.push(g)
    }
    g.rows.push(a)
  }
  const byRow = new Map<string, Group>()
  const runs = order.map(u => {
    if (!('runId' in u)) return u
    const row = standIn(u, names[u.runId] ?? '', s)
    byRow.set(row.id, u)
    return row
  })
  return { runs, groups: byRow }
}

// The rows a section draws: each run with the runs it started beneath it, and each
// workflow run as one row, its agents a level deeper when it is open.
export const layout = (runs: AgentRun[], groups: Map<string, Group>, open: ReadonlySet<string>): Nested[] => {
  const trees = new Map<AgentRun, Nested[]>()
  let tree: Nested[] = []
  for (const n of nest(runs.filter(a => !groups.has(a.id)))) {
    if (n.depth === 0) trees.set(n.a, (tree = []))
    tree.push(n)
  }
  return runs.flatMap(a => {
    const g = groups.get(a.id)
    if (!g) return trees.get(a) ?? []
    const head = { a, depth: 0 }
    return open.has(g.runId) ? [head, ...nest(g.rows).map(n => ({ a: n.a, depth: n.depth + 1 }))] : [head]
  })
}

// --- Targeted immutable updaters: return the exact input reference when nothing changed.

export const applyStep = (
  list: AgentRun[],
  agentId: string,
  input: { done?: unknown; total?: unknown; note?: unknown },
): AgentRun[] => {
  const idx = list.findIndex(a => a.agentId === agentId)
  if (idx === -1) return list
  const a = list[idx]!
  const rawTotal = typeof input.total === 'number' && Number.isFinite(input.total) ? Math.round(input.total) : (a.stepTotal ?? 0)
  const total = Math.max(0, rawTotal)
  const rawDone = typeof input.done === 'number' && Number.isFinite(input.done) ? Math.round(input.done) : (a.stepDone ?? 0)
  const done = Math.max(0, rawDone)
  const clampedDone = total ? Math.min(total, done) : done
  const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 160) : undefined
  if (a.stepTotal === total && a.stepDone === clampedDone && a.stepNote === note) return list
  const next = list.slice()
  next[idx] = { ...a, stepTotal: total, stepDone: clampedDone, stepNote: note }
  return next
}

export const applyTurnStart = (list: AgentRun[], agentId: string): AgentRun[] => {
  const idx = list.findIndex(a => a.agentId === agentId)
  if (idx === -1) return list
  const a = list[idx]!
  if (a.status === 'running' && a.endedAt === undefined) return list
  const next = list.slice()
  next[idx] = { ...a, status: 'running', endedAt: undefined }
  return next
}

export const applyTurnStep = (
  list: AgentRun[],
  agentId: string,
  model: string,
  effort: string | undefined,
  usage: Usage,
): AgentRun[] => {
  const idx = list.findIndex(a => a.agentId === agentId)
  if (idx === -1) return list
  const a = list[idx]!
  const stepTokens =
    (usage.input_tokens || 0) +
    (usage.output_tokens || 0) +
    (usage.cache_read_input_tokens || 0) +
    (usage.cache_creation_input_tokens || 0)
  const next = list.slice()
  next[idx] = {
    ...a,
    model,
    effort: effort ?? a.effort,
    status: 'running',
    endedAt: undefined,
    contextTokens: stepTokens,
    contextMax: windowOf(model),
    tokens: a.tokens + stepTokens,
    costUsd: a.costUsd + costOf(model, usage),
    steps: a.steps + 1,
  }
  return next
}

export const applyTurnComplete = (
  list: AgentRun[],
  agentId: string,
  reason: string | undefined,
  at: number,
  usage?: Usage & { model?: string },
): AgentRun[] => {
  const idx = list.findIndex(a => a.agentId === agentId)
  if (idx === -1) return list
  const a = list[idx]!
  const status: AgentStatus = reason === 'answer' ? 'done' : 'failed'
  const fallback = a.steps === 0 && usage
  const model = fallback && usage.model ? usage.model : a.model
  const sumTokens = fallback
    ? (usage.input_tokens || 0) +
      (usage.output_tokens || 0) +
      (usage.cache_read_input_tokens || 0) +
      (usage.cache_creation_input_tokens || 0)
    : a.tokens
  const costUsd = fallback ? costOf(model, usage) : a.costUsd
  const contextTokens = fallback ? sumTokens : a.contextTokens
  const contextMax = fallback ? windowOf(model) : a.contextMax
  if (
    a.status === status &&
    a.endedAt === at &&
    a.model === model &&
    a.tokens === sumTokens &&
    a.costUsd === costUsd &&
    a.contextTokens === contextTokens &&
    a.contextMax === contextMax
  ) {
    return list
  }
  const next = list.slice()
  next[idx] = {
    ...a,
    status,
    endedAt: at,
    model,
    tokens: sumTokens,
    costUsd,
    contextTokens,
    contextMax,
  }
  return next
}

// Reconciles a run finished/stopped via agent.report if turn.complete did not run.
export const applyAgentReport = (
  list: AgentRun[],
  agentId: string,
  reportStatus: 'completed' | 'failed' | 'stopped',
  at: number,
): AgentRun[] => {
  const idx = list.findIndex(a => a.agentId === agentId)
  if (idx === -1) return list
  const a = list[idx]!
  if (a.status !== 'running') return list
  const status: AgentStatus = reportStatus === 'completed' ? 'done' : 'failed'
  const next = list.slice()
  next[idx] = { ...a, status, endedAt: a.endedAt ?? at }
  return next
}

// Applies authoritative cost, context window size, and terminal status from $.agent.list() when available.
export const applyLiveOverrides = (list: AgentRun[], live: ReadonlyMap<string, LiveAgentMeta>, at: number): AgentRun[] => {
  if (live.size === 0 || list.length === 0) return list
  let next: AgentRun[] | null = null
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!
    const meta = a.agentId ? live.get(a.agentId) : undefined
    if (!meta) continue
    const costUsd = meta.costUsd !== undefined && meta.costUsd > 0 ? meta.costUsd : a.costUsd
    const contextMax = meta.contextMax !== undefined && meta.contextMax > 0 ? meta.contextMax : a.contextMax
    let status = a.status
    let endedAt = a.endedAt
    if (a.status === 'running' && (meta.status === 'failed' || meta.status === 'killed')) {
      status = 'failed'
      endedAt = endedAt ?? at
    }
    if (costUsd === a.costUsd && contextMax === a.contextMax && status === a.status && endedAt === a.endedAt) continue
    if (!next) next = list.slice()
    next[i] = { ...a, costUsd, contextMax, status, endedAt }
  }
  return next ?? list
}

export const formatSummary = (
  f: Flow | null,
  list: AgentRun[],
  names: Record<string, string>,
  at: number,
  s: Strings,
): string => {
  const { runs } = unitsOf(list, names, s)
  const t = totals(list, at)
  const lines: string[] = []
  const heading = f && !f.isFinished ? `${s.pane}: ${f.title}` : s.pane
  lines.push(`${heading} — ≈${fmtCost(t.cost)} · ${fmtTokens(t.tokens)} ${s.tokensWord} · ${fmtTime(t.time)}`)
  for (const a of runs) {
    const mark = a.status === 'done' ? '✓' : a.status === 'failed' ? '✗' : '●'
    const model = isGroupRow(a) ? `workflow (${a.stepTotal ?? 0})` : a.effort ? `${modelName(a.model)} ${a.effort}` : modelName(a.model)
    const steps = stepsOf(a, ' · ')
    lines.push(
      `- ${mark} ${a.description || a.type} [${model}]${steps ? ` (${steps})` : ''} — ≈${fmtCost(a.costUsd)} · ${fmtTokens(a.tokens)} · ${fmtTime(elapsed(a, at))}`,
    )
  }
  return lines.join('\n')
}
