# Changelog

All notable changes to agents-progress. The project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html); see *Versioning* in the README.

## [Unreleased]

### Changed

- The CI workflow now runs `validate --strict` and `plugin test` on Claude Code `2.1.352` instead of `2.1.340`, next to the declared floor `2.1.337`. Claude Code 2.1.349 fixed `plugin test` losing the end of long reports.

## [2.0.0] - 2026-12-09

### Added

- Tool scoping via `tool.offer`: `mcp__agents-progress__step` is offered only to subagents (sparing the main conversation its upfront schema tokens on every turn), and `mcp__agents-progress__progress` is offered only to the delegating main session.
- `agent.report` hook reconciling runs stopped or failed outside a normal `turn.complete` and capturing short report text for the `/agents-info full` preview.
- Sticky header in the terminal pane (`overflowY="scroll"` on the runs list) so totals and header buttons stay pinned while scrolling long agent lists.
- Copy a plain-text summary of the session's runs to the clipboard in the terminal with `y` (`[ Copy summary ]`, via `$.ui.copy`) with toast feedback.
- Persist `flow`, `agents` and `workflows` in the conversation transcript (`lasts: 'transcript'`) so the panel survives `--resume`, `/branch` and rewind.
- Support Claude Desktop's minimized widget mode (`placement: 'widget'`), drawing the compact summary bar cleanly.
- Live enrichment from `$.agent.list()`: authoritative `/cost` and `contextWindowSize` when reported by the engine, visual indicators for subagents `waiting` on approval (`⏸`) or `idle` teammates, and automatic reconciliation of `killed`/`failed` runs that ended without `turn.complete`.
- `/agents-info full` now opens focused (`focus: true`) with a wider progress bar and a one-line preview of each finished run's final answer.

### Changed

- **Breaking:** Raised `engines["claude-code"]` floor from `>=2.1.286` to `>=2.1.337`, removing all 8 legacy `*_SINCE` runtime version gates, `$.session.version()` startup IPC, pre-2.1.293 `ToolSearch` brief fallback, and `tests/kit-probe.ts`.
- `/agents-info` registers with `immediate: true` so it opens and closes immediately mid-turn while subagents are running.
- `progress` and `step` register with `isConcurrencySafe: true` backed by serialized per-atom mutation queues.
- Updated fallback `PRICES` and `windowOf` in `hooks/model.ts` for current models: Haiku 5.5 (`$0.10/$0.50`, 1M context window), Sonnet 5.5 (`$0.10` cache reads), and Fable 5.2 (`$8/$40`, `$0.20` cache reads).
- Modularized `hooks/register.tsx` into focused pure modules (`strings.ts`, `model.ts`, `flow.ts`, `runs.ts`, `svg-crabs.ts`, `svg.ts`) with per-instance session context, explicit `.catch` handlers on every gating hook, and spread-free `$.tool.register` / `$.command.register` specs for clean static validation.
- Updated the CI workflow to run `validate --strict` and `plugin test` on both Claude Code `2.1.340` and the declared floor `2.1.337`, plus `check-consistency.py` and Gitleaks secret scanning.

### Fixed

- Eliminated concurrent-dispatch state races in `patchFlow` / `patchAgents` / `patchPanel` / `patchWorkflows` (fixing lost updates when parallel subagents spawn or report simultaneously, and duplicate `$.ui.open` calls in `autoOpen`).
- Fixed `ticker` stop-vs-start race and stopped the ticker immediately when the last running agent completes; tracked and coalesced `stepAside` and `RELEASED_MS` timers.
- Guarded `merge` and `step` against whitespace-only titles, repeated `finished: true` calls, and `NaN`/`Infinity` counts; fixed `turn.complete` fallback to populate `contextTokens` and `contextMax`.
- Fixed `prune` so still-running agents are preserved over finished non-workflow runs and workflow children are pruned with their run; fixed workflow `standIn` to preserve `effort` and count succeeded agents instead of drawing 100% on failed workflows.
- Fixed terminal `AbovePrompt` when `bodyColumns` is `0`/absent, removed trailing separator on unknown planned task tiers, escaped SVG stats defensively, and kept narrow desktop `rowSvg` bars within bounds.

### Performance

- Eliminated `JSON.stringify` equality checks and double-execution on every state mutation in favor of O(1) reference-preserving targeted updates (critical for Claude Code 2.1.339+ running mods without a JIT).
- Cached static SVG crab geometry per costume (removing ~150 path builds and `matchAll` regex scans per tick), memoized `rowSvg` dither generation (~240× faster on redraws), and cached finished `agentSvg` and `plannedSvg` drawings.
- Replaced O(N²) `nest()` with O(N) parent-child map indexing, O(L²) `fitText()` with single-pass O(L) ASCII fast-path measurement, batched `Promise.all` reads in `Pane` and `session.start` (zero `session.version()` calls), and cached `$.agent.list()` across pure 1s ticker redraws.

## [1.10.0] - 2026-12-02

### Added

- `/agents-info full` gives the pane the whole terminal in fullscreen mode, Claude Code's `placement: 'full'`, until `Esc` closes it (the engine refuses a full pane that `Esc` would not close) or a prompt puts it back beside the chat. It needs Claude Code 2.1.334, where the command lists `[full]` as its argument; an older engine toggles the pane as a bare `/agents-info` does.
- From Claude Code 2.1.333 the tools carry traits: `progress` and `step` have titles in the session's language, which the transcript shows, and `progress`, the deferred one, a search hint and a when-to-use line for ToolSearch. Neither claims to be concurrency-safe, since each call patches `$.state` without a version check. An older engine registers them as before.

### Changed

- Tests cover a `session.start` heard twice, which Claude Code 2.1.334 can raise for a plugin that finished loading after the session started: the second pass registers the tools and the command again, which replaces them, and the ticker does not stack.

## [1.9.0] - 2026-11-28

### Changed

- In the terminal pane, a run's long title takes a second row before it is cut with `…`, instead of being cut on one row. It needs Claude Code 2.1.326, whose `Text` takes `maxLines`; an older engine, the desktop app's included, keeps the one cut row. The desktop pane draws its rows as pictures and is unchanged.

## [1.8.1] - 2026-11-28

### Changed

- In Code Mode, the `reportar-progresso` skill calls `progress` from the code without a ToolSearch, and closes the flow only after the runs have finished, since an Agent call made from code comes back at once with the run in the background.

### Documentation

- The README notes that the mod works in Code Mode, in the terminal, from Claude Code 2.1.329, and lists that version in the versions table. Tried on 2.1.332.

## [1.8.0] - 2026-11-14

### Added

- Docked in the terminal, the pane's header starts with a `[ × ]` that closes the pane. Claude Code draws its own close mark in the terminal's top-right corner, where a host that draws its own controls over the terminal, such as Orca, hides it. A pane too narrow for the button beside its shortest totals leaves it out; `Esc` and `ctrl+x x` still close the pane. Inline and in the desktop app the pane is unchanged.

## [1.7.1] - 2026-11-14

### Documentation

- The README is rewritten: a header with the icon, pictures of the pane and the band in the terminal and in the desktop app (light and dark), a short "how it works", and tables for the keys, tiers, settings, tools and the Claude Code versions each feature needs. The pictures, in `assets/`, are drawn from the mod's own output for a sample flow by `scripts/readme-images/build.sh`.
- A Brazilian Portuguese README, `README.pt-BR.md`, linked from the top of the English one.

## [1.7.0] - 2026-11-14

### Added

- `engines` in `plugin.json` states the oldest Claude Code the mod runs on, 2.1.286: mods run from 2.1.286 in the desktop app and from 2.1.287 in the terminal. Claude Code 2.1.323 reads it at install, update and load; older releases, the desktop app's engine included, ignore it, and features that came later still step aside on them as before.

### Changed

- On the terminal, while a dialog or a field above the prompt covers the prompt, the pane's `?` help says to focus the pane with `ctrl+x tab`, a prompt key, once the prompt is free. It needs Claude Code 2.1.323, which tells the pane so; an older engine keeps the usual line. The desktop pane draws no keys and is unchanged.

### Documentation

- The README notes that the band and the panel do not use Claude Code's own subagent progress summaries, so `CLAUDE_CODE_DISABLE_AGENT_PROGRESS_SUMMARIES=1` can spare the requests that write them.
- `claude plugin validate . --strict` passes on Claude Code 2.1.323, which type-checks the tests: the test kit builds full render requests, and the README's checks say what the type check covers.

## [1.6.0] - 2026-11-04

### Changed

- `heavyEffort` is `off` by default: the mod no longer raises the effort of any subagent unless the setting is `on`, and the `progress` tool's `tier` no longer promises xhigh for `heavy` while it is off. The `reportar-progresso` skill no longer tells the session to leave `effort` out of the Agent call: it passes one as it would without the mod, and only `heavyEffort` on raises a `heavy` task to xhigh over it. Set `heavyEffort` to `on` in `/config` to keep the 1.5.0 behaviour.

## [1.5.0] - 2026-11-01

### Added

- A task planned `heavy` runs at xhigh effort: each model request of a run whose description matches it is raised to xhigh (max stays max), and the run shows the `heavy` crab and color. Since Claude Code 2.1.316, `CLAUDE_CODE_SUBAGENT_EFFORT` sets the effort of a subagent no one names a level for, and an Opus run below xhigh read `careful`, so a task planned `heavy` drew as `careful` once it ran. It needs Claude Code 2.1.309 or later, the desktop app's engine included, and stands aside while `CLAUDE_CODE_EFFORT_LEVEL` forces one level. The new `heavyEffort` setting (`on` by default) turns it off.
- `AgentRun.plannedTier` in the state: the tier of the planned task a run matched when it started.
- An icon, `.claude-plugin/icon.png`: the pane's crab over a progress bar.
- `stepBrief` takes `agents`: it briefs the subagents the Agent tool starts and leaves a workflow script's prompts as written, as 1.2.0 to 1.4.0 did.

### Changed

- The desktop pane draws no `View` button, and each run's drawing takes the room it left. The desktop app (4.4212.0, engine 2.1.309) answers every press with `no main view here`, since its main view does not switch to an agent. The terminal keeps the press on the run's title.
- A run names only its model and effort (`Opus 5.5 high`), no longer its tier in words: on the terminal the `| careful` after them is gone, and on the desktop the word before the model, on runs and planned tasks alike. The crab and the color still show the tier.
- A workflow's agents are briefed to report their steps, as any subagent, so each one opened under its run shows its own bar instead of its context fill in grey. Claude Code 2.1.300 lets `agent.spawn` rewrite a workflow agent's prompt; on an older engine their prompts stay as the script wrote them. The run's own row still counts its agents answered out of started.
- On the terminal, a narrow pane fits its header to its width: the flow's name goes once fewer than 12 cells would show of it (`Re…` at 110 columns), then the totals drop the word `tokens`, the token count and the time; the buttons stay whole. Claude Code 2.1.305 keeps a docked pane within 45% of the terminal, 48 columns at 110.
- A narrow run's last row drops the context's token count before its time.
- The step brief added to each subagent's prompt no longer tells it how to load `mcp__agents-progress__step` with ToolSearch where the tool is listed from the first prompt (Claude Code 2.1.293 and later, the desktop app's 2.1.309 engine included). An older engine keeps the hint.

### Fixed

- The header's totals no longer touch its buttons (`0:13[ ○ ]`) once the flow's name is cut.

## [1.4.0] - 2026-10-31

### Fixed

- Pressing a run opens its transcript again. The press read the tasks list before asking for the view, and Claude Code refused the view as `not person-initiated` once the press had been awaited past. The view is now asked first, and the tasks list is read only to explain a refusal.

## [1.3.0] - 2026-10-17

### Added

- A simple view on the terminal: the pane's `[ ○ ]` button (`s`) draws each run and planned task without its grey rows, leaving the name, status and bar. `[ ● ]` brings them back. The choice is kept in `panel.isSimple`.
- A `[ ? ]` at the top left of the terminal's pane, on one row with the totals and the buttons, lists its keys (`s`, `c`, `f`, `e`, `m`, `Esc`) under the header, and hides them again. The buttons and their keys stay where they were. Kept in `panel.isHelpShown`.

### Changed

- On the terminal, a run's second row reads model, effort, then tier (`Opus 5.5 high | careful`), the tier named in the panel's language (`cuidadoso`, `тщательный`). Its last row drops the `ctx` label before the context share.
- On the terminal the pane's buttons are framed (`[ − ]`, `[ ▾ Finished (3) ]`) instead of plain, so their keys stay without a `c:` prefix before each label; collapse and expand read `−` and `+`.
- The pane's sections give their count in parentheses: `Running (1)`, `Finished (3)`, `Planned (2)`.

## [1.2.0] - 2026-10-16

### Added

- A workflow run (the Workflow tool) is one row in the pane, named after the workflow: its agents answered out of started as the bar, with their summed tokens, cost and time. Its `▸` button (the title on the terminal) opens its agents beneath it, runs they started included. The band counts the run once, and the pane opens once per run. Since Claude Code 2.1.292 `agent.spawn` raises a workflow's agents, and each one showed as a loose run.
- A run that answered and is woken again (a message to it, a teammate's turn) shows as running from the start of its new turn, not only once its first model request returns (Claude Code 2.1.299).

### Changed

- A workflow's agents keep the prompts their script wrote: the step brief is no longer added to them.
- Past the 200 runs the session keeps, finished workflow agents leave before any other run.
- From Claude Code 2.1.293, `mcp__agents-progress__step` is listed from the first prompt (`isDeferred: false`), so a subagent reports its steps without a ToolSearch round first. `progress` stays behind tool search.

## [1.1.3] - 2026-10-15

### Changed

- The band no longer draws the orange `▣` before the crew button.

### Fixed

- Pressing a run that had ended more than about 30 seconds before said `no agent under that id`: Claude Code drops a finished subagent from its tasks list then, and `$.ui.view` finds only the ones still there. A run is pressable only while `$.agent.list()` holds it (the run in view keeps its way back), the pane redraws once the list lets a run go, and a press on a run let go in between says why in the panel's language.

## [1.1.2] - 2026-10-15

### Fixed

- On an engine before Claude Code 2.1.300, as the desktop app's own can be, a run's `View` button (the title on the terminal) did nothing and said nothing, as `$.ui.view` is not there: the pane now draws no such press, and the desktop row takes the button's room.
- The totals' time ran from the session's first run to its last, idle spells between flows included (5:17 for a few seconds of work): it now counts the time some run was at work, runs side by side once.

## [1.1.1] - 2026-10-14

### Fixed

- A resumed run (a parent woken when its background child answers) kept its row but read as a new one: `round 2`, its clock, tokens, cost and steps started over, and its waking message got the step brief again. It now carries on in its row as it was, and its prompt goes as sent.
- A run that answered before reporting its last step read `100% · 2/3`: it now reads `100% · 3/3`. A failed run keeps the count it reached.

## [1.1.0] - 2026-10-14

### Added

- Pressing a run in the pane puts its transcript in the main view (`$.ui.view`, Claude Code 2.1.300), and on the run in view brings the main conversation back; a `↩ Main conversation` button (`m`) shows while a run is in view, and the run in view is marked. A refused view says why in a toast.
- A run another subagent started is drawn right under it, indented (`AgentRun.parentId`).
- Hotkeys for the pane's toggles while it is focused: `c` collapse, `f` finished, `e` earlier.
- `Esc` closes the pane, from the pane or from an idle, empty prompt.
- The `progress` and `step` calls draw no row in the transcript, as the band and the pane already show what they report; a call that failed still shows.

### Changed

- On the terminal a run's bar row holds the bar and the task's steps, and its context, tokens, cost and time take the row below, so a step's note no longer cuts them. The desktop row is unchanged.
- On the desktop each run's drawing leaves room beside it for its `View` button.

### Fixed

- `/agents-info` said `closed` and drew nothing when the pane had opened by itself on a terminal too narrow to draw it, or sat behind another pane's tab: it closes only a pane in sight, and opens any other.

## [1.0.1] - 2026-10-14

### Changed

- The marketplace is named `agents-progress`, so the plugin installs as `agents-progress@agents-progress`. An install of 1.0.0 (`agents-progress@agents-progress-local`) is removed and installed again: `claude plugin uninstall agents-progress@agents-progress-local`, `claude plugin marketplace remove agents-progress-local`, then the install below.

### Documentation

- The README installs with one line at the prompt, `/plugin install agents-progress --marketplace fabiopbarbieri/agents-progress`, keeps the shell commands as the other way, and says the options are optional and how the desktop app gets the mod.

## [1.0.0] - 2026-10-14

First release, forked from [savvy-progress](https://github.com/johnnyvizz/claude-kit/tree/main/plugins/savvy-progress) 1.2.0.

### Added

- Every subagent's prompt asks it to report its steps through `mcp__agents-progress__step`; the `stepBrief` option turns it off.
- The pane keeps the session's runs across flows; only runs started since a flow began count as its tasks.
- A `+N earlier` button opens the finished runs past the latest ten.
- A run that reports its steps shows its task's percentage (`40% · 2/5 · note`).
- Tests for flows, re-plans, steps, cost, failures, language, the band and the pane on the terminal and desktop surfaces; `tsconfig.json` for `tsc`.

### Changed

- The skill `reportar-progresso` is in Portuguese, is loaded by Claude before every delegation and is out of the `/` menu.
- The pane draws the latest ten finished runs; the totals still count every run.
- The band's label reads `Tarefas em execução: N` when no total is planned.

### Fixed

- The band draws its bar as text on the terminal.
- The running count follows the runs' own status, so background subagents count.
- The band keeps other plugins' bands and steps aside 10 seconds after a flow finishes.
- A run whose requests went unseen sums missing usage fields as zero.
- A failed auto-open of the pane is tried again by the next run.

### Performance

- Pane rows are about 44% smaller and carry only the animation rules of walking crabs; a pane of 200 runs redraws about 52 KB instead of 2 MB.
- The band's bar twinkles in four paths instead of up to ~1350 rects, and only while runs work.
- State is written only when it changes, and the one-second ticker runs only while a run works.

[1.1.1]: https://github.com/fabiopbarbieri/agents-progress/releases/tag/agents-progress--v1.1.1
[1.1.0]: https://github.com/fabiopbarbieri/agents-progress/releases/tag/agents-progress--v1.1.0
[1.0.1]: https://github.com/fabiopbarbieri/agents-progress/releases/tag/agents-progress--v1.0.1
[1.0.0]: https://github.com/fabiopbarbieri/agents-progress/releases/tag/agents-progress--v1.0.0
