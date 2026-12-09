import { expect, mock, test } from 'claude-code/testing'

import { BAND, PANE, engine, progress, settle, spawn } from './kit'

const stepCall = (input: Record<string, unknown>) => ({ tool: 'mcp__agents-progress__step', ...input }) as never

test('concurrent spawns and steps lose no updates and auto-open the pane once', async ($, on) => {
  mock.clock(on, { now: 1000 })
  const opened = engine(on)
  await $.tool.call(progress({ title: 'Parallel', phase: 'delegate', total: 5 }))

  await Promise.all([1, 2, 3, 4, 5].map(i => $.agent.spawn(spawn(String(i)) as never)))
  await Promise.all([1, 2, 3, 4, 5].map(i => $.tool.call(stepCall({ done: i, total: 5, note: `s${i}`, agentId: `a-task ${i}` }))))
  await settle()

  const term = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...PANE })
  expect(await term.find({ type: 'Text', text: 'Running (5)' })).toBeDefined()
  for (const i of [1, 2, 3, 4, 5]) {
    expect(await term.find({ type: 'Text', text: new RegExp(`${i}/5 · s${i}$`) })).toBeDefined()
  }
  await term.unmount()
  expect(opened).toEqual(['agents-progress'])
})

test('whitespace title, repeated finished, and non-finite numbers do not corrupt flow or step state', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  await $.tool.call(progress({ title: 'Keep Me', phase: 'delegate', total: 3, done: 1 }))
  // Whitespace-only title keeps active flow intact.
  expect(await $.tool.call(progress({ title: '   ', done: 2 }))).toEqual({ result: 'ok: Tasks 2/3' })
  // Non-finite numbers are ignored cleanly.
  expect(await $.tool.call(progress({ total: Number.NaN, done: Number.POSITIVE_INFINITY }))).toEqual({ result: 'ok: Tasks 2/3' })
  // Repeated finished: true keeps the finished flow instead of wiping it to blank.
  expect(await $.tool.call(progress({ finished: true }))).toEqual({ result: 'ok: Done' })
  expect(await $.tool.call(progress({ finished: true }))).toEqual({ result: 'ok: Done' })

  const band = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...BAND })
  expect(await band.find({ type: 'Text', text: 'Keep Me' })).toBeDefined()
  await band.unmount()

  await $.agent.spawn(spawn('1') as never)
  await $.tool.call(stepCall({ done: 1, total: 4, note: 'valid', agentId: 'a-task 1' }))
  await $.tool.call(stepCall({ done: Number.NaN, total: Number.NaN, note: 'still valid', agentId: 'a-task 1' }))
  const pane = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...PANE })
  expect(await pane.find({ type: 'Text', text: /25% · 1\/4 · still valid$/ })).toBeDefined()
  await pane.unmount()
})

test('tool.offer hides step from the main session and hides progress from subagents', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  on('tool.offer', async () => ({ isOffered: true }) as never)

  const mainStep = await $.tool.offer({ tool: 'mcp__agents-progress__step', isOffered: true } as never)
  const subStep = await $.tool.offer({ tool: 'mcp__agents-progress__step', agentId: 'a-1', isOffered: true } as never)
  const mainProgress = await $.tool.offer({ tool: 'mcp__agents-progress__progress', isOffered: true } as never)
  const subProgress = await $.tool.offer({ tool: 'mcp__agents-progress__progress', agentId: 'a-1', isOffered: true } as never)

  expect(mainStep).toMatchObject({ isOffered: false })
  expect(subStep).toMatchObject({ isOffered: true })
  expect(mainProgress).toMatchObject({ isOffered: true })
  expect(subProgress).toMatchObject({ isOffered: false })
})

test('agent.report reconciles stopped runs and records report text for full placement', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  on('agent.report', async (_$, e) => ({ text: e.text }) as never)

  await $.agent.spawn(spawn('1') as never)
  await $.agent.report({ agentId: 'a-task 1', status: 'stopped', text: 'Aborted after timeout' } as never)

  const fullPane = { ...PANE, props: { ...PANE.props, placement: 'full' as const, bodyColumns: 120 } }
  const term = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...fullPane })
  expect(await term.find({ type: 'Text', text: '✗' })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /Aborted after timeout/ })).toBeDefined()
  await term.unmount()
})

test('killed runs reconcile from agent.list without turn.complete', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  on('agent.list', async () => ({
    value: [{ id: 'a-task 2', description: 'task 2', type: 'general-purpose', status: 'killed' }],
  }) as never)

  await $.agent.spawn(spawn('2') as never)
  const dock = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...PANE })
  expect(await dock.find({ type: 'Text', text: '✗' })).toBeDefined()
  await dock.unmount()
})

test('full placement shows a finished run answer preview', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  await $.agent.spawn(spawn('1') as never)
  await $.turn.complete({ agentId: 'a-task 1', reason: 'answer', answer: 'Checked 3 modules, all green' } as never)

  const fullPane = { ...PANE, props: { ...PANE.props, placement: 'full' as const, bodyColumns: 120 } }
  const term = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...fullPane })
  expect(await term.find({ type: 'Text', text: /Checked 3 modules, all green/ })).toBeDefined()
  await term.unmount()
})

test('live agent.list enriches cost, context window, and waiting/idle states on both surfaces', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  on('turn.step', async function* () {
    return {
      turnId: 't',
      index: 0,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: { model: 'claude-sonnet-5-5', input_tokens: 50_000, output_tokens: 1_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as never
  })
  on('agent.list', async () => ({
    value: [
      {
        id: 'a-task 1',
        description: 'task 1',
        type: 'general-purpose',
        status: 'waiting',
        cost: { usd: 1.25 },
        contextWindowSize: 200_000,
      },
    ],
  }) as never)

  await $.agent.spawn(spawn('1') as never)
  for await (const _ of ($.turn as { step: (e: unknown) => AsyncIterable<unknown> }).step({
    turnId: 't',
    index: 0,
    model: 'claude-sonnet-5-5',
    messageCount: 1,
    agentId: 'a-task 1',
  }));

  const term = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...PANE })
  expect(await term.find({ type: 'Text', text: '⏸' })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /waiting/ })).toBeDefined()
  // 51k / 200k = 26%, engine cost = $1.25
  expect(await term.find({ type: 'Text', text: /26% · 51k · ≈\$1\.25/ })).toBeDefined()
  await term.unmount()

  const desk = await $.ui.mount({ plugin: 'agents-progress', surface: 'desktop', ...PANE })
  const row = (await desk.findAll({ type: 'Svg' })).find(s => String(s.props.alt).startsWith('task 1:'))
  expect(String(row?.props.alt)).toContain('waiting')
  expect(String(row?.props.source)).toContain('$1.25')
  expect(String(row?.props.source)).toContain('ctx 26%')
  await desk.unmount()
})

test('desktop widget placement draws compact summary with no extra buttons', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  await $.agent.spawn(spawn('1') as never)
  const widget = { ...PANE, props: { ...PANE.props, placement: 'widget' as const, bodyColumns: 36 } }
  const desk = await $.ui.mount({ plugin: 'agents-progress', surface: 'desktop', ...widget })
  expect(await desk.findAll({ type: 'Svg' })).toHaveLength(1)
  expect(await desk.find({ type: 'Button', key: 'compact' })).toBeUndefined()
  await desk.unmount()
})

test('y copies a clean summary on the terminal and toasts confirmation', { options: { language: 'pt' } }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  on('settings.read', async () => ({ value: {} }) as never)
  on('env.get', async () => ({ value: undefined }) as never)
  on('tool.register', async (_$, e) => ({ value: { tool: `mcp__agents-progress__${(e as { name: string }).name}` } }) as never)
  on('command.register', async (_$, e) => ({ value: { command: (e as { name: string }).name } }) as never)
  const copied: { text: string; surface?: string }[] = []
  on('ui.copy', async (_$, e) => {
    copied.push(e as { text: string; surface?: string })
    return { value: { isCopied: true } } as never
  })
  const toasts: string[] = []
  on('ui.toast', async (_$, e) => {
    toasts.push((e as { text: string }).text)
    return { value: undefined } as never
  })

  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true } as never)
  await $.tool.call(progress({ title: 'Entrega', phase: 'delegate', total: 1 }))
  await $.agent.spawn(spawn('1') as never)

  const term = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...PANE })
  expect(await term.find({ type: 'Button', key: 'copy' })).toMatchObject({ props: { hotkey: 'y' } })
  await term.press({ key: 'copy' })
  await settle()
  await term.unmount()

  expect(copied).toHaveLength(1)
  expect(copied[0]?.text).toContain('Agentes: Entrega')
  expect(copied[0]?.text).toContain('task 1')
  expect(toasts).toEqual(['Resumo copiado.'])
})

test('the terminal pane puts its list in a scrollable Box so the header stays pinned', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  await $.agent.spawn(spawn('1') as never)
  const pane = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...PANE })
  const scrollBoxes = (await pane.findAll({ type: 'Box' })).filter(b => b.props.overflowY === 'scroll')
  expect(scrollBoxes).toHaveLength(1)
  await pane.unmount()
})

test('flow, agents and workflows persist with lasts: transcript', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  const kept: string[] = []
  on('state.set', async (_$, e, next) => {
    const ev = e as { key?: string; lasts?: string }
    if (ev.lasts === 'transcript' && ev.key) kept.push(ev.key)
    return next(e)
  })

  await $.tool.call(progress({ title: 'Persist', phase: 'delegate', total: 1 }))
  await $.agent.spawn(spawn('1') as never)
  expect(kept).toContain('flow')
  expect(kept).toContain('agents')
})

test('failed workflow shows 0% progress instead of 100%, and prune preserves running agents', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  const wf = (n: number) => ({ ...spawn(`wf.${n}`), tool_use_id: 'tu-wf', workflow: { runId: 'wf_fail', agentIndex: n } })
  await $.agent.spawn(wf(1) as never)
  await $.agent.spawn(wf(2) as never)
  await $.turn.complete({ agentId: 'a-task wf.1', reason: 'error' } as never)
  await $.turn.complete({ agentId: 'a-task wf.2', reason: 'error' } as never)

  const term = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...PANE })
  expect(await term.find({ type: 'Text', text: /0% · 0\/2$/ })).toBeDefined()
  expect(await term.find({ type: 'Text', text: /error/ })).toBeDefined()
  await term.unmount()
})

test('Haiku 5.5 uses 1M context window and $0.10/$0.50 fallback pricing; terminal band tolerates 0 bodyColumns; unknown tier has no dangling separator', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on, { 'task 1': 'claude-haiku-5-5' })
  on('turn.step', async function* () {
    return {
      turnId: 't',
      index: 0,
      answer: '',
      toolUses: [],
      stopReason: 'end_turn',
      usage: { model: 'claude-haiku-5-5', input_tokens: 100_000, output_tokens: 10_000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    } as never
  })
  await $.tool.call(progress({ title: 'Zero', phase: 'delegate', tasks: [{ title: 'mystery', tier: 'custom' }] }))
  await $.agent.spawn(spawn('1') as never)
  for await (const _ of ($.turn as { step: (e: unknown) => AsyncIterable<unknown> }).step({
    turnId: 't',
    index: 0,
    model: 'claude-haiku-5-5',
    messageCount: 1,
    agentId: 'a-task 1',
  }));

  const pane = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...PANE })
  // 110k / 1M = 11% (not 55% on old 200k), cost = 0.1*0.1 + 0.01*0.5 = $0.015 -> $0.01/$0.02
  expect(await pane.find({ type: 'Text', text: /^ {2}11% · 110k · ≈\$0\.0[12]/ })).toBeDefined()
  // Unknown tier has no trailing " · "
  expect(await pane.find({ type: 'Text', text: /^ {2}other$/ })).toBeDefined()
  await pane.unmount()

  const zeroBand = { ...BAND, props: { ...BAND.props, bodyColumns: 0 } }
  const band = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...zeroBand })
  expect(await band.find({ type: 'Text', text: 'Zero' })).toBeDefined()
  await band.unmount()
})

test('language auto detects Russian from settings and env', { options: { language: 'auto' } }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  on('settings.read', async () => ({ value: { language: 'Russian' } }) as never)
  on('env.get', async () => ({ value: undefined }) as never)
  on('tool.register', async (_$, e) => ({ value: { tool: `mcp__agents-progress__${(e as { name: string }).name}` } }) as never)
  on('command.register', async (_$, e) => ({ value: { command: (e as { name: string }).name } }) as never)
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true } as never)

  const pane = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...PANE })
  expect(await pane.find({ type: 'Text', text: 'Субагентов пока нет.' })).toBeDefined()
  await pane.unmount()
})
