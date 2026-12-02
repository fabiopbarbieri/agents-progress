import { expect, mock, test } from 'claude-code/testing'

import { PANE, engine, spawn } from './kit'
import { knowsMaxLines, kitProbe } from './kit-probe'
import { render } from './layout'

// A run's title takes a second row in the terminal pane before it is cut, on an engine
// whose Text knows `maxLines` (Claude Code 2.1.326); an older one keeps one cut row.
const LONG = 'review the agents pane title rows against the width of a docked pane in the terminal'

const at = (w: number) => ({ ...PANE, props: { ...PANE.props, bodyColumns: w } })

// The text under an element, its own and its children's.
const textOf = (el: unknown): string =>
  typeof el === 'string' || typeof el === 'number'
    ? String(el)
    : el && typeof el === 'object'
      ? [(el as { props?: { text?: unknown } }).props?.text, ...((el as { children?: unknown[] }).children ?? [])].map(textOf).join('')
      : ''

const start = async ($: any, on: any, release: string) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  on('session.version', async () => ({ value: { version: release, base: release } }) as never)
  on('session.start', async (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('env.get', async () => ({ value: '' }) as never)
  on('tool.register', async (_$: unknown, e: { name: string }) => ({ value: { tool: `mcp__agents-progress__${e.name}` } }) as never)
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true } as never)
  await $.agent.spawn({ ...spawn('1'), description: LONG } as never)
}

test('from 2.1.326 a long title takes two rows, the second cut with …', { options: { language: 'en' }, plugins: [kitProbe] }, async ($, on) => {
  await start($, on, '2.1.326')
  if (!(await knowsMaxLines($))) return
  const ui = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...at(40) })
  const title = await ui.find({ type: 'Text', text: LONG })
  expect(title?.props.maxLines).toBe(2)
  expect(title?.props.wrap).toBeUndefined()
  const rows = render(await ui.drawn(), 40)
  const first = rows.findIndex(r => r.startsWith('▣ review'))
  expect(rows[first]).toMatch(/^▣ review the agents pane title rows +●$/)
  expect(rows[first + 1]).toBe('  against the width of a docked pane…')
  // In the terminal a Text of several rows takes the row's whole width: the marks
  // beside the title keep theirs (flexShrink 0), as tests/layout.ts does not show.
  const kept = (await ui.findAll({ type: 'Box' })).filter(b => b.props.flexShrink === 0).map(textOf)
  expect(kept).toContain('▣')
  expect(kept).toContain('●')
  await ui.unmount()
})

test('a short title stays on one row', { options: { language: 'en' }, plugins: [kitProbe] }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  on('session.version', async () => ({ value: { version: '2.1.329', base: '2.1.329' } }) as never)
  on('session.start', async (_$, e) => ({ cwd: e.cwd }))
  on('env.get', async () => ({ value: '' }) as never)
  on('tool.register', async (_$, e) => ({ value: { tool: `mcp__agents-progress__${(e as { name: string }).name}` } }) as never)
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true } as never)
  await $.agent.spawn(spawn('1') as never)
  if (!(await knowsMaxLines($))) return
  const ui = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...at(40) })
  const rows = render(await ui.drawn(), 40)
  expect(rows).toContain('▣ task 1 ●')
  await ui.unmount()
})

test('before 2.1.326 a long title keeps one row, cut with …', { options: { language: 'en' } }, async ($, on) => {
  await start($, on, '2.1.325')
  const ui = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...at(40) })
  const title = await ui.find({ type: 'Text', text: LONG })
  expect(title?.props.maxLines).toBeUndefined()
  expect(title?.props.wrap).toBe('truncate-end')
  const rows = render(await ui.drawn(), 40)
  expect(rows.filter(r => r.startsWith('▣ review'))).toEqual(['▣ review the agents pane title rows a… ●'])
  await ui.unmount()
})
