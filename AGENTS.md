# AGENTS.md

Instructions for AI coding agents working in this repository: what to run, which conventions bind, and where each subsystem's rules live. This file holds instructions only — architecture, file maps, data flow and the Domain Rules of every subsystem live in the overview files below. Do not re-add them here; a fact that is not an instruction belongs in an overview file, and a rule that changes belongs in the same commit as the code it governs.

Amulet (`amulet`) embeds the external `pi` coding agent in VS Code as a chat sidebar and editor-tab panels: the extension host spawns `pi --mode rpc` and bridges its JSON-lines stdio protocol into a React webview. `pi` is never bundled — it is a user-installed, separately-authenticated CLI resolved from `amulet.binaryPath` (default `pi`), and it may not be on VS Code's PATH (bootstrap logic: `src/runtime/bootstrap.ts`).

## Where knowledge lives

| File | Read it for |
|---|---|
| `PROJECT_OVERVIEW.md` | Host (`src/`, `shared/`, `pi-bridge/`, root): structure, data flow, Read Triggers, and the Domain Rules for context surgery, stopping a command / a subagent, notifications + click-to-focus, MCP, packages, stream pacing, token rates, and session lifetime as a prompt-cache asset |
| `PROJECT_OVERVIEW.webview.md` | `webview/`: structure, Read Triggers, and the Domain Rules for the subagent card contract, privacy mode, line breaks, transcript copy, corner jump controls, Escape/Tab ownership, and composer layout |
| `docs/ui-controls.md` | The table of named UI controls (one human name = hover text = `aria-label` = DOM `id`, or a `ctl-` class) |
| `.scratch/pintra-fork.md` | Wire-level findings and pi 1.4.0 captures (gitignored scratch) |

Both overview files end with a **Read Triggers** table mapping task types to the files to open — consult it before exploring.

## Build & dev commands

| Command | Purpose |
|---|---|
| `pnpm install` | Install — pnpm is the package manager (pnpm 10, `allowBuilds`) |
| `pnpm run build` / `pnpm run watch` | Bundle host + webview once / on change (`node esbuild.mjs`; bundling is esbuild only — `tsc` is configured `noEmit` and is used purely for type-checking, never expecting output) |
| `pnpm run typecheck` | `tsc --noEmit` — the only type-check gate |
| `pnpm run test` | vitest: pure logic in `shared/` and the webview reducer |
| `pnpm run package` | `scripts/build-vsix.sh`: typecheck + tests + prod bundle + `.vsix` (`--fast` skips the gates, `--install` loads the artifact into local VS Code, `--notmp` writes to `<repo>/vsix/`, default `/tmp/amulet/`); needs no pnpm on PATH |
| `pnpm run format` | `prettier --write` |

F5 ("Run Amulet Extension") launches an Extension Development Host; the `pnpm: watch` task starts automatically. Open the **Amulet** view in the activity bar.

## Verifying changes

- After any change, at minimum run `pnpm run typecheck`; run `pnpm run test` for pure logic in `shared/` and the webview reducer.
- For behavioral changes, launch the Extension Development Host (F5) and exercise the affected flow — most logic spans the host↔webview boundary and only surfaces at runtime.
- `dist/` is a build artifact (git-ignored) — never edit it by hand.

## Probe harnesses (runtime-side debugging without VS Code)

| Harness | What it drives |
|---|---|
| `node scripts/rpc-probe.mjs "<prompt>"` | Spawns `pi --mode rpc` the way `RpcProcess` does and appends every raw JSON-lines event to `tmp/rpc-events.jsonl`; `PROBE_COMMANDS='{"type":"get_messages"};...'` fires extra RPC commands after the prompt. When a UI/renderer assumption is in doubt, replay the captured sequence into `reducer()` in a test — `webview/src/store.test.ts` has a `pi 1.4.0 wire shapes` suite built from such a capture |
| `node scripts/bridge-probe.mjs '{"op":"omit",...}'` | Sends one bridge op (or a `hello` capability probe) to a real `pi -e <bridge>` child and prints the ack — the bridge half of Amulet, no VS Code, no API key |
| `node scripts/stop-probe.mjs "note"` | The whole stop-a-hung-command chain against a live model turn: `NESTED=1` stops a command a _subagent_ made instead; `STOP_RUN=1` stops the _run_ through pi-subagent's stop API; `WITH_EXTENSIONS=a.ts:b.ts` puts extensions in front of the copy your settings autoload (colon-separated, and it implies `--no-extensions`) |
| `node scripts/mcp-probe.mjs --cli` | Byte parity of `shared/pi-mcp.ts` against the installed runtime's `loadMcpConfig`/`updateMcpServerConfig`, then the real `pi mcp list --json` |
| `node scripts/notify-probe.mjs` | The OS notification chain against the live desktop: resolves the window, posts a banner with a click action, prints the id, activates the window if the banner is clicked |
| `node scripts/rate-probe.mjs "<prompt>" /tmp/rate-events.jsonl` then `node scripts/rate-analyze.mjs /tmp/rate-events.jsonl` | The throughput readout against the model server's own clock: the probe timestamps every wire event of one live turn, the analyzer prints per message the runtime's `durationMs`, the client's time-to-first-token and the rate each formula gives — read it beside the server's `gen=<n>t/s` lines |

The bridge and stop probes need `node esbuild.mjs` to have produced the bundle first.

## Conventions

- **Formatting:** Prettier is the source of truth (`.prettierrc`: single quotes, semicolons, 2-space indent, trailing commas everywhere, `bracketSameLine: true`). Run `pnpm run format` before finishing; some existing files are tab-indented — don't hand-match stray tabs.
- **TypeScript:** strict mode, plus `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`. Keep code warning-clean.
- **A test never arranges its own temp directory:** disk fixtures come from `test/temp-sandbox.ts` — `tempDir('name')` returns a fresh folder inside the importing file's sandbox root, released when the file's tests finish. A guard test (`test/temp-sandbox.test.ts`) fails the suite if any test file calls `mkdtempSync` or `tmpdir()` itself. `PI_TEST_TMP` relocates the sandboxes to a disk-backed path.
- **Webview components** follow a per-folder pattern: `component-name/` containing `component-name.tsx`, `component-name.scss`, and `index.ts` (barrel export). File names are kebab-case; React component exports are PascalCase. Styling is `.scss` + `--amulet-*` design tokens compiled by the esbuild sass plugin (load paths rooted at `webview/src`) — basic CSS only: no inline styles, no JS styling, no animations.
- **Webview state:** prefer the zustand store over prop-drilling for cross-cutting chat state (`webview/src/store.ts`, plus focused stores under `webview/src/stores/`).
- **Never import `vscode` in webview code** — it is not available in the browser bundle. The webview talks to the host only through `postMessage` using the `WebviewMessage` / `HostMessage` unions in `shared/protocol.ts`.
- **Protocol changes are cross-cutting:** adding a message type or field means updating `shared/protocol.ts` first, then the host handler (`src/webview/chat-bridge.ts`) and the webview consumer. RPC command/event names must mirror the pi runtime's rpc-mode contract.
- **Keep the RPC and streaming types loose/open** (`{ type: string; [k: string]: unknown }`): the runtime emits more than the UI renders, and unknown payloads are forwarded as-is. Don't tighten them into exhaustive unions.
- **Naming a control** — a webview control is addressable by one human name that is both its hover text (and `aria-label`) and its DOM `id`: Pi packages ⇄ `id="pi-packages"`. One-per-surface controls carry a literal `id` at their JSX (dialog controls prefixed with the dialog, e.g. `packages-cancel`); a control that repeats — per card, per row, per image tile — carries a `class` instead, `ctl-`-prefixed when it had none (`ctl-stop-command`). Menus take an `id` and their items inherit it (`#preferences-menu-privacy-mode`, `#card-menu-omit-from-context`). `webview/src/utils/control-id.ts` is the rule, its test enforces that a literal `id` appears once in the whole bundle, and `docs/ui-controls.md` is the table a human reads — update it when adding a control.

## Configuration

- Extension settings live under the `amulet.*` namespace (`package.json` `contributes.configuration`). A key the user has not set in `amulet.*` falls back to its pre-rebrand `pintra.*` twin (the extension shipped as Pintra until 1.0.14) — see `LEGACY_SECTION`/`isExplicitlySet` in `src/config.ts`; the legacy namespace is **read-only**. `affectsRestart` / `affectsSetting` watch both namespaces, so editing a `pintra.*` key still restarts the runtime and re-applies the thinking level.
- **Adding a setting:** declare it in `package.json`, read it in `src/config.ts`, and add it to `affectsRestart` iff it changes how the child process is spawned — keep that list in sync. `machine`-scoped keys (never synced): `extraArgs`, `contextEditing`.
- **Webview-only switches** (not part of `PiConfig`, `notifySettings()` or `streamSettings()` — they describe the UI and the bridge, so a change takes effect on the next alert or chunk, never a restart) follow one route: a `setX` `WebviewMessage` → `amulet.*` → `webviewConfig()` → the `config` `HostMessage` → a store under `webview/src/stores/`. `contextEditing` is the deliberate exception: whether the bridge is actually live is capability state about a running child, so it travels on the `bridgeStatus` HostMessage instead of a settings echo.
- Per-key behavioral rules (notify tiers and stickiness, privacy mode, reduced motion, expanded subagents, line breaks, thinking levels) live in the Domain Rules sections of the two overview files — not here.

## Hard rules

These hold in every file and every task; the overview files' Domain Rules expand each one with its evidence.

- **Never append to pi's session file** from the host or the bridge — a concurrent append branches off a stale leaf and silently loses the edit. The bridge proposes `context_edit` drafts; pi writes them.
- **Never accept a path from the webview.** The surface sends a _name_; the host resolves it against what the runtime itself reported (prompt/skill files, subagent artifact links). A webview-named path is a request to read or open whatever the user asks for.
- **Never signal a process group unless `pgid === pid`** — otherwise a misread table signals pi's own process group and kills the runtime along with the command.
- **The aim of a stop comes from the bridge's own `tool_call` hook**, matched on the command text — never from host or webview input, and never on the program name (bash replaces itself for a single simple command).
- **The bridge bundle must stay ESM (`.mjs`):** pi loads extensions with `jiti.import(path, { default: true })`; a `format: 'cjs'` bundle resolves to the export namespace instead of the factory, so pi refuses it. Verify with `node scripts/bridge-probe.mjs`.
- **Censoring is rendering, never data.** Privacy rules run on the string about to be painted; anything sent back into pi (Branch, Quote, Reply, a fork's text, an image's real path) reads the untouched source.
- **A dialog answers exactly once** — one `extension_ui_response` per request id — and an unanswered dialog parks the whole run.
- **No shell strings in spawns:** always `spawn(argv, { shell: false })`, with report text in argv or (on Windows) in the environment, so no report body is ever parsed.
