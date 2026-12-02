import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { engine } from './kit'
import { PROBE, kitProbe } from './kit-probe'

// A session.start at a given engine release, recording what the mod registers.
const starting = (on: On, release: () => string) => {
  const tools: Record<string, unknown>[] = []
  const commands: Record<string, unknown>[] = []
  on('session.version', async () => ({ value: { version: release(), base: release() } }) as never)
  on('settings.read', async () => ({ value: {} }) as never)
  on('env.get', async () => ({ value: undefined }) as never)
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  on('tool.register', async (_$, e) => {
    tools.push(e as never)
    return { value: { tool: `mcp__agents-progress__${(e as { name: string }).name}` } } as never
  })
  on('command.register', async (_$, e) => {
    commands.push(e as never)
    return { value: { command: (e as { name: string }).name } } as never
  })
  return { tools, commands }
}
const start = { cwd: '/tmp', surface: 'terminal', isInteractive: true } as never

test('from 2.1.333 the tools carry titles and progress a search hint; an older engine registers them as before', { options: { language: 'en' }, plugins: [kitProbe] }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  let release = '2.1.333'
  const { tools } = starting(on, () => release)
  await $.session.start(start)
  if (!tools.some(t => t.name === PROBE && t.title === PROBE)) return
  release = '2.1.332'
  await $.session.start(start)

  const [progress, step, oldProgress, oldStep] = tools.filter(t => t.name !== PROBE)
  expect(progress).toMatchObject({ name: 'progress', title: 'Agents progress' })
  expect(progress?.searchHint).toContain('subagents')
  expect(progress?.whenToUse).toBeDefined()
  expect(step).toMatchObject({ name: 'step', title: 'Agent step' })
  // Each call patches $.state, so neither tool claims to be safe to run beside itself.
  expect(progress?.isConcurrencySafe).toBeUndefined()
  expect(step?.isConcurrencySafe).toBeUndefined()
  for (const old of [oldProgress, oldStep]) {
    expect(old?.title).toBeUndefined()
    expect(old?.searchHint).toBeUndefined()
  }
})

test('a session.start heard twice (Claude Code 2.1.334) registers again, and the tools still answer', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  const { tools, commands } = starting(on, () => '2.1.334')
  await $.session.start(start)
  await $.session.start(start)
  expect(tools.map(t => t.name)).toEqual(['progress', 'step', 'progress', 'step'])
  expect(commands.map(c => c.name)).toEqual(['agents-info', 'agents-info'])
  const answer = await $.tool.call({ tool: 'mcp__agents-progress__progress', title: 'Ship', total: 1, phase: 'delegate' } as never)
  expect(answer).toBeDefined()
})

test('/agents-info full asks for the whole terminal from 2.1.334; before it, the command toggles as a bare one', { options: { language: 'en' }, plugins: [kitProbe] }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  const all: { id?: string; placement?: string }[] = []
  const opens = { at: (i: number) => all.filter(o => o.id !== PROBE)[i] }
  engine(on, {}, undefined, all)
  let release = '2.1.334'
  const { commands } = starting(on, () => release)
  on('ui.panes', async () => ({ value: [] }) as never)
  const run = async (args: string) => (await $.command.run({ command: 'agents-info', args } as never)) as { text: string }

  await $.session.start(start)
  if (!all.some(o => o.id === PROBE && o.placement === 'full')) return
  expect(commands[0]).toMatchObject({ argumentHint: '[full]' })
  expect((await run('full')).text).toBe('Agents panel opened.')
  expect(opens.at(0)).toMatchObject({ id: 'agents-progress', placement: 'full' })
  // A bare command keeps its seat as before.
  await run('')
  expect(opens.at(1)?.placement).toBeUndefined()

  release = '2.1.333'
  await $.session.start(start)
  expect(commands[1]?.argumentHint).toBeUndefined()
  await run('full')
  expect(opens.at(2)?.placement).toBeUndefined()
})
