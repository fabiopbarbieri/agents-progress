import { expect, mock, test } from 'claude-code/testing'

import { PANE, engine, spawn } from './kit'
import { render } from './layout'

// A run's title takes a second row in the terminal pane before it is cut with maxLines.
const LONG = 'review the agents pane title rows against the width of a docked pane in the terminal'

const at = (w: number) => ({ ...PANE, props: { ...PANE.props, bodyColumns: w } })

// The text under an element, its own and its children's.
const textOf = (el: unknown): string =>
  typeof el === 'string' || typeof el === 'number'
    ? String(el)
    : el && typeof el === 'object'
      ? [(el as { props?: { text?: unknown } }).props?.text, ...((el as { children?: unknown[] }).children ?? [])].map(textOf).join('')
      : ''

test('a long title takes two rows, the second cut with …', { options: { language: 'en' } }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  await $.agent.spawn({ ...spawn('1'), description: LONG } as never)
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

test('a short title stays on one row', { options: { language: 'en' } }, async ($, on) => {
  mock.clock(on, { now: 1000 })
  engine(on)
  await $.agent.spawn(spawn('1') as never)
  const ui = await $.ui.mount({ plugin: 'agents-progress', surface: 'terminal', ...at(40) })
  const rows = render(await ui.drawn(), 40)
  expect(rows).toContain('▣ task 1 ●')
  await ui.unmount()
})
