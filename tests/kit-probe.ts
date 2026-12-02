import type { On } from 'claude-code'

import { PANE } from './kit'

// What a test kit lets through. The CI also runs an older kit (Claude Code 2.1.323), which refuses or
// drops what later releases added before any hook sees it: Text's maxLines (2.1.326), a tool's title
// (2.1.333), a pane's placement 'full' (2.1.334). A test of one of those loads this inline plugin, reads
// what its asks reached, and checks nothing where the kit is older.
export const PROBE = 'kit-probe'

// The kit loads the plugin's register on its own, without this module's names, so it spells them out.
export const kitProbe = {
  name: PROBE,
  register: (on: On) => {
    on('session.start', async ($: any, e: any, next: any) => {
      await $.tool.register({ name: 'kit-probe', description: 'kit-probe', inputSchema: { type: 'object', properties: {} }, title: 'kit-probe' }).catch(() => {})
      await $.ui.open({ id: 'kit-probe', title: 'kit-probe', closeOnEscape: true, placement: 'full' }).catch(() => {})
      return next(e)
    })
    on('ui.render', { component: 'Pane', requestId: 'kit-probe' } as never, ($: any, e: any) => {
      const { Text } = $.ui.resolve(e)
      return h(Text, { maxLines: 2 }, 'kit-probe') as never
    })
  },
}

// Whether the kit draws a Text with maxLines: the probe's pane mounts, or the kit refuses its tree.
export const knowsMaxLines = async ($: any): Promise<boolean> => {
  try {
    const ui = await $.ui.mount({ plugin: PROBE, surface: 'terminal', ...PANE, requestId: PROBE })
    await ui.unmount()
    return true
  } catch {
    return false
  }
}
