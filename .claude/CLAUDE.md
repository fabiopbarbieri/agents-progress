# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

agents-progress is a Claude Code mod: a progress band above the prompt and an agents pane (`/agents-info`). The README is the source of truth for user-facing behaviour, settings, install and SemVer rules. Keep it in step with every behaviour change, and `README.pt-BR.md` in step with it: same sections, same facts. The pictures in `assets/` show the pane and the band for a sample flow: when either changes look, redraw them with `scripts/readme-images/build.sh`.

## Checks

```bash
claude plugin validate . --strict  # also type-checks hooks/ and tests/ from 2.1.323
claude plugin test .              # every tests/*.test.ts, terminal and desktop surfaces
npx -p typescript@5 tsc -p .      # hooks/ and types/ only
```

- From 2.1.323 `validate` type-checks `hooks/register.tsx` and `tests/*.test.ts` (with what they import) against the engine's bundled API types, without `.claude-plugin/types/`, and `--strict` fails on any type error. A test fixture must carry every prop the render site's type requires.
- Run `validate --strict` with Claude Code 2.1.323 or later. An older CLI does not know `engines` in `plugin.json`, warns "Unknown field 'engines'", and `--strict` fails on that warning (seen on 2.1.322); it still loads the mod.

- `claude plugin test` takes only a folder: there is no per-test or per-file filter, so the whole suite runs.
- `tsc` (not `validate`) extends `.claude-plugin/types/tsconfig.json`, which Git ignores. The engine writes it only when an interactive session loads the mod from this folder (`claude --plugin-dir .`). A `claude -p` run does not write it, so `tsc` fails until the folder has been loaded once.
- To try a change live, add the clone as the marketplace, edit, then `/reload-plugins`.

## Architecture

The entry point is `hooks/register.tsx` (loaded by `hooks/hooks.json`), supported by pure helper modules in `hooks/` (`strings.ts`, `model.ts`, `flow.ts`, `runs.ts`, `svg-crabs.ts`, `svg.ts`). `register(on, options)` isolates per-session mutable state in a `SessionCtx` closure and wires engine events with explicit `.catch` handlers on every gating hook:

- `session.start`: reads language and `CLAUDE_CODE_EFFORT_LEVEL` in parallel, re-arms the step-aside timer of a finished flow (a reload drops timers), registers the two concurrency-safe MCP tools (`progress` with traits/search hint, `step` with `isDeferred: false`) and `/agents-info` (`immediate: true`, `argumentHint: '[full]'`) using spread-free object literals so `validate` verifies every registered name statically.
- `tool.offer` on `progress` / `step`: hides `step` from the main conversation (`!e.agentId`) and hides `progress` from subagents (`!!e.agentId`).
- `tool.call` on `progress` / `step` / `Workflow`: writes the flow, a run's self-reported steps, and a workflow run's name through serialized per-atom queues.
- `agent.spawn`, `turn.start`, `turn.step`, `turn.complete`, `agent.report`: follow each subagent run: start or resume, live context, tokens, cost, end/stopped status, and short answer/report previews for full-pane display. `agent.spawn` also appends `STEP_BRIEF` to the prompt (including workflow agents unless `stepBrief` is `agents`) and opens the pane once per flow or busy spell (deduping concurrent spawns). A resume keeps its row. `agent.spawn` keeps the tier of the planned task a run matched (`plannedTier`), and `turn.step` sends each request of a `heavy` one at xhigh (`heavyEffort` setting), standing aside while `CLAUDE_CODE_EFFORT_LEVEL` forces a level.
- `ui.render`: `Pane` (the pane, with `placement: 'widget'` compact mode on desktop, `overflowY="scroll"` sticky header and two-row `maxLines` titles on terminal, `y` copy summary via `$.ui.copy`, and live `$.agent.list()` enrichment for `/cost`, `contextWindowSize`, `waiting`/`idle` status, and killed-run reconciliation), `AbovePrompt` (the band, stacked under any other plugin's band, which comes from `next(e)`), and `ToolUse` / `ToolResult` (an empty `Box` for successful `progress` / `step` calls).

**State** sits in the atoms at the top of `hooks/register.tsx`, one per key (kept in `register.tsx` for the engine's static scan). `types/index.d.ts` types it as `PluginState['agents-progress']`, and that contract is public: breaking it is a major release. Write through serialized `patchFlow` / `patchAgents` / `patchPanel` / `patchWorkflows`, which avoid `JSON.stringify`, preserve references on no-ops, prevent concurrent-dispatch snapshot loss, and pass `{ lasts: 'transcript' }` so `flow`, `agents` and `workflows` survive `--resume`, `/branch` and rewind.

**Two surfaces, two drawings.** Non-terminal SVG surfaces (`e.surface !== 'terminal' && 'Svg' in ui`) draw each row as a cached SVG string (`hooks/svg.ts`, `hooks/svg-crabs.ts`). The terminal draws the same rows as `Text`/`Box`, four rows per run (plus answer preview in `full` mode). A visual change usually needs both branches.

**Engine floor.** `engines["claude-code"]` in `plugin.json` is `>=2.1.337`. There are no runtime `*_SINCE` version gates or `$.session.version()` calls; CI runs `validate --strict` and `plugin test` on both `2.1.340` and `2.1.337`. If a future feature requires a newer Claude Code release, either raise the floor or add a `*_SINCE = [2, 1, N]` constant and list that version in both READMEs (verified by `scripts/check-consistency.py`).

**Workflow runs** fold into a synthetic row whose id starts with `wf:` (`standIn`, `unitsOf`, `layout`). The band and the pane count a workflow once. `prune` caps the list at `MAX_RUNS` (200), and finished workflow agents leave first. The desktop app 4.4212.0 (engine 2.1.309) offers no `Workflow` tool, so workflow runs can be tried only in the CLI.

**Prompt covered.** `Pane`'s `isPromptCovered` (2.1.323, sent only when true) says a dialog, or a field above the prompt while the pane is not focused, covers the prompt. It needs no gate: older engines leave it out. The terminal's `?` help then swaps `keysWhen` for `keysWhenCovered` (focus the pane once the prompt is free); the desktop draws no keys.

**Strings** live in `hooks/strings.ts` (`STRINGS`) with `en`, `pt` and `ru`. Every new string needs all three.

Fallback cost is an estimate from `PRICES` in `hooks/model.ts` (overridden by engine `AgentInfo.cost` when present), and tiers come from `TIER_MODEL` / `tierOf`. Update both when a model family changes.

## Tests

`tests/kit.ts` stands in for the engine beneath the mod: `engine(on, models, below, opens)` places panes, answers spawns with `a-<description>` agent ids, and draws an optional band underneath. `spawn`, `finishRuns`, `progress`, `BAND` and `PANE` build the events and render requests. Tests import from `claude-code/testing` (`test`, `expect`, `mock.clock`), mount with `$.ui.mount({ plugin, surface, ...PANE })`, and look up elements with `ui.find`. They check hook output trees, not how a surface paints them. `validate` type-checks the tests from 2.1.323, so `BAND` and `PANE` carry every prop of their render site (`scroll`, `view`, `maxRows`, …) even where the mod ignores it; spread them and override a prop instead of writing props inline. `Pane`'s `isPromptCovered` is typed `true` or absent: pass `true as const`, never `false`. The host has timers but no typings for them: use `settle()` from the kit, not `setTimeout`.

`tests/layout.ts` lays a terminal tree out in text (`render(tree, columns)`), so a test can read what a pane of that width shows: a framed `Button` keeps its width, a `Box` or `Text` gives way, `truncate-end` cuts with `…`, and the rest is clipped at the edge. It was checked against the 2.1.316 terminal, not guaranteed by the engine. Its `maxLines` (a run's title, `TITLE_ROWS`, from 2.1.326) follows the engine's type docs; the 2.1.332 terminal wraps the title so, but there a `Text` of several rows takes its row's whole width and pushes its siblings off unless they sit in a `Box` with `flexShrink={0}`, which `layout.ts` does not show.

## Skill

`skills/reportar-progresso/SKILL.md` is written in pt-BR and set to `user-invocable: false`. It tells the delegating session when to call `progress`. A task's `title` must match the Agent `description` word for word, because that match is how the pane pairs runs with planned tasks. Keep it consistent with the tool schema in `session.start`.

## Commits and releases

- Messages use gitmoji plus a conventional type and scope (`✨ feat(pane): …`, `🐛 fix(mod): …`, `⚡ perf(band): …`, `📝 docs(skill): …`). The subject is lowercase and says what changed. The body says why, naming the Claude Code versions involved.
- A user-facing change adds its entry under `## [Unreleased]` in `CHANGELOG.md`.
- The release commit (`🔖 release: <version>, <summary>`) moves `version` in `.claude-plugin/plugin.json` and renames `[Unreleased]` to `[<version>] - <date>`. Then run `claude plugin tag . --push` and create a GitHub release from that section.
- `main` has a ruleset that blocks force-push and deletion. Direct pushes are allowed.
