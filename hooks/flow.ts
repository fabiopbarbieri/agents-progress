import type { Flow, Phase, PlannedTask } from '../types'
import type { Strings } from './strings'

export const PHASES: readonly Phase[] = ['plan', 'design', 'delegate', 'review', 'close']

// How long a finished flow's band stays before it steps aside by itself.
export const FINISHED_LINGER_MS = 10_000

export type ProgressInput = {
  title?: string
  total?: number
  done?: number
  phase?: Phase
  finished?: boolean
  tasks?: { title?: string; tier?: string; after?: number[] }[]
}

export const STEP_TOOL = 'mcp__agents-progress__step'

// What every subagent's brief gets, so the pane draws the task's own bar instead of
// its context fill. In English, as the tools' own descriptions are.
export const STEP_BRIEF =
  'Report your progress with `mcp__agents-progress__step`: right after reading this brief, call it with `total` ' +
  '(your plan in 3 to 8 steps) and `done: 0`; call it again with the new `done` and a short `note` as each step finishes.'

export const briefed = (prompt: string): string =>
  prompt.includes(STEP_TOOL) ? prompt : `${prompt}\n\n${STEP_BRIEF}`

export const blank = (flowLabel: string): Flow => ({
  title: flowLabel,
  total: 0,
  done: 0,
  phase: 'plan',
  isFinished: false,
  tasks: [],
})

export const isNewFlow = (prev: Flow | null, input: ProgressInput): boolean => {
  if (!prev) return true
  const trimmed = typeof input.title === 'string' ? input.title.trim() : ''
  if (prev.isFinished) {
    // A repeated `finished: true` without a new title or tasks keeps the finished flow intact.
    if (input.finished === true && !trimmed && !input.tasks?.length) return false
    return true
  }
  return Boolean(trimmed && trimmed !== prev.title)
}

export const cleanTasks = (tasks: ProgressInput['tasks']): PlannedTask[] | undefined =>
  tasks
    ?.filter(t => typeof t.title === 'string' && t.title.trim())
    .map(t => ({
      title: (t.title ?? '').trim().slice(0, 200),
      tier: (t.tier ?? '').trim().toLowerCase().slice(0, 32),
      after: (t.after ?? []).filter(n => Number.isInteger(n) && n > 0),
    }))

const finiteInt = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined

export const merge = (prev: Flow | null, input: ProgressInput, flowLabel: string): Flow => {
  // A new title means a new flow: never carry counters over from an earlier one.
  const base = isNewFlow(prev, input) || !prev ? blank(flowLabel) : { ...blank(flowLabel), ...prev }
  const tasks = cleanTasks(input.tasks) ?? base.tasks
  const rawTotal = finiteInt(input.total) ?? (input.tasks ? tasks.length : base.total)
  const total = Math.max(0, rawTotal)
  const rawDone = finiteInt(input.done) ?? base.done
  const done = Math.min(total || Infinity, Math.max(0, rawDone))
  const phase = input.phase && PHASES.includes(input.phase) ? input.phase : base.phase
  const trimmedTitle = typeof input.title === 'string' ? input.title.trim().slice(0, 200) : ''
  return {
    ...base,
    title: trimmedTitle || base.title,
    total,
    done,
    phase: input.finished ? 'close' : phase,
    isFinished: input.finished === true,
    tasks,
  }
}

export const label = (f: Flow, running: number, s: Strings): string => {
  if (f.isFinished) return s.done
  if (f.phase === 'plan') return s.plan
  if (f.phase === 'design') return s.design
  const isReview = f.phase === 'review'
  // Without a plan there is no x/y, only how many run now: "Tarefas em execução: 2".
  if (!f.total) return `${isReview ? s.review : s.busy}: ${running}`
  return `${isReview ? s.review : s.tasks} ${f.done}/${f.total}`
}

export const ratio = (f: Flow): number => (f.isFinished ? 1 : f.total ? f.done / f.total : 0)

export const barText = (f: Flow, width: number): string => {
  const filled = Math.round(width * ratio(f))
  return '█'.repeat(filled) + '░'.repeat(Math.max(0, width - filled))
}

export const flowsEqual = (a: Flow | null, b: Flow | null): boolean => {
  if (a === b) return true
  if (!a || !b) return false
  if (
    a.title !== b.title ||
    a.total !== b.total ||
    a.done !== b.done ||
    a.phase !== b.phase ||
    a.isFinished !== b.isFinished ||
    a.startedAt !== b.startedAt ||
    a.finishedAt !== b.finishedAt ||
    a.tasks.length !== b.tasks.length
  ) {
    return false
  }
  for (let i = 0; i < a.tasks.length; i++) {
    const ta = a.tasks[i]!
    const tb = b.tasks[i]!
    if (ta.title !== tb.title || ta.tier !== tb.tier || ta.after.length !== tb.after.length) return false
    for (let j = 0; j < ta.after.length; j++) if (ta.after[j] !== tb.after[j]) return false
  }
  return true
}
