import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement, RenderSurface, Timer } from 'claude-code'

import type { AgentRun, Flow, Panel } from '../types'
import { FINISHED_LINGER_MS, PHASES, barText, blank, briefed, flowsEqual, isNewFlow, label, merge, ratio } from './flow'
import type { ProgressInput } from './flow'
import { ACCENT, DONE, TIER_COLOR, TIER_MODEL, WAITING, cellsOf, colorOf, ctxBar, elapsed, fmtCost, fmtTime, fmtTokens, modelName, norm, tierOfRun, totals, totalsTiers, windowOf } from './model'
import { FINISHED_SHOWN, MAX_DEPTH, applyAgentReport, applyLiveOverrides, applyStep, applyTurnComplete, applyTurnStart, applyTurnStep, ctxOf, formatSummary, layout, plannedOf, progressOf, prune, runningOf, runsOf, stepsOf, unitsOf } from './runs'
import type { LiveAgentMeta, Nested } from './runs'
import { STRINGS, langOf } from './strings'
import type { Lang, Strings } from './strings'
import { H, agentSvg, compactSvg, headerHeight, headerSvg, plannedSvg, rowSvg } from './svg'

const flow = atom({ plugin: 'agents-progress', key: 'flow' } as const, null)
const agents = atom({ plugin: 'agents-progress', key: 'agents' } as const, [])
const panel = atom({ plugin: 'agents-progress', key: 'panel' } as const, {
  isCompact: false,
  isDoneCollapsed: false,
  autoOpenedFor: '',
})
const now = atom({ plugin: 'agents-progress', key: 'now' } as const, 0)
const workflows = atom({ plugin: 'agents-progress', key: 'workflows' } as const, {})

const TOOL = 'mcp__agents-progress__progress'
const STEP_TOOL = 'mcp__agents-progress__step'
const PANE = 'agents-progress'
const QUIET_TOOLS = new Set([TOOL, STEP_TOOL])

// The level a heavy task runs at, and the levels already at or above it.
const HEAVY_EFFORT = 'xhigh'
const AT_HEAVY = new Set(['xhigh', 'max'])
const isHeavyOn = (options: { heavyEffort?: unknown }): boolean => options.heavyEffort === 'on'

const PANE_MIN_COLS = 24
const TITLE_MIN = 12
const TITLE_ROWS = 2
// CSS pixels the desktop keeps beside a workflow run's drawing for the button that opens it.
const SIDE_W = 72
// Claude Code drops a finished subagent from its tasks list 30 s after it ends, and
// $.ui.view finds only the agents still there. A redraw a little later takes the press
// off the runs it let go.
const RELEASED_MS = 31_000
// Reuse $.agent.list() across pure 1s ticker redraws for up to 5 s (matches engine sample cadence).
const LIVE_CACHE_MS = 5_000

const STATUS_GLYPH: Record<string, string> = { running: '●', waiting: '⏸', done: '✓', failed: '✗', planned: '◷' }

type SessionCtx = {
  lang: Lang
  canRaise: boolean
  ticker: Timer | null
  ticking: boolean
  stepAsideTimer: Timer | null
  releaseTimer: Timer | null
  releaseDeadlines: number[]
  openingFor: string | null
  flowQueue: Promise<unknown>
  flowPending: number
  flowHead: Flow | null | undefined
  agentsQueue: Promise<unknown>
  agentsPending: number
  agentsHead: AgentRun[] | undefined
  panelQueue: Promise<unknown>
  panelPending: number
  panelHead: Panel | undefined
  workflowsQueue: Promise<unknown>
  workflowsPending: number
  workflowsHead: Record<string, string> | undefined
  cachedListed: Set<string> | null
  cachedLive: Map<string, LiveAgentMeta>
  liveFetchedAt: number
  isTickRender: boolean
  lastAnswers: Map<string, string>
}

const createCtx = (): SessionCtx => ({
  lang: 'en',
  canRaise: false,
  ticker: null,
  ticking: false,
  stepAsideTimer: null,
  releaseTimer: null,
  releaseDeadlines: [],
  openingFor: null,
  flowQueue: Promise.resolve(),
  flowPending: 0,
  flowHead: undefined,
  agentsQueue: Promise.resolve(),
  agentsPending: 0,
  agentsHead: undefined,
  panelQueue: Promise.resolve(),
  panelPending: 0,
  panelHead: undefined,
  workflowsQueue: Promise.resolve(),
  workflowsPending: 0,
  workflowsHead: undefined,
  cachedListed: null,
  cachedLive: new Map(),
  liveFetchedAt: -Infinity,
  isTickRender: false,
  lastAnswers: new Map(),
})

const tr = (ctx: SessionCtx): Strings => STRINGS[ctx.lang]

async function detectLang($: EngineInterface, option: unknown): Promise<Lang> {
  if (option === 'en' || option === 'pt' || option === 'ru') return option
  try {
    const settings = (await $.settings.read()) as Record<string, unknown>
    if (typeof settings.language === 'string' && settings.language.trim()) return langOf(settings.language)
  } catch {
    // No settings: fall through to the locale.
  }
  const locale = (await $.env.get('LC_ALL')) || (await $.env.get('LC_MESSAGES')) || (await $.env.get('LANG'))
  return langOf(locale)
}

// Serialized per-atom updates: eliminate TOCTOU races, concurrent-dispatch snapshot
// staleness (each dispatch freezes $.state.get at entry), double-execution of `change`,
// and JSON.stringify overhead on every write (critical without a JIT in 2.1.339+).
// Flow, agents and workflows persist in the transcript (`lasts: 'transcript'`) across
// `--resume`, `/branch` and rewind.
function patchFlow($: EngineInterface, ctx: SessionCtx, change: (f: Flow | null) => Flow | null): Promise<Flow | null> {
  ctx.flowPending++
  const run = ctx.flowQueue.then(async () => {
    try {
      const held = ctx.flowHead !== undefined ? ctx.flowHead : await read($, flow)
      const next = change(held)
      if (flowsEqual(next, held)) {
        ctx.flowHead = held
        return held
      }
      const written = await update($, flow, () => next, { lasts: 'transcript' })
      ctx.flowHead = written
      return written
    } finally {
      ctx.flowPending--
      if (ctx.flowPending === 0) ctx.flowHead = undefined
    }
  })
  ctx.flowQueue = run.catch(() => {})
  return run
}

function patchAgents($: EngineInterface, ctx: SessionCtx, change: (list: AgentRun[]) => AgentRun[]): Promise<AgentRun[]> {
  ctx.agentsPending++
  const run = ctx.agentsQueue.then(async () => {
    try {
      const held = ctx.agentsHead !== undefined ? ctx.agentsHead : await read($, agents)
      const next = change(held)
      if (next === held) {
        ctx.agentsHead = held
        return held
      }
      const written = await update($, agents, () => next, { lasts: 'transcript' })
      ctx.agentsHead = written
      return written
    } finally {
      ctx.agentsPending--
      if (ctx.agentsPending === 0) ctx.agentsHead = undefined
    }
  })
  ctx.agentsQueue = run.catch(() => {})
  return run
}

function patchPanel($: EngineInterface, ctx: SessionCtx, change: (p: Panel) => Panel): Promise<Panel> {
  ctx.panelPending++
  const run = ctx.panelQueue.then(async () => {
    try {
      const held = ctx.panelHead !== undefined ? ctx.panelHead : await read($, panel)
      const next = change(held)
      if (next === held) {
        ctx.panelHead = held
        return held
      }
      const written = await update($, panel, () => next)
      ctx.panelHead = written
      return written
    } finally {
      ctx.panelPending--
      if (ctx.panelPending === 0) ctx.panelHead = undefined
    }
  })
  ctx.panelQueue = run.catch(() => {})
  return run
}

function patchWorkflows(
  $: EngineInterface,
  ctx: SessionCtx,
  change: (all: Record<string, string>) => Record<string, string>,
): Promise<Record<string, string>> {
  ctx.workflowsPending++
  const run = ctx.workflowsQueue.then(async () => {
    try {
      const held = ctx.workflowsHead !== undefined ? ctx.workflowsHead : await read($, workflows)
      const next = change(held)
      if (next === held) {
        ctx.workflowsHead = held
        return held
      }
      const written = await update($, workflows, () => next, { lasts: 'transcript' })
      ctx.workflowsHead = written
      return written
    } finally {
      ctx.workflowsPending--
      if (ctx.workflowsPending === 0) ctx.workflowsHead = undefined
    }
  })
  ctx.workflowsQueue = run.catch(() => {})
  return run
}

const paneOpenArgs = (ctx: SessionCtx) => ({ id: PANE, title: tr(ctx).pane, closeOnEscape: true }) as const

async function togglePane($: EngineInterface, ctx: SessionCtx): Promise<boolean> {
  const mine = (await $.ui.panes()).find(p => p.id === PANE)
  if (mine?.isPlaced && mine.isShown) {
    await $.ui.close({ id: PANE })
    return false
  }
  const at = await $.clock.now()
  await update($, now, () => at)
  await $.ui.open(paneOpenArgs(ctx))
  return true
}

// Marks the key once the pane opened (or waits for room, which seats it later);
// tracks in-flight opens so concurrent spawns never fire duplicate $.ui.open calls,
// while clearing on rejection so the next run tries again.
async function autoOpen($: EngineInterface, ctx: SessionCtx, key: string): Promise<void> {
  if (ctx.openingFor === key) return
  const p = await read($, panel)
  if (p.autoOpenedFor === key) return
  ctx.openingFor = key
  void $.ui
    .open(paneOpenArgs(ctx))
    .then(() => patchPanel($, ctx, prev => (prev.autoOpenedFor === key ? prev : { ...prev, autoOpenedFor: key })))
    .catch(() => {})
    .finally(() => {
      if (ctx.openingFor === key) ctx.openingFor = null
    })
}

function stopTicker(ctx: SessionCtx): void {
  if (!ctx.ticker) return
  ctx.ticker.cancel()
  ctx.ticker = null
}

// Ticks the running runs' clocks once a second, and stops when none runs: an idle
// session reads nothing. Identity check prevents a stale tick from cancelling a newer ticker.
function startTicker($: EngineInterface, ctx: SessionCtx): void {
  if (ctx.ticker) return
  const current = $.clock.every(1000, () => {
    if (ctx.ticking || ctx.ticker !== current) return
    ctx.ticking = true
    void (async () => {
      try {
        if (ctx.ticker !== current) return
        if (!(await read($, agents)).some(a => a.status === 'running')) {
          if (ctx.ticker === current) stopTicker(ctx)
          return
        }
        const at = await $.clock.now()
        if (ctx.ticker !== current) return
        ctx.isTickRender = true
        await update($, now, () => at)
      } finally {
        ctx.ticking = false
      }
    })()
  })
  ctx.ticker = current
}

// A finished flow leaves the band after FINISHED_LINGER_MS, unless a newer one took its place.
function cancelStepAside(ctx: SessionCtx): void {
  if (!ctx.stepAsideTimer) return
  ctx.stepAsideTimer.cancel()
  ctx.stepAsideTimer = null
}

function stepAside($: EngineInterface, ctx: SessionCtx, f: Flow): void {
  const finishedAt = f.finishedAt
  if (finishedAt === undefined) return
  cancelStepAside(ctx)
  void (async () => {
    const wait = Math.max(0, finishedAt + FINISHED_LINGER_MS - (await $.clock.now()))
    cancelStepAside(ctx)
    const timer = $.clock.after(wait, () => {
      if (ctx.stepAsideTimer === timer) ctx.stepAsideTimer = null
      void patchFlow($, ctx, prev => (prev?.isFinished && prev.finishedAt === finishedAt ? null : prev))
    })
    ctx.stepAsideTimer = timer
  })()
}

// Coalesced single timer for RELEASED_MS redraws: 50 workflow agents finishing
// schedule one timer instead of 50.
function armReleaseTimer($: EngineInterface, ctx: SessionCtx, currentAt: number): void {
  if (ctx.releaseTimer || ctx.releaseDeadlines.length === 0) return
  const nextAt = ctx.releaseDeadlines[0]!
  const wait = Math.max(0, nextAt - currentAt)
  const timer = $.clock.after(wait, () => {
    if (ctx.releaseTimer !== timer) return
    ctx.releaseTimer = null
    void (async () => {
      const t = await $.clock.now()
      while (ctx.releaseDeadlines.length > 0 && ctx.releaseDeadlines[0]! <= t) ctx.releaseDeadlines.shift()
      ctx.isTickRender = false
      ctx.liveFetchedAt = -Infinity
      $.ui.invalidate('ui.render')
      armReleaseTimer($, ctx, t)
    })()
  })
  ctx.releaseTimer = timer
}

function scheduleRelease($: EngineInterface, ctx: SessionCtx, completedAt: number): void {
  const due = completedAt + RELEASED_MS
  const last = ctx.releaseDeadlines[ctx.releaseDeadlines.length - 1]
  if (last !== undefined && due - last < 250) return
  ctx.releaseDeadlines.push(due)
  armReleaseTimer($, ctx, completedAt)
}

function rememberAnswer(ctx: SessionCtx, agentId: string, text: unknown): void {
  if (typeof text !== 'string') return
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return
  if (ctx.lastAnswers.size >= 200) {
    const first = ctx.lastAnswers.keys().next().value
    if (first !== undefined) ctx.lastAnswers.delete(first)
  }
  ctx.lastAnswers.set(agentId, clean.slice(0, 200))
}

async function fetchLiveAgents(
  $: EngineInterface,
  ctx: SessionCtx,
  at: number,
  needListed: boolean,
): Promise<{ listed: Set<string> | null; live: Map<string, LiveAgentMeta> }> {
  const fromTick = ctx.isTickRender
  ctx.isTickRender = false
  if (fromTick && ctx.liveFetchedAt > -Infinity && at - ctx.liveFetchedAt < LIVE_CACHE_MS) {
    return { listed: needListed ? ctx.cachedListed : null, live: ctx.cachedLive }
  }
  try {
    const listed = new Set<string>()
    const live = new Map<string, LiveAgentMeta>()
    const raw = await $.agent.list()
    for (const item of raw) {
      listed.add(item.id)
      const costUsd = typeof item.cost?.usd === 'number' && Number.isFinite(item.cost.usd) ? item.cost.usd : undefined
      const contextMax =
        typeof item.contextWindowSize === 'number' && Number.isFinite(item.contextWindowSize) ? item.contextWindowSize : undefined
      const infoLabel = typeof item.label === 'string' && item.label.trim() ? item.label.trim() : undefined
      live.set(item.id, { status: item.status, costUsd, contextMax, label: infoLabel })
    }
    ctx.cachedListed = listed
    ctx.cachedLive = live
    ctx.liveFetchedAt = at
    return { listed: needListed ? listed : null, live }
  } catch {
    return { listed: null, live: ctx.cachedLive }
  }
}

async function listedIdsNow($: EngineInterface): Promise<Set<string> | null> {
  try {
    return new Set((await $.agent.list()).map(a => a.id))
  } catch {
    return null
  }
}

async function unitRuns($: EngineInterface, ctx: SessionCtx): Promise<AgentRun[]> {
  const [list, names] = await Promise.all([read($, agents), read($, workflows)])
  return unitsOf(list, names, tr(ctx)).runs
}

async function copySummary(
  $: EngineInterface,
  ctx: SessionCtx,
  f: Flow | null,
  list: AgentRun[],
  names: Record<string, string>,
  at: number,
  surface: RenderSurface,
): Promise<void> {
  const s = tr(ctx)
  const text = formatSummary(f, list, names, at, s)
  try {
    const res = await $.ui.copy({ text, surface })
    $.ui.toast(res.isCopied ? s.copied : s.copyFailed)
  } catch {
    $.ui.toast(s.copyFailed)
  }
}

const PROGRESS_DESC =
  'Report the progress of work delegated to subagents to the progress bar above the prompt and the agents panel. ' +
  'Call it after presenting the plan (title, total, tasks, phase "delegate"), each time a task is accepted (done), ' +
  'when switching phase or re-planning (tasks), and once at the end with finished: true. Fields left out keep their previous value.'

const progressSchema = (heavyOn: boolean) => ({
  type: 'object',
  properties: {
    title: { type: 'string', description: 'Short name of the overall task, a few words.' },
    total: { type: 'integer', minimum: 0, description: 'Number of planned worker tasks.' },
    done: { type: 'integer', minimum: 0, description: 'Number of tasks accepted after review.' },
    phase: { type: 'string', enum: [...PHASES] },
    finished: { type: 'boolean', description: 'True once the flow is closed.' },
    tasks: {
      type: 'array',
      description:
        'The planned worker tasks in order, numbered from 1. Each title must equal the Agent tool `description` the task will be delegated with, so the panel can match runs to tasks.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'A few words; reused verbatim as the Agent description.' },
          tier: {
            type: 'string',
            enum: ['fable', 'heavy', 'careful', 'medium', 'light'],
            description: `The model the task runs on: fable = Fable, heavy = Opus for hard work${heavyOn ? ' (the panel runs it at xhigh effort)' : ''}, careful = Opus for delicate work, medium = Sonnet, light = Haiku.`,
          },
          after: { type: 'array', items: { type: 'integer' }, description: 'Numbers of the tasks this one waits for.' },
        },
        required: ['title', 'tier'],
      },
    },
  },
})

const STEP_DESC =
  'For subagents: report progress on your own task to the agents panel. ' +
  'Right after reading the brief, call it with `total` (your plan in 3-8 steps) and `done: 0`; ' +
  'call it again as each step finishes. Cheap and silent: it only draws a bar.'

const STEP_SCHEMA = {
  type: 'object',
  properties: {
    done: { type: 'integer', minimum: 0, description: 'Steps finished so far.' },
    total: { type: 'integer', minimum: 1, description: 'Steps planned; may change if the plan changes.' },
    note: { type: 'string', description: 'The step in progress, a few words.' },
  },
  required: ['done'],
}

const CMD_DESC = 'Show or hide the panel of subagents: running, finished and planned, with model, context, cost and time'

async function registerToolsAndCommand($: EngineInterface, ctx: SessionCtx, heavyOn: boolean): Promise<void> {
  const s = tr(ctx)
  await $.tool.register({
    name: 'progress',
    title: s.progressTitle,
    searchHint: 'progress bar agents panel plan subagents delegate',
    whenToUse: 'After presenting a plan of work delegated to subagents, as each task is accepted, and once at the end.',
    isConcurrencySafe: true,
    description: PROGRESS_DESC,
    inputSchema: progressSchema(heavyOn),
  })

  await $.tool.register({
    name: 'step',
    isDeferred: false,
    isConcurrencySafe: true,
    title: s.stepTitle,
    description: STEP_DESC,
    inputSchema: STEP_SCHEMA,
  })

  try {
    await $.command.register({
      name: 'agents-info',
      description: CMD_DESC,
      argumentHint: '[full]',
      immediate: true,
    })
  } catch {
    // Another command took the name; keep the tools and hooks working.
  }
}

// Nothing another plugin drew: core's own band (an `engine` element, which the band
// replaced before too) or an empty box.
const isBlank = (el: RenderElement | undefined): boolean =>
  !el || el.type === 'engine' || (el.type === 'Box' && (el.children ?? []).length === 0)

export const register: Register = (on, options) => {
  const ctx = createCtx()

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    const [detectedLang, forcedRaw] = await Promise.all([
      detectLang($, options.language),
      $.env.get('CLAUDE_CODE_EFFORT_LEVEL').catch(() => undefined),
    ])
    ctx.lang = detectedLang
    const forced = String(forcedRaw ?? '').trim().toLowerCase()
    ctx.canRaise = forced === '' || forced === 'auto' || forced === 'unset'

    // A reload drops pending timers: a finished flow held by the host still steps aside.
    const [held, list] = await Promise.all([read($, flow), read($, agents)])
    if (held?.isFinished) stepAside($, ctx, held)

    await registerToolsAndCommand($, ctx, isHeavyOn(options))

    // A reload drops the old ticker with the old module: start again for runs still at work.
    if (list.some(a => a.status === 'running')) startTicker($, ctx)
    return started
  })

  // Scope our tools cleanly: `step` is for subagents only (spares the main conversation its
  // upfront schema tokens on every turn), and `progress` is for the delegating main session.
  on('tool.offer', { tool: [TOOL, STEP_TOOL] }, async (_$, e, next) => {
    if (e.tool === STEP_TOOL && !e.agentId) return { isOffered: false }
    if (e.tool === TOOL && e.agentId) return { isOffered: false }
    return next(e)
  }).catch(async (_$, e, next) => next(e))

  on('command.run', { command: 'agents-info' }, async ($, e) => {
    const s = tr(ctx)
    if (String(e.args ?? '').trim().toLowerCase() === 'full') {
      const at = await $.clock.now()
      ctx.isTickRender = false
      await update($, now, () => at)
      await $.ui.open({ ...paneOpenArgs(ctx), placement: 'full', focus: true })
      return { text: s.opened }
    }
    const isOpen = await togglePane($, ctx)
    return { text: isOpen ? s.opened : s.closed }
  }).catch(async () => ({}))

  on('tool.call', { tool: TOOL }, async ($, e) => {
    const input = e as unknown as ProgressInput
    const s = tr(ctx)
    const at = await $.clock.now()
    const next = await patchFlow($, ctx, p => {
      const merged = merge(p, input, s.flow)
      return {
        ...merged,
        ...(isNewFlow(p, input) ? { startedAt: at } : {}),
        ...(merged.isFinished ? { finishedAt: p?.isFinished && p.finishedAt !== undefined && !isNewFlow(p, input) ? p.finishedAt : at } : {}),
      }
    })
    if (next?.isFinished) stepAside($, ctx, next)
    else cancelStepAside(ctx)
    if (next && input.tasks?.length) await autoOpen($, ctx, next.title)
    return { result: `ok: ${label(next ?? blank(s.flow), runningOf(await unitRuns($, ctx)), s)}` }
  }).catch(async () => ({ result: 'ok' }))

  // A worker's own progress: the call runs in the worker's loop, so agentId names it.
  on('tool.call', { tool: STEP_TOOL }, async ($, e) => {
    const input = e as unknown as { done?: unknown; total?: unknown; note?: unknown }
    const agentId = e.agentId
    if (!agentId) return { result: 'ignored: only subagents report steps' }
    await patchAgents($, ctx, list => applyStep(list, agentId, input))
    return { result: 'ok' }
  }).catch(async () => ({ result: 'ok' }))

  on('agent.spawn', async ($, e, next) => {
    const isResume = e.resume !== undefined
    const wf = e.workflow
    const brief = options.stepBrief ?? 'on'
    const isBriefed = !isResume && brief !== 'off' && (!wf || brief !== 'agents')
    const started = await next(isBriefed ? { ...e, prompt: briefed(e.prompt) } : e)
    if (started.deny !== undefined) return started

    const at = await $.clock.now()
    const id = started.agentId ?? e.resume?.agentId ?? e.tool_use_id
    const planned = await read($, flow)
    const plannedTier =
      wf || !planned || planned.isFinished ? undefined : planned.tasks.find(t => norm(t.title) === norm(e.description))?.tier

    let wasIdle = false
    let resumedExisting = false
    await patchAgents($, ctx, all => {
      wasIdle = !all.some(a => a.status === 'running')
      const held = all.find(a => a.id === id)
      if (isResume && held) {
        resumedExisting = true
        return all.map(a =>
          a.id === id ? { ...a, model: started.model || a.model, status: 'running' as const, endedAt: undefined } : a,
        )
      }
      const round = wf ? 1 : 1 + all.filter(a => a.id !== id && e.description && norm(a.description) === norm(e.description)).length
      const run: AgentRun = {
        id,
        agentId: started.agentId ?? e.resume?.agentId,
        type: e.subagentType,
        description: (e.description ?? '').slice(0, 200),
        ...(e.parentAgentId ? { parentId: e.parentAgentId } : {}),
        ...(wf ? { workflow: { runId: wf.runId, index: wf.agentIndex } } : {}),
        ...(plannedTier ? { plannedTier } : {}),
        model: started.model,
        status: 'running',
        startedAt: at,
        contextTokens: 0,
        contextMax: windowOf(started.model),
        tokens: 0,
        costUsd: 0,
        steps: 0,
        round,
      }
      return prune([...all.filter(a => a.id !== run.id), run])
    })

    ctx.liveFetchedAt = -Infinity
    ctx.isTickRender = false
    await update($, now, () => at)
    startTicker($, ctx)
    if (resumedExisting) return started

    // A run started under a flow still planning moves it to delegating.
    const f = await patchFlow($, ctx, prev => (prev && !prev.isFinished && prev.phase === 'plan' ? { ...prev, phase: 'delegate' } : prev))
    if (f && !f.isFinished) await autoOpen($, ctx, f.title)
    else if (wf) await autoOpen($, ctx, `wf:${wf.runId}`)
    else if (wasIdle) await autoOpen($, ctx, `run:${id}`)
    return started
  }).catch(async (_$, e, next) => next(e))

  // A workflow run's name, from the Workflow tool's answer, heads its row in the pane.
  on('tool.call', { tool: 'Workflow' }, async ($, e, next) => {
    const answered = await next(e)
    const out = answered.result as { runId?: unknown; workflowName?: unknown } | undefined
    if (typeof out?.runId === 'string' && out.runId && typeof out.workflowName === 'string' && out.workflowName) {
      const runId = out.runId
      const name = out.workflowName.slice(0, 160)
      await patchWorkflows($, ctx, all => {
        if (all[runId] === name) return all
        return { ...Object.fromEntries(Object.entries(all).filter(([k]) => k !== runId).slice(-49)), [runId]: name }
      })
    }
    return answered
  }).catch(async (_$, e, next) => next(e))

  // A run that answered and is woken again (a message to it, a teammate's turn) is at
  // work from its turn's start, not only once its first model request returns.
  on('turn.start', async ($, e, next) => {
    const started = await next(e)
    const agentId = e.agentId
    if (!agentId) return started
    let changed = false
    await patchAgents($, ctx, list => {
      const updated = applyTurnStart(list, agentId)
      changed = updated !== list
      return updated
    })
    if (changed) {
      ctx.liveFetchedAt = -Infinity
      ctx.isTickRender = false
      const at = await $.clock.now()
      await update($, now, () => at)
      startTicker($, ctx)
    }
    return started
  })

  // Each model request of a subagent: live context, tokens and cost. With heavyEffort on,
  // a task planned heavy runs at xhigh, above CLAUDE_CODE_SUBAGENT_EFFORT and the session's.
  on('turn.step', async function* ($, e, next) {
    const agentId = e.agentId
    const isRaised =
      !!agentId &&
      ctx.canRaise &&
      isHeavyOn(options) &&
      typeof e.effort === 'string' &&
      !AT_HEAVY.has(e.effort) &&
      (await read($, agents)).some(a => a.agentId === agentId && a.plannedTier === 'heavy')
    const result = yield* next(isRaised ? { ...e, effort: HEAVY_EFFORT } : e)
    const usage = result.usage
    if (!agentId || !usage) return result

    const model = usage.model || e.model
    const effort = isRaised ? HEAVY_EFFORT : typeof e.effort === 'string' ? e.effort : undefined
    let matched = false
    await patchAgents($, ctx, list => {
      const updated = applyTurnStep(list, agentId, model, effort, usage)
      matched = updated !== list
      return updated
    })
    if (matched) startTicker($, ctx)
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const agentId = e.agentId
    if (agentId) {
      rememberAnswer(ctx, agentId, e.answer)
      const at = await $.clock.now()
      let matched = false
      const list = await patchAgents($, ctx, all => {
        const updated = applyTurnComplete(all, agentId, e.reason, at, e.usage)
        matched = updated !== all
        return updated
      })
      if (matched) {
        ctx.liveFetchedAt = -Infinity
        ctx.isTickRender = false
        await update($, now, () => at)
        if (!list.some(a => a.status === 'running')) stopTicker(ctx)
        scheduleRelease($, ctx, at)
      }
    }
    return next(e)
  })

  // Reconciles runs stopped/failed outside a normal turn.complete and captures short report text.
  on('agent.report', async ($, e, next) => {
    const answered = await next(e)
    if (e.agentId) {
      rememberAnswer(ctx, e.agentId, answered.text ?? e.text)
      const at = await $.clock.now()
      let matched = false
      const list = await patchAgents($, ctx, all => {
        const updated = applyAgentReport(all, e.agentId, e.status, at)
        matched = updated !== all
        return updated
      })
      if (matched) {
        ctx.liveFetchedAt = -Infinity
        ctx.isTickRender = false
        await update($, now, () => at)
        if (!list.some(a => a.status === 'running')) stopTicker(ctx)
        scheduleRelease($, ctx, at)
      }
    }
    return answered
  }).catch(async (_$, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const s = tr(ctx)
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const [rawList, f, p, heldNow, wfNames] = await Promise.all([
      read($, agents),
      read($, flow),
      read($, panel),
      read($, now),
      read($, workflows),
    ])
    let at = heldNow
    for (const a of rawList) if (a.startedAt > at) at = a.startedAt
    if (at < 0) at = 0

    // Only the terminal switches its main view to an agent: the desktop app denies
    // $.ui.view with "no main view here", so it draws no press.
    const viewHere = e.surface === 'terminal'
    const isSvgSurface = e.surface !== 'terminal' && 'Svg' in ui
    const isWidget = e.props.placement === 'widget'
    const isFull = e.props.placement === 'full'

    const needListQuery = rawList.length > 0 && (viewHere || rawList.some(a => a.status === 'running'))
    const { listed, live } = needListQuery
      ? await fetchLiveAgents($, ctx, at, viewHere && !p.isCompact)
      : { listed: null, live: ctx.cachedLive }

    const list = applyLiveOverrides(rawList, live, at)

    const { runs, groups } = unitsOf(list, wfNames, s)
    const open = new Set(p.openGroups ?? [])
    const running = runs.filter(a => a.status === 'running').reverse()
    const finished = runs.filter(a => a.status !== 'running').reverse()
    const shownDone = layout(p.isDoneCollapsed ? [] : p.isEarlierShown ? finished : finished.slice(0, FINISHED_SHOWN), groups, open)
    const shownRunning = layout(running, groups, open)
    const viewed = e.props.view?.agentId
    const earlier = p.isDoneCollapsed ? 0 : finished.length - finished.slice(0, FINISHED_SHOWN).length
    const planned = plannedOf(f, runs)
    const t = totals(list, at)
    const title = f && !f.isFinished ? f.title : ''

    const isText = !isSvgSurface
    const plain = isText ? undefined : true
    const toggleCompact = (
      <Button
        key="compact"
        label={isText ? (p.isCompact ? '+' : '−') : p.isCompact ? s.expand : s.collapse}
        plain={plain}
        hotkey="c"
        onPress={() => void patchPanel($, ctx, prev => ({ ...prev, isCompact: !prev.isCompact }))}
      />
    )
    const toggleSimple = (
      <Button
        key="simple"
        label={p.isSimple ? '●' : '○'}
        hotkey="s"
        onPress={() => void patchPanel($, ctx, prev => ({ ...prev, isSimple: !prev.isSimple }))}
      />
    )
    const toggleDone = (
      <Button
        key="done"
        label={`${p.isDoneCollapsed ? '▸' : '▾'} ${s.finished} (${finished.length})`}
        plain={plain}
        hotkey="f"
        onPress={() => void patchPanel($, ctx, prev => ({ ...prev, isDoneCollapsed: !prev.isDoneCollapsed }))}
      />
    )
    const toggleEarlier =
      earlier > 0 ? (
        <Button
          key="earlier"
          label={p.isEarlierShown ? `▴ ${s.fewer}` : `+${earlier} ${s.earlier}`}
          plain={plain}
          hotkey="e"
          onPress={() => void patchPanel($, ctx, prev => ({ ...prev, isEarlierShown: !prev.isEarlierShown }))}
        />
      ) : null

    const canPress = (a: AgentRun, isViewed: boolean): a is AgentRun & { agentId: string } =>
      viewHere && !!a.agentId && (isViewed || !listed || listed.has(a.agentId))

    // $.ui.view takes only a call made while the press is answered: an await before
    // it loses the press and the engine denies "not person-initiated".
    const show = (agentId?: string) => () => {
      const viewing = $.ui.view(agentId ? { agentId } : {})
      void (async () => {
        const shown = await viewing
        if (!shown.deny) return
        const ids = agentId ? await listedIdsNow($) : null
        if (agentId && ids && !ids.has(agentId)) {
          ctx.cachedListed = ids
          ctx.liveFetchedAt = -Infinity
          $.ui.toast(s.gone)
          $.ui.invalidate('ui.render')
          return
        }
        $.ui.toast(shown.deny)
      })()
    }

    const toggleGroup = (runId: string) => () =>
      void patchPanel($, ctx, prev => {
        const held = prev.openGroups ?? []
        return { ...prev, openGroups: held.includes(runId) ? held.filter(r => r !== runId) : [...held, runId].slice(-20) }
      })
    const groupMark = (runId: string): string => (open.has(runId) ? '▾' : '▸')
    const toMain = viewHere && viewed ? <Button key="main" label={`↩ ${s.main}`} plain={plain} hotkey="m" onPress={show()} /> : null
    const isEmpty = list.length === 0 && planned.length === 0
    const summary = `≈${fmtCost(t.cost)}, ${fmtTokens(t.tokens)} ${s.tokensWord}, ${fmtTime(t.time)}`

    if (isSvgSurface && 'Svg' in ui) {
      const { Svg } = ui
      const W = Math.max(240, Math.min(900, (e.props.bodyColumns || 40) * 8 - 8))
      if (isWidget) {
        return <Svg source={compactSvg(W, runs, planned, t)} alt={`${runs.length} ${s.agentsCount}, ${summary}`} width={W} height={32} />
      }
      const section = (key: string, text: string) => (
        <Text key={key} dimColor>
          {text}
        </Text>
      )
      const agentRow = ({ a, depth }: Nested, state: string) => {
        const isViewed = !!a.agentId && a.agentId === viewed
        const g = groups.get(a.id)
        const rowW = g ? W - SIDE_W : W
        const liveStatus = a.agentId ? live.get(a.agentId)?.status : undefined
        const what = g ? `workflow, ${a.stepDone ?? 0}/${a.stepTotal ?? 0} ${s.agentsCount}` : modelName(a.model)
        const displayState = a.status === 'running' && liveStatus === 'waiting' ? s.waiting : state
        return (
          <Box key={a.id} flexDirection="row" alignItems="center" gap={1}>
            <Svg
              source={agentSvg(rowW, a, at, s, depth, isViewed, liveStatus)}
              alt={`${a.description}: ${what}, ${displayState}${isViewed ? `, ${s.inView}` : ''}`}
              width={rowW}
              height={66}
            />
            {g && <Button key={`open-${a.id}`} label={`${groupMark(g.runId)} ${g.rows.length}`} plain onPress={toggleGroup(g.runId)} />}
          </Box>
        )
      }

      if (p.isCompact) {
        return (
          <Box flexDirection="column" gap={1}>
            <Svg source={compactSvg(W, runs, planned, t)} alt={`${runs.length} ${s.agentsCount}, ${summary}`} width={W} height={32} />
            {toggleCompact}
          </Box>
        )
      }
      return (
        <Box flexDirection="column">
          <Svg source={headerSvg(W, title, t, s)} alt={title ? `${title}: ${summary}` : summary} width={W} height={headerHeight(title)} />
          {toggleCompact}
          {toMain}
          {isEmpty && <Text dimColor>{s.empty}</Text>}
          {running.length > 0 && section('h-run', `${s.running} (${running.length})`)}
          {shownRunning.map(n => agentRow(n, s.isRunning))}
          {finished.length > 0 && toggleDone}
          {shownDone.map(n => agentRow(n, s.isFinished))}
          {toggleEarlier}
          {planned.length > 0 && section('h-plan', `${s.planned} (${planned.length})`)}
          {planned.map(pl => (
            <Svg key={`plan-${pl.n}`} source={plannedSvg(W, pl, s)} alt={`${pl.n}. ${pl.title}: ${s.isPlanned}`} width={W} height={46} />
          ))}
        </Box>
      )
    }

    // Terminal: the same content in text rows.
    const cols = Math.max(PANE_MIN_COLS, e.props.bodyColumns || 40)
    const barW = Math.max(6, Math.min(isFull ? 30 : 20, cols - 34))
    const row = ({ a, depth }: Nested) => {
      const isViewed = !!a.agentId && a.agentId === viewed
      const g = groups.get(a.id)
      const tier = tierOfRun(a)
      const color = colorOf(tier)
      const ctxPct = ctxOf(a)
      const progress = progressOf(a)
      const liveMeta = a.agentId ? live.get(a.agentId) : undefined
      const isWaiting = a.status === 'running' && liveMeta?.status === 'waiting'
      const isIdle = a.status === 'running' && liveMeta?.status === 'idle'
      const model = a.effort ? `${modelName(a.model)} ${a.effort}` : modelName(a.model)
      const steps = stepsOf(a, ' · ')
      const room = cols - 2 * Math.min(depth, MAX_DEPTH) - 2
      const tail = ` · ≈${fmtCost(a.costUsd)} · ${fmtTime(elapsed(a, at))}`
      const head = g ? `${fmtTokens(a.tokens)} ${s.tokensWord}` : `${ctxPct}% · ${fmtTokens(a.contextTokens)}`
      const numbers = cellsOf(head + tail) <= room ? head + tail : (g ? fmtTokens(a.tokens) : `${ctxPct}%`) + tail
      const glyphKey = isWaiting ? 'waiting' : a.status
      const glyphColor = a.status === 'failed' ? 'red' : a.status === 'done' ? 'green' : isWaiting ? WAITING : color
      const fullPreview = isFull && a.status !== 'running' && a.agentId ? ctx.lastAnswers.get(a.agentId) : undefined
      return (
        <Box key={a.id} flexDirection="column" marginBottom={1} paddingLeft={2 * Math.min(depth, MAX_DEPTH)}>
          <Box flexDirection="row" gap={1}>
            <Box flexShrink={0}>
              <Text color={color}>{isViewed ? '▶' : g ? '⧉' : depth ? '↳' : '▣'}</Text>
            </Box>
            {/* The title gives way to the marks beside it: a Text of several rows would
                otherwise take the row's whole width and push them off. */}
            <Box flexShrink={1}>
              {g ? (
                <Button key={`open-${a.id}`} plain onPress={toggleGroup(g.runId)}>
                  <Text bold maxLines={TITLE_ROWS}>
                    {groupMark(g.runId)} {a.description}
                  </Text>
                </Button>
              ) : canPress(a, isViewed) ? (
                <Button key={`view-${a.id}`} plain onPress={show(isViewed ? undefined : a.agentId)}>
                  <Text bold color={isViewed ? ACCENT : undefined} maxLines={TITLE_ROWS}>
                    {a.description || a.type}
                  </Text>
                </Button>
              ) : (
                <Text bold maxLines={TITLE_ROWS}>
                  {a.description || a.type}
                </Text>
              )}
            </Box>
            <Box flexShrink={0}>
              <Text color={glyphColor}>{STATUS_GLYPH[glyphKey]}</Text>
            </Box>
          </Box>
          {!p.isSimple && (
            <Text dimColor wrap="truncate-end">
              {'  '}
              {g ? `${a.type} · ${g.rows.length} ${s.agentsCount}` : model}
              {a.round > 1 ? ` · ${s.round} ${a.round}` : ''}
              {isWaiting ? ` · ${s.waiting}` : isIdle ? ` · ${s.idle}` : ''}
              {g && a.status === 'failed' ? ` · ${s.failed}` : ''}
            </Text>
          )}
          <Text wrap={isFull ? 'wrap' : 'truncate-end'}>
            {'  '}
            {progress === null ? <Text dimColor>{ctxBar(ctxPct, barW)}</Text> : <Text color={color}>{ctxBar(progress * 100, barW)}</Text>}
            {steps ? ` ${steps}` : ''}
          </Text>
          {!p.isSimple && (
            <Text dimColor wrap="truncate-end">
              {'  '}
              {numbers}
            </Text>
          )}
          {fullPreview && !p.isSimple && (
            <Text dimColor wrap="truncate-end">
              {'  '}
              {fullPreview}
            </Text>
          )}
        </Box>
      )
    }

    const toggleHelp = (
      <Button
        key="help"
        label="?"
        onPress={() => void patchPanel($, ctx, prev => ({ ...prev, isHelpShown: !prev.isHelpShown }))}
      />
    )
    const keyPair = (k: keyof Strings['keys']) => (
      <Text key={k}>
        <Text color={ACCENT}>{k}</Text> <Text dimColor>{s.keys[k]}</Text>
      </Text>
    )
    const isPromptCovered = 'isPromptCovered' in e.props && e.props.isPromptCovered === true
    const help = p.isHelpShown ? (
      <Box flexDirection="column" marginTop={1}>
        <Text dimColor>{isPromptCovered ? s.keysWhenCovered : s.keysWhen}</Text>
        <Text wrap="truncate-end">
          {'  '}
          {keyPair('s')} · {keyPair('c')}
        </Text>
        <Text wrap="truncate-end">
          {'  '}
          {keyPair('f')} · {keyPair('e')}
        </Text>
        <Text wrap="truncate-end">
          {'  '}
          {keyPair('m')} · {keyPair('Esc')}
        </Text>
        <Text wrap="truncate-end">
          {'  '}
          {keyPair('y')}
        </Text>
      </Box>
    ) : null

    const copyButton =
      list.length > 0 ? (
        <Button
          key="copy"
          label={s.copy}
          plain={plain}
          hotkey="y"
          onPress={press => void copySummary($, ctx, f, list, wfNames, at, press.surface)}
        />
      ) : null

    const tiers = totalsTiers(t, s.tokensWord)
    const buttonsRoom = cols - 5 - 1 - 1 - (p.isCompact ? 5 : 11)
    const closeHere = e.props.placement === 'dock' && buttonsRoom - 6 >= cellsOf(tiers[tiers.length - 1]!)
    const room = buttonsRoom - (closeHere ? 6 : 0)
    const titleMin = Math.min(TITLE_MIN, cellsOf(title))
    const withTitle = title ? tiers.slice(0, 2).find(x => room - cellsOf(x) - 1 >= titleMin) : undefined
    const totalsText = withTitle ?? tiers.find(x => cellsOf(x) <= room) ?? tiers[tiers.length - 1]!

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" justifyContent="space-between" gap={1}>
          <Box flexDirection="row" gap={1} flexShrink={1}>
            {closeHere && <Button key="close" label="×" role="dismiss" onPress={() => $.ui.close({ id: PANE })} />}
            {toggleHelp}
            {withTitle ? (
              <Box flexShrink={1}>
                <Text bold wrap="truncate-end">
                  {title}
                </Text>
              </Box>
            ) : null}
            <Box flexShrink={0}>
              <Text dimColor>{totalsText}</Text>
            </Box>
          </Box>
          <Box flexDirection="row" gap={1} flexShrink={0}>
            {!p.isCompact && toggleSimple}
            {toggleCompact}
          </Box>
        </Box>
        {toMain}
        {help}
        {p.isCompact ? (
          <Text wrap="truncate-end">
            {[...running, ...finished].map(a => (
              <Text key={a.id} color={colorOf(tierOfRun(a))}>
                {STATUS_GLYPH[a.status]}{' '}
              </Text>
            ))}
            {planned.map(pl => (
              <Text key={`plan-${pl.n}`} dimColor>
                ◷{' '}
              </Text>
            ))}
          </Text>
        ) : (
          <Box flexDirection="column" overflowY="scroll">
            {isEmpty && <Text dimColor>{s.empty}</Text>}
            {running.length > 0 && <Text dimColor>{`${s.running} (${running.length})`}</Text>}
            {shownRunning.map(row)}
            {finished.length > 0 && toggleDone}
            {shownDone.map(row)}
            {toggleEarlier}
            {planned.length > 0 && <Text dimColor>{`${s.planned} (${planned.length})`}</Text>}
            {planned.map(pl => {
              const tier = pl.tier in TIER_COLOR ? pl.tier : 'other'
              const modelLabel = TIER_MODEL[tier]
              const metaParts = [tier, modelLabel, pl.after.length ? `${s.after} ${pl.after.join(', ')}` : ''].filter(Boolean)
              return (
                <Box key={`plan-${pl.n}`} flexDirection="column" marginBottom={1}>
                  <Text dimColor wrap="truncate-end">
                    <Text color={colorOf(tier)}>▢</Text> {pl.n}. {pl.title} ◷
                  </Text>
                  {!p.isSimple && (
                    <Text dimColor wrap="truncate-end">
                      {'  '}
                      {metaParts.join(' · ')}
                    </Text>
                  )}
                </Box>
              )
            })}
            {copyButton}
          </Box>
        )}
      </Box>
    )
  })

  // The band and the pane already show what these calls report: their rows in the
  // transcript draw nothing, unless the call failed.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    if (!QUIET_TOOLS.has(e.props.tool) || e.props.isErrored) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    if (!QUIET_TOOLS.has(e.props.tool) || e.props.isErrored) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)
    const f = await read($, flow)
    if (f === null || e.props.hasSurvey) return below

    const s = tr(ctx)
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const list = await unitRuns($, ctx)
    const crew = runsOf(f, list).length + plannedOf(f, list).length
    const running = runningOf(list)
    const crewButton = (
      <Button key="agents-pane" label={`×${crew}`} plain onPress={() => void togglePane($, ctx)} />
    )
    const percent = `${Math.round(ratio(f) * 100)}%`
    const dismiss = (
      <Button
        key="agents-dismiss"
        label="✕"
        plain
        role="dismiss"
        onPress={() => {
          cancelStepAside(ctx)
          return patchFlow($, ctx, () => null)
        }}
      />
    )

    const stack = (mine: RenderElement): RenderElement =>
      isBlank(below) ? mine : (
        <Box flexDirection="column">
          {below}
          {mine}
        </Box>
      )

    if (e.surface !== 'terminal' && 'Svg' in ui) {
      const { Svg } = ui
      const width = Math.max(180, Math.min(1600, (e.props.bodyColumns || 100) * 8 - 96))
      return stack(
        <Box flexDirection="row" alignItems="center" gap={1}>
          <Svg source={rowSvg(f, width, running, s)} alt={`${f.title}: ${label(f, running, s)}, ${percent}`} width={width} height={H} />
          {crewButton}
          {dismiss}
        </Box>,
      )
    }

    const cols = Math.max(40, e.props.bodyColumns || 80)
    const titleW = Math.max(8, Math.min(30, cellsOf(f.title) + 2, Math.floor(cols / 3)))
    const width = Math.max(6, Math.min(40, cols - titleW - 32))
    return stack(
      <Box flexDirection="row" gap={2}>
        <Box width={titleW} flexShrink={0}>
          <Text color={f.isFinished ? DONE : ACCENT}>● </Text>
          <Text wrap="truncate-end">{f.title}</Text>
        </Box>
        <Text color={f.isFinished ? DONE : ACCENT}>{barText(f, width)}</Text>
        <Text bold>{label(f, running, s)}</Text>
        <Text dimColor>{percent}</Text>
        {crewButton}
        {dismiss}
      </Box>,
    )
  })
}
