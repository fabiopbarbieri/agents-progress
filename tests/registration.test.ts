import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { engine } from './kit'

// A session.start recording what the mod registers.
const starting = (on: On) => {
  const tools: Record<string, unknown>[] = []
  const commands: Record<string, unknown>[] = []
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

test('tools carry titles, concurrency safety, and progress carries a search hint', { options: { language: 'en' } }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  const { tools } = starting(on)
  await $.session.start(start)

  const [progress, step] = tools
  expect(progress).toMatchObject({ name: 'progress', title: 'Agents progress', isConcurrencySafe: true })
  expect(progress?.searchHint).toContain('subagents')
  expect(progress?.whenToUse).toBeDefined()
  expect(step).toMatchObject({ name: 'step', title: 'Agent step', isDeferred: false, isConcurrencySafe: true })
})

test('a session.start heard twice registers again, and the tools still answer', async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  const { tools, commands } = starting(on)
  await $.session.start(start)
  await $.session.start(start)
  expect(tools.map(t => t.name)).toEqual(['progress', 'step', 'progress', 'step'])
  expect(commands.map(c => c.name)).toEqual(['agents-info', 'agents-info'])
  const answer = await $.tool.call({ tool: 'mcp__agents-progress__progress', title: 'Ship', total: 1, phase: 'delegate' } as never)
  expect(answer).toBeDefined()
})

test('/agents-info full asks for the whole terminal with focus; a bare command toggles as before', { options: { language: 'en' } }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  const opens: { id?: string; placement?: string; focus?: boolean }[] = []
  engine(on, {}, undefined, opens)
  const { commands } = starting(on)
  on('ui.panes', async () => ({ value: [] }) as never)
  const run = async (args: string) => (await $.command.run({ command: 'agents-info', args } as never)) as { text: string }

  await $.session.start(start)
  expect(commands[0]).toMatchObject({ argumentHint: '[full]', immediate: true })
  expect((await run('full')).text).toBe('Agents panel opened.')
  expect(opens[0]).toMatchObject({ id: 'agents-progress', placement: 'full', focus: true })
  // A bare command keeps its seat as before.
  await run('')
  expect(opens[1]?.placement).toBeUndefined()
})
