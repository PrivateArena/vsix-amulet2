# AGENTS.md

Guidance for AI coding agents working in this repository.

## What this is

**Amulet** (`amulet`) is a VS Code extension that embeds the [`pi` coding agent](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) as a chat sidebar. The extension host spawns an external `pi --mode rpc` child process and speaks its JSON-lines RPC protocol; a React webview renders the streaming conversation, thinking, and tool calls.

The `pi` runtime is **not bundled** — it is an external CLI the user must install and authenticate separately. The extension resolves the binary from `amulet.binaryPath` (default `pi`).

## Architecture

```
┌──────────────── VS Code ────────────────┐        ┌── pi --mode rpc (child) ──┐
│ Webview (React)  ⇄  Extension Host (Node)│  stdio │ JSON-lines over           │
│ chat / streaming    spawns + bridges     │  ⇄     │ stdin / stdout            │
└──────────────────────────────────────────┘        └───────────────────────────┘
```

Two independently-bundled targets:

- **Extension host** — CommonJS / Node, entry [`src/extension.ts`](src/extension.ts) → `dist/extension.js`. `vscode` is external (provided by the runtime).
- **Webview** — browser IIFE / React, entry [`webview/src/main.tsx`](webview/src/main.tsx) → `dist/webview.js`. No Node built-ins.

The two communicate only via `postMessage`. Both share a single source of truth for message shapes: [`shared/protocol.ts`](shared/protocol.ts).

### Key files

| Concern                                                                                                            | Location                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared protocol types (RPC + Host↔Webview)                                                                         | [`shared/protocol.ts`](shared/protocol.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Extension entry / activation                                                                                       | [`src/extension.ts`](src/extension.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| RPC framing + typed client                                                                                         | [`src/rpc/`](src/rpc/) (`jsonl.ts`, `rpc-client.ts`, `rpc-process.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Runtime bootstrap (binary resolution, env/PATH)                                                                    | [`src/runtime/bootstrap.ts`](src/runtime/bootstrap.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Runtime lifecycle + crash recovery                                                                                 | [`src/runtime/pi-runtime.ts`](src/runtime/pi-runtime.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Session/runtime pool                                                                                               | [`src/session/session-manager.ts`](src/session/session-manager.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Sidebar webview provider                                                                                           | [`src/provider.ts`](src/provider.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Editor-tab chat panels                                                                                             | [`src/editor/panel-manager.ts`](src/editor/panel-manager.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Host↔webview bridge                                                                                                | [`src/webview/chat-bridge.ts`](src/webview/chat-bridge.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Pacing of a streamed reply (Reduced motion)                                                                        | [`src/webview/stream-pacer.ts`](src/webview/stream-pacer.ts) — folds one surface's deltas; `chat-bridge.ts` owns the pacer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Right-click menu on the chat body                                                                                  | [`webview/src/components/entry-list/transcript-menu.tsx`](webview/src/components/entry-list/transcript-menu.tsx), sources in [`webview/src/utils/md-units.ts`](webview/src/utils/md-units.ts), DOM→text in [`webview/src/utils/dom-markdown.ts`](webview/src/utils/dom-markdown.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| The corner jump controls of the transcript (up = previous prompt, right-click: the top, down = the newest row)     | [`webview/src/components/entry-list/jump-controls/`](webview/src/components/entry-list/jump-controls/) (`jump-targets.ts` is the rule) · [`webview/src/hooks/use-pointer-proximity.ts`](webview/src/hooks/use-pointer-proximity.ts) (the reveal) · [`webview/src/stores/transcript-jump-store.ts`](webview/src/stores/transcript-jump-store.ts) (what the log publishes)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| pi extension dialogs (pi-gate approvals)                                                                           | [`src/webview/ui-request-routing.ts`](src/webview/ui-request-routing.ts) (one owner, ack watchdog, dialog queue, single answer), [`src/webview/ui-surfaces.ts`](src/webview/ui-surfaces.ts) (surface registry + fan-out), [`webview/src/components/ui/permission-prompt/`](webview/src/components/ui/permission-prompt/)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Image results of a tool call                                                                                       | [`src/webview/tool-image.ts`](src/webview/tool-image.ts), [`webview/src/components/exec-view/tool-images/`](webview/src/components/exec-view/tool-images/) — base64 is stripped off the wire in [`shared/blocks.ts`](shared/blocks.ts) and re-read from disk when a card opens · the retention budget may retire pixels only for a tile nobody is showing, which that tile registers with `showImage`/`hideImage` (`ChatState.shownImages` in [`webview/src/store.ts`](webview/src/store.ts)) — retiring what an open card shows only buys the same read again                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Subagent card (nested calls, thinking, status, transcript)                                                         | payload contract [`webview/src/components/exec-view/subagent-calls/subagent-details.ts`](webview/src/components/exec-view/subagent-calls/subagent-details.ts) · body [`.../subagent-calls/subagent-calls.tsx`](webview/src/components/exec-view/subagent-calls/subagent-calls.tsx) · host path record [`src/webview/subagent-logs.ts`](src/webview/subagent-logs.ts) · the other half of the same contract lives in `../pi-disciple/pi-subagent/card/details.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Commands / config                                                                                                  | [`src/commands.ts`](src/commands.ts), [`src/config.ts`](src/config.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Prompt-template & skill insert (the arguments dialog)                                                              | parity rules [`shared/prompt-template.ts`](shared/prompt-template.ts) · host reader [`src/prompts/prompt-resource.ts`](src/prompts/prompt-resource.ts) (name → pi's reported path, never a webview path) · routing `pushPromptResource` in [`src/webview/chat-bridge.ts`](src/webview/chat-bridge.ts) · webview [`webview/src/utils/prompt-insert.ts`](webview/src/utils/prompt-insert.ts), [`webview/src/stores/prompt-dialog-store.ts`](webview/src/stores/prompt-dialog-store.ts), [`webview/src/components/ui/prompt-dialog/`](webview/src/components/ui/prompt-dialog/)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| "Look at this" notifications (host-side)                                                                           | [`src/notify/`](src/notify/) — `run-report.ts` (which wire event is the final report), `approval-prompt.ts` (which dialog parks the run), `approval-ledger.ts` (which ones are still unanswered), `system-channel.ts` (OS notifier), `window-focus.ts` (click → raise this window), `notify-service.ts` (VS Code toast + status bar)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| pi package manager (installed list, enable/disable, install/remove)                                                | [`src/packages/`](src/packages/) — `package-settings.ts` reads/edits the `packages` arrays of pi's `settings.json`, `package-catalog.ts` resolves a source to its on-disk package, `package-service.ts` runs the `pi install`/`pi remove` child; state in [`webview/src/stores/packages-store.ts`](webview/src/stores/packages-store.ts), UI in [`webview/src/components/ui/packages-dialog/`](webview/src/components/ui/packages-dialog/), shared source rules in [`shared/pi-packages.ts`](shared/pi-packages.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| pi MCP manager (list, enable/disable, project override, exposure)                                                  | [`shared/pi-mcp.ts`](shared/pi-mcp.ts) — the rules, mirrored from pi's `loadMcpConfig`/`updateMcpServerConfig` · [`src/mcp/mcp-service.ts`](src/mcp/mcp-service.ts) — reads and patches the two `mcp.json` files · [`webview/src/stores/mcp-store.ts`](webview/src/stores/mcp-store.ts) + [`webview/src/components/ui/mcp-dialog/`](webview/src/components/ui/mcp-dialog/) — the `#pi-mcp` dialog · [`scripts/mcp-probe.mjs`](scripts/mcp-probe.mjs) — byte parity against the installed runtime                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Context surgery (Omit from context / Edit context content / Revert to this message)                                | contract [`shared/bridge-protocol.ts`](shared/bridge-protocol.ts) · the pi extension Amulet ships: [`pi-bridge/`](pi-bridge/) (`amulet-bridge.ts` command + hooks, `target-resolver.ts` handle→entry ids, `pending-store.ts` override map + sidecar) · loaded by [`src/runtime/bridge-args.ts`](src/runtime/bridge-args.ts) (`pi -e`) · host client [`src/webview/bridge-client.ts`](src/webview/bridge-client.ts) (reqId↔ack, 15 s watchdog) · durable state reader [`src/session/session-store.ts`](src/session/session-store.ts) (`readBranchContextEdits`) · transcript repair [`src/webview/history-repair.ts`](src/webview/history-repair.ts) · badges `ToolExec.ctxEdit` in [`webview/src/store.ts`](webview/src/store.ts), menu rules [`webview/src/components/exec-view/card-menu.ts`](webview/src/components/exec-view/card-menu.ts)                                                                                                                                                                                                                                                                                                                                                                                        |
| Stop one command (Stop / Stop with reason, on a card **and** on a subagent's nested row), or stop one subagent run | same bridge, two ops: [`pi-bridge/tool-stop.ts`](pi-bridge/tool-stop.ts) (live-call board, the aim, the note) + [`pi-bridge/process-tree.ts`](pi-bridge/process-tree.ts) (process table, group kill) for `op: 'stop'`, and [`pi-bridge/subagent-stop.ts`](pi-bridge/subagent-stop.ts) (client of pi-subagent's `Symbol.for("pi-subagent.stop")`) for `op: 'stopSubagent'` · vocabulary + shell tool list + `StopKind` in [`shared/stop-command.ts`](shared/stop-command.ts) · ops and both acks in [`shared/bridge-protocol.ts`](shared/bridge-protocol.ts) · host `runStop`/`runStopSubagent` in [`src/webview/chat-bridge.ts`](src/webview/chat-bridge.ts), which posts `toolStopResult` · buttons [`webview/src/components/exec-view/stop-actions/`](webview/src/components/exec-view/stop-actions/) + in-flight/refusal state [`webview/src/stores/tool-stop-store.ts`](webview/src/stores/tool-stop-store.ts) + [`webview/src/components/ui/reason-dialog/`](webview/src/components/ui/reason-dialog/) · one gate `stopGateOf` in [`webview/src/components/exec-view/card-menu.ts`](webview/src/components/exec-view/card-menu.ts) · runtime proof [`scripts/stop-probe.mjs`](scripts/stop-probe.mjs) (`NESTED=1`, `STOP_RUN=1`) |
| React app root + state                                                                                             | [`webview/src/App.tsx`](webview/src/App.tsx), [`webview/src/store.ts`](webview/src/store.ts)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| React components                                                                                                   | [`webview/src/components/`](webview/src/components/)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

## Build & dev commands

The package manager is **pnpm** (`pnpm-lock.yaml`, `pnpm-workspace.yaml`; VS Code tasks call `pnpm`).

```sh
pnpm install
pnpm run build        # bundle host + webview once (node esbuild.mjs)
pnpm run watch        # rebuild on change (background)
pnpm run typecheck    # tsc --noEmit  — the only type-check gate
pnpm run package      # scripts/build-vsix.sh: typecheck + tests + prod bundle + vsce package (.vsix)
pnpm run format       # prettier --write
```

`scripts/build-vsix.sh` is the one-shot VSIX builder and needs no pnpm on PATH (it uses
`node_modules/.bin` for `tsc`/`vitest` and falls back to `npx @vscode/vsce`). Run it directly with
`./scripts/build-vsix.sh --fast` to skip the gates, or `--install` to load the artifact into the
local VS Code. The artifact is written to `/tmp/amulet/<name>-<version>.vsix` by default; `--notmp`
writes it to `<repo>/vsix/` instead (both are git-ignored by the `*.vsix` rule).

- **Run/debug:** press **F5** ("Run Amulet Extension") to launch an Extension Development Host; the `pnpm: watch` task starts automatically. Open the **Amulet** view in the activity bar.
- **Bundling is esbuild only** ([`esbuild.mjs`](esbuild.mjs)). `tsc` is configured with `noEmit` and is used _purely_ for type-checking — do not expect it to produce output.
- `.scss` files are compiled by a custom sass plugin in `esbuild.mjs` and injected as CSS; load paths are rooted at `webview/src`.

### Verifying changes

There is a unit test suite (`pnpm run test`, vitest) for the pure logic in `shared/` and the webview
reducer. After any change, at minimum run `pnpm run typecheck`. For behavioral changes, launch the
Extension Development Host (F5) and exercise the affected flow — most logic spans the host↔webview
boundary and only surfaces at runtime.

### Debugging the pi wire protocol

Runtime-side bugs (streaming, tool state, history) can be reproduced **without VS Code**:
`node scripts/rpc-probe.mjs "<prompt>"` spawns `pi --mode rpc` the same way `RpcProcess` does and
appends every raw JSON-lines event to `tmp/rpc-events.jsonl` (plus a one-line summary per event to
stdout). `PROBE_COMMANDS='{"type":"get_messages"};...'` fires extra RPC commands after the prompt to
check command handlers. When a UI/renderer assumption is in doubt, replay the captured event
sequence into `reducer()` in a test — `webview/src/store.test.ts` has a `pi 1.4.0 wire shapes`
suite built from such a capture.

Two more harnesses drive the bridge, which is the half of Amulet that only exists inside the child process:
`node scripts/bridge-probe.mjs '{"op":"omit",...}'` sends one bridge op (or a `hello` capability probe) and prints
the ack, and `node scripts/stop-probe.mjs "note"` runs the whole stop-a-hung-command chain against a live model turn
(`NESTED=1` stops a command a _subagent_ made instead; `STOP_RUN=1` stops the _run_, through pi-subagent's stop API, which
`WITH_EXTENSIONS=a.ts:b.ts` puts in front of the copy your settings autoload). Both need `node esbuild.mjs` to have produced the bundle.
A third harness skips Amulet entirely and drives the OS notification chain against the live desktop —
`node scripts/notify-probe.mjs` resolves the window, posts a banner with a click action, prints the id it gets
back and activates the window if the banner is clicked.

A fourth checks a _file_ contract instead of a wire one: `node scripts/mcp-probe.mjs --cli` builds fixtures in a
temp directory, runs pi's own `loadMcpConfig`/`updateMcpServerConfig` (deep-imported from the installed package)
against Amulet's `shared/pi-mcp.ts`, compares the bytes each writes, and then asks the real `pi mcp list --json`
what it sees. It is the only thing standing between a mirrored rule and a silently divergent one.

## Conventions

- **TypeScript strict mode**, plus `noUnusedLocals`, `noUnusedParameters`, `noImplicitReturns`. Keep code warning-clean.
- **A test never arranges its own temp directory.** Disk fixtures come from [`test/temp-sandbox.ts`](test/temp-sandbox.ts):
  `tempDir('mcp-agent')` returns a fresh folder inside the importing file's sandbox root. That root is released when the
  file's tests finish (`afterAll`), collected again when the run ends ([`test/sandbox-teardown.ts`](test/sandbox-teardown.ts))
  and reclaimed at the start of the next run — a sandbox is named `pi-test-<pid>-*`, so one is only ever removed once
  its owning process is gone. The reason for three layers: `/tmp` is a ramdisk here, a vitest pool terminates a worker
  without running its `exit` listeners, and a late async writer can `mkdir -p` a folder back after its file released it.
  `PI_TEST_TMP` (the same knob [`../pi-disciple`](../pi-disciple) reads) relocates the sandboxes to a disk-backed path.
  [`test/temp-sandbox.test.ts`](test/temp-sandbox.test.ts) fails the suite if any test file calls `mkdtempSync` or
  `tmpdir()` itself.
- **Formatting (Prettier, [`.prettierrc`](.prettierrc)):** single quotes, semicolons, 2-space indent (`useTabs: false`), trailing commas everywhere, `bracketSameLine: true`. Run `pnpm run format` before finishing. (Some existing files are tab-indented — Prettier is the source of truth; don't hand-match stray tabs.)
- **Webview components** follow a per-folder pattern: `component-name/` containing `component-name.tsx`, `component-name.scss`, and `index.ts` (barrel export). File names are kebab-case; React component exports are PascalCase.
- **Webview state:** [`zustand`](webview/src/store.ts) (`store.ts`, plus focused stores under `webview/src/stores/`). Prefer the store over prop-drilling for cross-cutting chat state.
- **Never import `vscode` in webview code** — it is not available in the browser bundle. The webview talks to the host only through `postMessage` using the `WebviewMessage` / `HostMessage` unions in `shared/protocol.ts`.
- **Naming a control** — a webview control is addressable by one human name that is both its hover
  text (and `aria-label`) and its DOM `id`: **Pi packages** ⇄ `id="pi-packages"`. One-per-surface controls
  carry a literal `id` at their JSX (dialog controls prefixed with the dialog, `packages-cancel`); a control
  that repeats — per card, per row, per image tile — carries a `class` instead, `ctl-`-prefixed when it had
  none (`ctl-stop-command`). Menus take an `id` and their items inherit it
  (`#preferences-menu-privacy-mode`, `#card-menu-omit-from-context`). [`webview/src/utils/control-id.ts`](webview/src/utils/control-id.ts)
  is the rule, its test enforces that a literal `id` appears once in the whole bundle, and
  [`docs/ui-controls.md`](docs/ui-controls.md) is the table a human reads — update it when adding a control.
- **Protocol changes are cross-cutting:** adding a message type or field means updating `shared/protocol.ts` first, then both the host handler ([`chat-bridge.ts`](src/webview/chat-bridge.ts)) and the webview consumer. RPC command/event names must mirror the pi runtime's rpc-mode contract.
- The RPC and streaming-event types are intentionally _loose/open_ (`{ type: string; [k: string]: unknown }`) — the runtime emits more than the UI renders, and unknown payloads are forwarded as-is. Don't tighten them into exhaustive unions.

## Configuration surface

Extension settings live under the `amulet.*` namespace (declared in [`package.json`](package.json) `contributes.configuration`): `binaryPath`, `agentDir`, `defaultModel`, `thinkingLevel`, `autoCompact`, `autoRetry`, `expandThinking`, `expandSubagent`, `preserveLineBreaks`, `reducedMotion`, `privacyMode`, `privacyRules`, `notifyOnTurnDone`, `notifyOnApproval`, `notifySystem`, `notifySticky`, `notifyClickToFocus`, `contextEditing`, `extraArgs`. A key the user has not set in `amulet.*` falls back to its pre-rebrand `pintra.*` twin (the extension shipped as Pintra until 1.0.14) — see `LEGACY_SECTION`/`isExplicitlySet` in [`src/config.ts`](src/config.ts); the legacy namespace is **read-only**. `affectsRestart` / `affectsSetting` watch both namespaces, so editing a `pintra.*` key still restarts the runtime and re-applies the thinking level. Changing a **restart-affecting** setting triggers a runtime restart via `affectsRestart` in [`src/config.ts`](src/config.ts) — keep that list in sync when adding settings that alter how the child process is spawned. `contextEditing` (default **on**) is one of them: it decides whether the child is started with the bridge that carries context surgery _and_ the per-command Stop, it is `machine`-scoped for the same reason as `extraArgs`, it has no `pintra.*` twin, and it is **not** part of `webviewConfig()` — whether the bridge is actually live is capability state about a running child, so it travels on the `bridgeStatus` HostMessage instead of a settings echo. `expandThinking` is webview-only: the host pushes it in the `config` `HostMessage` (see `webviewConfig()`), and the webview writes it back with the `setExpandThinking` `WebviewMessage` (into `amulet.*` only). `expandSubagent` (default **off**, menu: **Uncollapse subagents**) takes exactly that route and adds one rule of its own: a finished subagent card keeps its body open instead of folding to a header, **and the thinking rows inside it are open too** — the card's own body is a wrapper, and a card that opened onto a list of headlines the reader still had to click is why the switch read as doing nothing. The disclosure is passed down from the card owner (`NestedView.expandSubagent` → `SubagentCalls`' prop → `ThinkingSection`'s `openByDefault`), because the header already decided this card's state and a row must not disagree with it; and every row keeps a click as an _override_, not a one-way switch, so the preference is the default and never a cage. It is held in [`webview/src/stores/subagent-expand-store.ts`](webview/src/stores/subagent-expand-store.ts) rather than in the chat store because its reader is a tool card, and a card subscribed to the whole chat state repaints on every streamed token — which is what the card's memoisation is there to avoid.

`privacyMode` + `privacyRules` are the other webview-only pair, and they follow the same route
(`setPrivacyMode` → `amulet.privacyMode` → `webviewConfig()` → `config`). Two rules they must keep:

- **Censoring is rendering, never data.** The rules run on the string a component is about to paint, so
  chat state, the session file, `export_html` and every string sent to pi stay untouched. Anything that
  goes _back_ into the run — Branch from here, Quote, Reply, an image's real path, a fork's message text —
  must read the untouched source (`rawSourceOf` in [`webview/src/utils/md-units.ts`](webview/src/utils/md-units.ts)),
  never what was shown. Text with no registered source (a terminal `<pre>`) is only ever available censored.
- **New rules are settings, not code.** [`shared/privacy.ts`](shared/privacy.ts) owns the rule shape, the
  compile (an unparseable entry is reported, never silently dropped) and `redactWithRules`; a new text leaf
  only calls `useRedact()` / `redactText()` from
  [`webview/src/stores/privacy-store.ts`](webview/src/stores/privacy-store.ts). Censor **before** any
  tokenizer runs (highlight.js splits a path across spans, so a rule cannot match afterwards) — that is why
  `MdRender` and `CodeBlock` rewrite their source rather than their output.

`preserveLineBreaks` (default **on**) is the third webview-only switch on that same route
(`setPreserveLineBreaks` → `amulet.preserveLineBreaks` → `webviewConfig()` → `config`), held in
[`webview/src/stores/line-breaks-store.ts`](webview/src/stores/line-breaks-store.ts) beside the privacy
store. It decides whether a message's soft newline paints as a line break, so it is rendering only: the
session file, the prompt and every copy path keep the author's own bytes either way. `useLineBreaks()`
subscribes and then reads the store live for the same reason `useRedact()` does — under
`useSyncExternalStore` a _server_ render answers with the initial state, so a selected value would freeze
the shipped default in a test render.

`reducedMotion` (default **off**) is the fourth switch on that route and the only one whose work happens on
the host: `amulet.reducedMotion` is read by `streamSettings()`, applied by `ChatBridge` to its
[`StreamPacer`](src/webview/stream-pacer.ts), and mirrored in `webviewConfig()` purely so the menu can show the
checkmark (held in [`webview/src/stores/reduced-motion-store.ts`](webview/src/stores/reduced-motion-store.ts)).
The runtime streams every token either way, so the key is neither a restart key nor part of `PiConfig` — see the
section below on why folding the stream is safe at all.

`thinkingLevel` defaults to **`disabled`**, which means the host sends _nothing_ to the runtime — pi's own settings, the resumed session and the model default decide (`applySettings` in [`src/runtime/pi-runtime.ts`](src/runtime/pi-runtime.ts)). The chat-box picker never invents its menu: it renders the levels the runtime reports from `get_available_thinking_levels` (derived from the model's `thinkingLevelMap`), pushed as the `thinkingLevels` `HostMessage` and refreshed on model change and on open. `get_state.thinkingLevel` is optional — when the runtime has no level applied, the picker shows **Disabled**. See "Thinking level contract" in [`docs/pintra-fork.md`](docs/pintra-fork.md).

None of the `notify*` keys, and not `reducedMotion` either, is part of `PiConfig`: they describe the UI and the
bridge rather than the child process, so `notifySettings()` and `streamSettings()` in [`src/config.ts`](src/config.ts)
read them when the event is delivered — a change takes effect on the next alert or the next chunk, never a
restart. `notifySticky` and `notifyClickToFocus` are the two notify switches the webview **does** see: the menu has to show the switches, so `webviewConfig()` mirrors them (from
`notifySettings()`, not from `readConfig()` — they stay out of `PiConfig` for the same reason as their three
siblings) and the menu writes them back with the `setNotifySticky` / `setNotifyClickToFocus` `WebviewMessage`.
Two alerts exist, and both are
decided host-side because both moments are already handled there: a run finishing its report, and a pi dialog
parked on an answer. Rules worth keeping:

- **A clean report is announced on `agent_end`, a bad one on `agent_settled`.** `agent_settled` is the true
  end of a run, but it lands after retries and post-run compaction — minutes after the reply was readable,
  which is the delay the alert exists to avoid. So a `stopReason: 'stop'` reply pings from `agent_end`, while
  `'error'` and `'length'` are held: pi re-enters the loop after `agent_end` for auto-retry, truncation
  recovery and compaction, and a run that looks failed at `agent_end` is often still working. `agent_end`'s
  own `willRetry` cannot make that call (it is the auto-retry predicate only, and `_prepareRetry` can still
  decline), so a held failure is released — or dropped, if `agent_settled.aborted` says the human stopped it
  — when the run settles.
- **One alert per dialog, owned by the claim; retired by the answer.** `beginUiRequest` elects one
  orchestrating bridge and only that bridge alerts. Retirement is the `onSettled` hook of the single-answer
  slot, so it happens wherever the answer came from — this surface, another one, or the native fallback —
  and it runs in a `finally`, because a throwing alert hook must never make the router hand pi a second
  answer for one question. Non-modal methods never alert: `notify`/`setStatus`/`setWidget` are emitted in a
  tight loop, and every bridge handles those. Dialogs are classified by their `title` prefix (`pi-gate:`,
  `pi-subagent:`) but every modal method alerts, so an unseen extension is still covered.
- **The toast is the record, the OS notifier is the reach.** VS Code's notification is visible inside the
  workbench only, so the OS channel (`notify-send`, macOS `display notification`, Windows balloon tip) fires
  while the window is unfocused — always through `spawn(argv, { shell: false })`, never a shell string, with
  the text in argv or (on Windows) in the environment, so no report body is ever parsed. The freedesktop
  urgency vocabulary is `low | normal | critical` and nothing else — an unknown level exits 1, which reads as
  "no notifier here". **`critical` and "expires" cannot be asked for at once:** the convention every real
  server follows (verified against xfce4-notifyd, which honours a client timeout to the second for `low` and
  `normal` and ignores it entirely for `critical`) is that a critical banner survives Do-Not-Disturb _and_
  stays until a human clicks it away — which is exactly what a notification that never goes away looks like
  to a user. So `amulet.notifySticky` (menu: **Sticky approval alerts**, default **off**) picks between the
  two: off sends an unanswered dialog as `normal` with `--expire-time`, on sends it as `critical` and asks for
  no timeout at all. A finished run is never critical either way. Only the freedesktop channel has the choice
  — macOS `display notification` has no tiers and a Windows balloon tip always expires. Since servers may clip
  a notification body, the _title_ carries the quoted command.
  Positional text is `--`-terminated: a report or folder name starting with `-` would otherwise be eaten by
  getopt, and a notifier that refuses three notifications in a row (too old for our options) is dropped
  rather than respawned for every alert. An unanswered dialog is tracked per runtime, because a restart of one workspace folder must not
  silence a question another folder is still parked on.
  No OS channel is fatal: the toast, the "approval waiting" status-bar entry, and the dialog itself remain.
  While one is unanswered the status bar counts them ([`approval-ledger.ts`](src/notify/approval-ledger.ts),
  which is why it is per-runtime: a restart of one workspace folder must not silence a question another is
  still parked on), because a notification expires and an unanswered dialog does not; a dialog whose extension times out on its own (pi-subagent's 5-minute ceiling) is dropped when it
  does. `Amulet: Test Notification` proves which channel the machine actually has, and now names which tier
  the current settings ask for — "expires on the server clock" or "kept until dismissed".

## Clicking a system notification raises the window

A notification centre is not a window manager: `xfce4-notifyd` was read off the wire and its entire click
vocabulary is the `ActionInvoked(id, key)` signal — no activation token (`--activation-token-fd` is accepted by
libnotify and stays empty), no `StartupId`, nothing that moves a window. So the client activates it, which is
[`src/notify/window-focus.ts`](src/notify/window-focus.ts) (`xdotool`, X11) behind
`amulet.notifyClickToFocus` (menu: **Click to focus**, default **on**). Read this before changing any of it:

- **The action is part of the argv, so the window must be known before the banner is posted.** That is one
  `xdotool search` per alert (and the reason the OS half of `deliver` is the asynchronous one). If the probe
  finds nothing — no X11, no `xdotool`, a remote window, a title it cannot match — the notification is posted
  exactly as it was without the feature: with **no action at all**. A button that does nothing, or raises the
  wrong window, is worse than no button, and a click that arrives after a window reload is simply gone.
- **An action implies an expiry.** `--action` implies `--wait`, so the posting process lives until the banner
  is gone; a `critical` banner never is, which is why {@link toSystemNotification} refuses to pair the two and
  why every clickable alert carries an explicit `--expire-time`. The waiter is `unref()`ed and bounded by that
  expiry, so a window reload or a daemon that never expires cannot leak processes.
- **The id on fd 3 is the delivery receipt, never the exit code.** Measured against this stack: expired,
  clicked and server-closed all exit `0`, and libnotify on a server it decides has no action support _posts_
  the banner and still exits `1`. So `runNotifyCommand` resolves as soon as `--id-fd` yields a non-`0` id, and
  reports the chosen action key from stdout when the waiter later exits. There is deliberately **no spawn
  timeout**: our own `SIGTERM` used to read as a refusal, so three legitimate clicks would have disabled the
  OS channel for the session; refusals are now counted only when no id ever arrived.
- **The window belongs to an ancestor, and a search result is not a window.** The extension host owns no X
  window, so candidates are `VSCODE_PID` first, then this process and its parents. `xdotool search --pid`
  returns Electron's unmapped 10×10/200×200 helpers too, so `--onlyvisible` is the filter — and for an
  iconified (therefore unmapped) window, the fallback list is only trusted when a _title_ picks one, because
  the helpers have no titles. All windows of one VS Code instance share `_NET_WM_PID`, so the title is also what
  separates two windows: `focusNames()` feeds it the alerted project's folder name first.
- **`DISPLAY` is not enough — `XAUTHORITY` must travel too**, or the server answers "Authorization required",
  which reads like a broken window manager and is really a missing credential. `wmctrl` is _not_ assumed
  (it is absent on the development machine); the activator resolves `xdotool` the same way the channel
  resolves `notify-send`, and a failed probe is retried at most three times so a Wayland session is not
  re-probed per alert.
- Verification: `src/notify/window-focus.test.ts` (candidate pids, the title rule, caching, the probe budget)
  against a fake `xdotool`, `src/notify/system-channel.test.ts` for the argv and for the fd-3 receipt against a
  real child, and `scripts/notify-probe.mjs` for the whole chain, including the finger.

## Context surgery: Amulet ships and owns a pi extension

**Omit from context**, **Edit context content** and **Revert to this message** are not RPC features (neither is stopping one
command — see the next section, which shares this bridge, its command transport and its idle-gate exception): `pi --mode rpc`
exposes a closed set of commands and not one of them mutates an existing session entry. They are reachable only
from inside the child process, so Amulet ships a pi extension — `pi-bridge/`, bundled by esbuild, loaded with
`pi -e <bundle>` at spawn (see `bridgeSpawnArgs` in `src/runtime/bridge-args.ts`, gated on `amulet.contextEditing`
and on `pi >= 1.4`). Read this before changing any of it:

- **The bridge is the only writer; Amulet is the only reader of intent.** Never append to pi's session file from
  the host (or from the bridge): a concurrent append branches off a stale leaf and silently loses the edit. The
  bridge only _proposes_ `context_edit` drafts at `turn_end`; pi writes them.
- **`context` for now, `turn_end` for later.** A durable edit cannot exist before the next turn boundary, but the
  first provider request of the next run happens _before_ any of its boundaries — so the immediate effect comes
  from `PendingStore.applyTo` in the `context` hook and the persistence from `PendingStore.drafts`. Dropping the
  hook would make an idle omission apply to the very request the user was protecting.
- **Transport is `prompt "/amulet <json>"` + a `notify` ack**, because an extension command's response carries only
  `{disposition}`. `BridgeClient` correlates by `reqId` (per bridge — N surfaces, one runtime, no double-apply) and
  `handleExtensionUiRequest` swallows the text before it can become a toast, on every surface, owned or not.
- **An omitted result is a placeholder, not a deletion.** A `toolCall` may not be left without its result, so hiding one
  output writes a replacement reading `CONTEXT_OMIT_PLACEHOLDER` and keeps the reply, its thinking and the sibling results
  in context — and in the transcript after a reload. `expandOmitGroup` therefore returns one entry for a tool result, and
  the whole turn only when the target _is_ the assistant reply (mirroring pi's own `_omitRecoveryAttempt`). The host turns
  that exact placeholder text back into an `omitted` badge and paints the original output again, so nothing a user only
  hid from the model ever disappears from their screen.
- **A pending edit must never outlive its branch.** `PendingStore.prune` forgets an edit whose target is no longer on the
  branch, as well as one the file already records: `appendContextEdit` **throws** for an off-branch target, and pi discards
  the whole boundary proposal when any draft fails — which would silently void every later turn's drafts, Amulet's and
  other extensions', for the life of the child.
- **Idle-only.** `navigateTree` throws during a run and a `context_edit` has no boundary to land in, so both the
  host gate (`bridgeGate`, the menu's `streaming` rule) and the bridge (`not-idle`) refuse mid-run.
- **Revert is `navigateTree(entryId, { summarize: false })`** — same session file, unlike `fork` (which is what
  "Branch from here" means). `summarize: true` would append content and cost an LLM call, which is exactly the
  cache argument below.
- **Cache rule (this one is load-bearing):** the bridge registers _no_ tool, prompt section or system-prompt edit,
  so its presence costs one prefix that never changes. A **context edit** is a cache _event_: it changes bytes
  behind the head, so the provider re-prefills everything after the edited entry — say so in any dialog that makes
  one. A **revert** re-prefills strictly less, because what it retains is a shorter prefix of what was already
  sent, and the abandoned tail is never re-sent.
- **The transcript shows the truth.** `get_messages` answers with the model-context projection, in which an omitted
  tool result carries the placeholder and a replaced one is indistinguishable from the real output — so
  `restoreOmittedToolResults` substitutes or re-inserts the original text from the session file
  (`readBranchContextEdits`) and the badge comes from the `contextEdits` push. Anything sent _back_ into the run
  (Quote, Reply, an edit's initial text) reads the untouched value in reducer state, never the badge.
- **A provisional badge belongs to a session file, not to a surface** (`src/webview/context-edit-views.ts`): N surfaces
  share one runtime and only the requester sees the ack, so the pending list is shared and retires itself when the durable
  record arrives. A refusal is posted **once** — a transient `not-idle` painted permanently onto a card is its own wrong.

## Stopping one command is not aborting the turn

A `bash` call that will not return is the one thing Amulet's Stop button could not do anything about: pi 1.5.0 has **no per-tool
cancellation**. `abort` (RPC), `AgentSession.abort()`, `Agent.abort()` and `ctx.abort()` are all the same run-level control — the
per-turn `AbortController` at `pi-agent-core/agent.js:814` — and its signal is what every executing tool holds, so pulling it ends the
turn, the tool, and a subagent's whole run with it. `abort_bash` is not a per-tool command either: it aborts the `_bashAbortControllers`
set that only `executeBash()` (the `!` shell) ever fills. What a hung command _does_ have is a process: pi's shell tools
`spawn(shell, [...args, command], { detached: true })`, so the command leads its own process group, and signalling that group is a stop that
touches nothing else. Read this before changing any of it:

- **The transport works _because_ it is an extension command.** `AgentSession.prompt()` says "Handle extension commands first (execute
  immediately, even during streaming)" — which is what makes `/amulet {"op":"stop",…}` reachable while the run is parked on the hang. A
  `steer` would not do: a steer waits for a turn boundary, and the hang is exactly what prevents one. `stop` is therefore the one op in
  `shared/bridge-protocol.ts` that must **not** be behind the bridge's `!ctx.isIdle()` gate (contrast the surgery ops).
- **The bridge is the only side that can name the target, so it is the only side that names it.** The webview sends a `toolCallId` and a
  note; the command text — which is what the process is matched on — comes from the bridge's own `tool_call` hook. Never let the host or a
  surface restate it: the aim of a `SIGKILL` must not be client input (the rule `prompt-resource.ts` applies to paths, applied harder).
- **Match on the command text, never on the program name.** bash replaces itself for a single simple command, so a hung `make world` is a
  process called `make` with nothing named bash left in it — a "find the shell" filter fails on precisely the commands this feature exists
  for. The set is restricted by _parent_ instead: only a direct child of the bridge's own pid can be a tool call's process. Age narrows the
  set only when the table has an epoch base (`ProcessTable.timeBase`; Windows CIM has none), and an empty age pool is a **refusal**, not a
  guess.
- **The fallback aim needs an only child _and_ an only call.** When the command text matches nothing (another extension rewrote
  `input.command` after the hook ran), the bridge may take the one process it can blame — but only while `StopBoard` holds **one** live
  call, because pi runs a batch's calls concurrently and two live calls means two plausible owners of that shell. `planStop` takes the count
  for exactly this reason, and `candidates`/`liveCalls` travel on the ack (`ToolStopEvidence`) so a stop that looked wrong is auditable after
  the fact. `matched: 'single-shell'` is what an honest guess is allowed to say about itself.
- **A group kill requires a group leader.** `process.kill(-pid)` is right only when `pgid === pid`; pi spawns its shells detached precisely so
  that is true. Without that check, a misread table would signal _pi's own_ process group and kill the runtime along with the command.
  `signalProcess` re-checks the parentage rather than trusting `planStop`, and the escalation to SIGKILL is decided against a **fresh** table
  (pids are recycled inside the 1.5 s grace) and only when some member of the target's group is still alive — a leader that obeyed SIGTERM
  can leave a worker behind, which is the hung build with its own toolchain this feature exists for. Windows has no such politeness:
  `process.kill` there is `TerminateProcess`, so it sends one SIGKILL and reports one, rather than claiming a TERM that never happened.
- **Reading the process table is one `ps`, not a `/proc` walk.** This runs synchronously inside the process that is streaming the model's
  response and servicing the RPC pipe, and walking `/proc` from JavaScript is two file reads per process on the machine. `/proc` survives as
  the fallback where `ps` is missing (and is the more accurate of the two where it runs).
- **The note is promised before the signal leaves.** A command that dies instantly would otherwise have its result pass the `tool_result`
  hook unannotated, and the model would read a bare exit code — which reads as a crash and invites the same 50-minute command again. That
  annotation is the _only_ channel that reaches the current turn: a run not aborted by the signal is indistinguishable from a command that
  simply failed. `shared/stop-command.ts` owns the sentence, in pi-gate's vocabulary (`Stopped by user with note:` beside its
  `Allowed/Blocked by user with note:`), because both extensions annotate the same result and the reason dialog previews the real text.
- **Nested calls work, which is the point.** A subagent's child session runs with **zero extensions**; its shim forwards every call back
  through `ctx.executeTool`, so the parent's `tool_call`/`tool_result` hooks see it as `<subagentCallId>/<n>` and the process is a child of the
  same pid. Stopping it ends that command and the _subagent continues with what it learned_ — verified by `node scripts/stop-probe.mjs` with
  `NESTED=1`, which is the case that motivated the whole feature (one hung command spending a child's entire time budget).
- **Two Stop controls, two icons, one gate.** `card-menu.ts` owns the wording so a card and a nested row cannot
  disagree: the command stop is offered only for a live shell call with `bridge.capabilities.toolStop`, and the
  run-level control stays as **Abort this turn** (`LuOctagonX`). A nested row deliberately gets no abort control — it
  does not own the run.
- **One gate, read twice: by the render and by the click.** `stopGateOf(eligibility, inFlight)` is computed once in
  `stop-actions.tsx` and both consumers take their answer from it. This is a rule because of what came before it:
  the handler asked a _second_ question of a _second_ function and passed a literal for "is a stop already in
  flight", so the handler refused every press, the buttons posted nothing, and every pure rule around them kept
  passing its own test. A gate whose "in flight" input is optional is how that survives typecheck — `inFlight` is
  required now, and the value is the store's, never a caller's guess.
- **The ack comes back to the card, in both directions.** `toolStopResult` (`shared/protocol.ts`) is what retires
  "Stopping…": the call settles in milliseconds, so a card cannot tell _stopped_ from _refused_ without it, and a
  refusal that only ever reached a VS Code toast is the experience this feature was reported as broken for. The
  refusal stays on the control (`.is-refused`, its tooltip carries the bridge's sentence) until the human presses
  again; the toast rides along because the hanging card may be off-screen. State lives in
  `webview/src/stores/tool-stop-store.ts`, keyed by call id like `context-surgery-store.ts` — two surfaces, one
  control, one answer. No timer guesses how long a `SIGKILL` takes; only the **abort** control still has one, since
  `abort` has no ack of its own. `turn_end` clears the board, because a run that aborted gets pi's own error result and never runs `tool_result` — and a stale
  `startedAt` **widens** the next aim rather than narrowing it.
- Verification: `pi-bridge/tool-stop.test.ts` (the aim against synthetic tables), `pi-bridge/process-tree.test.ts` (a **real** detached shell:
  group kill, grandchildren, exec'd command), and `scripts/stop-probe.mjs` for the whole chain against a live child.

## Stopping a subagent is a different extension's lever

A hung command inside a subagent is stoppable with the machinery above, because that command really is a child of the runtime's own
process. A subagent that hangs _elsewhere_ — a provider request that never returns, an in-process tool, a budget dialog nobody answers —
is not, because **the child is not a process at all**: `pi-subagent/child.ts` builds an in-process `AgentSession` (`createAgentSession`) and
its nested calls run on the parent's own tool pipeline through `ctx.executeTool`. So there is nothing to signal, and the only lever left was
`abort`, which ends the parent's turn with the child's. The bridge cannot invent one; the extension that started the child can.

- **The API is a well-known symbol, and that is the whole transport.** pi loads each extension as its own module graph, so the bridge cannot
  `import` from pi-subagent — and must not want to, since the bridge loads on every runtime, with or without that package. What they share is
  one process, so pi-subagent publishes `{ version, running(), stop(request): Promise<…> }` at `Symbol.for("pi-subagent.stop")` **at load** and
  `pi-bridge/subagent-stop.ts` is the client's declared mirror of it, checked at the boundary: a shared _name_ is not a capability, so the
  version and the shape are verified before a click becomes somebody's `abort()`. Two keys on the pi-subagent side, deliberately: the
  published one holds exactly the callable API (a wrapper there reads as "no API here" forever), the private one holds the live-run map that
  has to outlive a `/reload`.
- **Addressed, never broadcast.** `stop` takes the id of the `subagent` tool call the human is looking at and refuses anything else — including
  "whatever is running now", which is the fallback a tired user would want and the one thing that could end a child they did not point at.
- **A human answers for a stop, always — `answered` says who.** Stopping a child is the extension's own decision rule, not a caller's to
  waive, so a request that arrives with nobody asked gets a dialog (`pi-subagent/stop-dialog.ts`) and **only an explicit "Stop it" ends it**:
  "Keep it running" leads the option list (a stray Enter must not destroy a report still being written), and a dismissed, timed-out or
  un-drawable dialog answers `not-answered` and leaves the run going. `answered: true` is the truth for both Amulet controls — an explicit press
  on a control that names the run it ends — and it exists so the human is not asked twice for one decision. `stop` therefore _resolves_: the
  child keeps running while the question is open, because there is no pause and a slow answer should not throw the work away.
- **The caller owns the sentence.** The bridge formats the note (`stopRunNoteText`, same `Stopped by user…` vocabulary as a command stop) and
  pi-subagent only _places_ it: line 2 of the model-facing result, plus `details.stoppedBy` so the card can say `stopped by you` — the note
  itself is stripped from the card's report by `cleanReport`, which is why the flag has to travel in `details` at all.
- **Taken at composition, not at the click.** `liveRun.takeStop()` runs where `composeResult` is called, so a stop that raced the child's own
  report still lands on the report instead of looking like a run that ended itself.
- **Capability-gated like everything else here:** `hello` answers `subagentStop`, asked at probe time rather than at bridge load, because pi's
  extension load order is not a contract. No API ⇒ no button ⇒ the human has the controls the runtime can honour.
- Verification: `pi-subagent/__tests__/stop-api.test.ts` + `stop-dialog.test.ts` (address rule, ask rule, reload survival, one-reader reason)
  in the other repo, `pi-bridge/subagent-stop.test.ts` (the mirror's refusals) here, `node verification/rpc-stop-ask.mjs "Keep it running"` /
  `"Stop it"` for the dialog across the wire (with `verification/stop-client.ts`, a client that does _not_ claim an answer), and
  `STOP_RUN=1 node scripts/stop-probe.mjs "note"` for Amulet's own answered click — which needs the local pi-subagent in front of the copy your
  settings autoload: `WITH_EXTENSIONS=…/pi-gate/index.ts:…/pi-subagent/index.ts` (colon-separated, and it implies `--no-extensions`). The probe
  arms the stop on the child's first nested call so the evidence is a run with turns to lose; what must come back is an ack naming that call,
  the note on line 2 of the parent's `subagent` result, and `agent_settled.aborted === false`.

## What a subagent card is allowed to know

A subagent is not a process and not a session of this runtime: `pi-subagent/child.ts` builds an in-process
`AgentSession` whose token deltas never reach the RPC pipe. So the **only** thing Amulet can render about a
child is what the parent's tool call carries — `tool_execution_update.partialResult.details` while it runs and
`tool_execution_end.result.details` (and, after a reload, the settled `toolResult` row's `details`) once it does
not. Read this before adding anything to that card:

- **Amulet reads the payload, never the child's files.** `webview/src/components/exec-view/subagent-calls/subagent-details.ts`
  is the sole reader: it narrows an unknown payload and returns null for anything that is not a subagent report,
  so a renamed or third-party subagent tool degrades to a plain card instead of a wrong one. An older
  pi-subagent that reports no field simply gets no control — the card must never invent a state it was not told.
- **The two repos share a field-name contract, not a module.** The extension lives in `../pi-disciple/pi-subagent/`
  (`card/details.ts` is its side of the same truth, and it is editable — Amulet's features are a legitimate reason
  to extend it). Nothing imports anything; `details` is the interface. Extending it means a change in each repo and
  `npm test` there plus `pnpm test` here.
- **Thinking arrives as a bounded trail, and that is the whole design.** `details.reasoning = { turns: [{ turn, text }], truncated }`
  (pi-subagent `reasoning.ts`: newest turns kept, per-turn clip, `truncated` says something fell off). It rides the
  same `details` object as the heartbeat because `progressDetails` is recomputed from **cumulative** state — a one-shot
  delta would be dropped by the parent's 2 s throttle and lost forever, while a re-sent trail is idempotent. Thinking
  costs no budget and no extra provider call, which is the only reason it is worth the bytes. The transcript is the
  complete record, and the truncation note says so.
- **Thinking is its own section, never a row among the calls.** A nested call is identified to Amulet by pi's
  `<parent>/<n>` id and a thinking block has no such anchor, so anything that interleaved the two would be guessing
  at an order. The child's own turn number is the honest relation available, and it is printed on the row.
- **`details.phase` is the live state, `details.exit` is the settled one, and the footer shows both.**
  `subagentStatusOf` owns that wording (`Thinking…` / `Calling bash…` / `Writing…` / `Writing the final report…`, then
  `Done` / `Timed out` / `Out of turns` / … — never a raw exit token, which nobody reads at a glance). `finalReport`
  means pi-subagent's guaranteed-report turn, i.e. the child is writing the answer, which is the one thing a reader
  of a long run wants to know. `writing` is the weaker "a message is streaming with no call in it yet". The footer is
  `--amulet-fg-muted`, **not** `--amulet-fg-faint`: it is the card's own outcome statement and the faint tier sank into
  the card background on a dark theme.
- **`details.generated` is the measured speed a subagent card shows, and it is the model's own.** pi-subagent sums
  `usage.output` and the per-response `durationMs` (pi stamps request start → response end) of every child response that
  reported **both** halves, so the ratio leaves out the tools the child waited on. `details.tokens` is the whole bill — a
  prompt re-sent every turn is most of it — and `elapsedMs` is wall clock, so dividing either by the other gives a number
  that looks like throughput and is not. `subagent-rate.ts` differentiates the pair over a trailing span of _generation_
  time and falls back to the whole run (which is what a card that mounted mid-run, or after it, can honestly say);
  `use-subagent-rate.ts` folds it **during render**, because the payload carries its own clock, a meter that ignores an
  unchanged counter is idempotent, and an effect would never run in the card's server render. An older runtime that
  reports no field shows no rate — never `0 t/s`. Verification: `subagent-rate.test.ts`, `subagent-calls.test.tsx`, and a
  live child's `tool_execution_update` carrying `details.generated: { outputTokens, ms }`.
- **The card is now allowed to know the response in flight.** `details.stream` (mirror: `SubagentStream` in
  `shared/protocol.ts`; producer `pi-subagent/streaming.ts`) is the response streaming _right now_: `ms` from the request
  start, `decodeMs` from the first token, the characters and tokens so far, `estimated` (the provider had named no count,
  so the number is a ±2× character estimate), the `channel` that last produced output (`thinking` | `text` |
  `toolCall`), the `tool` while a call is being typed, and the newest `tail`. It is **absent on a settled card**, and
  between responses only the prose a response ended on is still there (the bullet below), arrives at most once per second, and a 2 s keep-alive may re-send the last
  snapshot — so a sample can be up to 2 s stale, which is one more reason the reader divides `decodeMs` and never an
  arrival interval. Four rules the reader holds:
  - the live figure is `outputTokens / decodeMs` (the runtime's decode window, prefill excluded), shown only while the
    card runs and with a leading `~` when `estimated`; below the producer's own floors (1 s, 10 tokens —
    `pi-subagent/card/details.ts::formatRate`) it stays silent and the windowed maths over `generated` answers, which is
    what makes a child's FIRST response show a rate ~1 s into it instead of after two responses finished;
  - `stream.outputTokens` is **never** folded into the `generated` series: the estimate can land above the provider's
    later measured count, which would step the series backwards and wipe the meter's history;
  - two `stream` samples are **never** differentiated across a response boundary: the counters reset per response and
    `turn` is a hint, not an identifier — `liveDecodeRate` is stateless so this cannot happen by accident;
  - the `tail` goes where its `channel` says — the live entry of the Thinking section (numbered with the stream's own
    `turn`, marked `is-live`, a pulse for a glyph), a `calling <tool>: …` line (`writing a call: …` when no name has
    arrived — the card invents none), or the running report's preview — and **never** interleaved into the nested-call
    list, which is anchored by call ids a thought or a sentence does not have.
    `details.usage` is the bill over the **finished** responses from the first one on, so a running card shows a growing
    cost; `subagentTokensText` prints `details.tokens` when the runtime pre-formatted it and the same sentence computed
    from `usage` when it did not.
- **A live tail is one line, never a page.** The card collapses the tail with `subagentTailLine()` — whitespace
  folded, then clipped from the **front** to the newest 200 characters, because on a live line the newest characters
  are the point — and CSS ellipsizes whatever the box cannot hold. A multi-line `StreamWindow` over the same text was
  built and **measured worse**: inside a card that is itself a row of a conversation, a box of arriving prose hides the
  one thing the reader wanted (what the child is writing _this second_) behind rows that were interesting a moment ago.
  The producer still ships a page (`pi-subagent/streaming.ts::STREAM_PREVIEW_CHARS = 1_200`) and the card prints the
  newest line of it; do not re-window it here. The live thought row follows the same rule to its end: it is
  **title-only** — the folded tail IS its one line, so a body under it would repeat the one-liner in a second box —
  and the full text arrives with the settled trail row, which is the one that opens.
- **A running nested row stays a row.** A row is one ellipsized line and its body waits for the call to return: the
  settled `resultText` behind the disclosure, and nothing at all for a tool the runtime reports nothing about while it
  runs (`read`, `edit`, a third-party tool). A shell's output _does_ arrive early on `tool_execution_update` (verified
  against a live child: 7 output-bearing updates for one nested `bash`) and a `write`'s `args.content` is complete at
  `tool_execution_start` — but drawing either inside the row is the same experiment as the bullet above, and it is not
  done. A running `write`'s arguments are not yet a change either, so its row is not even openable until it settles.
- **A response's prose survives its response; a thought and a call do not.** `end()` in `pi-subagent/streaming.ts` keeps
  the `text` tail (labelled `ended`, because a cursor belongs to characters that can still change) since a child's answer
  usually lands between two progress events, and drops the thinking tail (the reasoning trail has it) and the call tail
  (`tool_execution_start` brings the row that owns it). Amulet does not read `ended` — a one-line preview carries no
  cursor to withhold — but the field stays mirrored in `SubagentStream` because the runtime really sends it. Two rules
  make the survival real rather than theoretical, and both are the producer's:
  - **The boundary is an event, not a tick.** `emitProgress` floors progress at `LIVE_PROGRESS_TICK_MS`, and a response's
    `message_end` arrives milliseconds after the sample that carried its last characters — so `index.ts` forces the emit
    whose `ended` flag _changed_. Without that one frame the survived page exists in the tracker and never reaches a card.
  - **A closed block is a receipt, not a live signal.** `offer()` ignores the channel of an `*_end` event whose channel
    is not the one being shown, and never wipes the tail for one: pi closes its content blocks in an order the deltas
    did not follow — the captured `thinking_end` of block 0 arrived after the `text_delta`s of block 1 — so believing a
    receipt switched the card back to a finished channel and emptied the page that was about to survive. The tool name a
    closing event carries is still read, because that is the one fact it adds.
  - **An ended response stops its own clock.** `ms` and `decodeMs` of an `ended` sample are measured to the boundary, not
    to the caller: a response that wrote six tokens and then ran a minute-long build would otherwise be printed as a
    token a second, and `liveDecodeRate` is _preferred_ over the `generated` series. A card reading a stale pair gets the
    response's true final rate instead.
- **A finished file call shows its change.** `changesOf()` gives the patch a settled row draws when it is opened: a
  `write`'s body as additions, an `edit`'s replacements — the parent card's `PatchView`, in the row's indent. A
  `write`'s own result is a receipt ("Created x with 119 lines"), never the file, so without this the card could not
  answer what the child put on disk. It is gated on the call having finished, which is also what makes the row
  openable: no change, no disclosure.
- **One window component, two surfaces.** `StreamWindow`
  ([`webview/src/components/exec-view/stream-window/`](webview/src/components/exec-view/stream-window/)) is the single
  owner of the sliding-window rules — censor the whole text before the cut, key rows by their place in the window so a
  tick reuses DOM, count _characters_ for the follow, and grab or blink only while `growing` says characters can still
  arrive. A streaming `write` body and a `bash` command being typed are its two callers, and each keeps its own box,
  face and prefix (`+ `, `$ `). Its row count is the box's, and a window larger than its box is a scrollbar where a
  fold note should have said the truth. A subagent card is **not** a caller (see the one-line rule above).
- **A nested row keeps the file name.** The path is split by `splitPath()` exactly like the card header — the directory
  takes the ellipsis, the name keeps its characters, and the `:120-161` window travels with the name. A nested row is the
  narrowest place in the transcript, so the old single ellipsized span cut the one half that identified the call.
- **The artifact links are addressed by tool call id (plus which artifact), never by a path.** pi-subagent writes
  up to three files per run — the child transcript (`<parent sessionDir>/subagent/<stamp>_<id>.jsonl`, whole thinking
  included), its harness log (`<tmp>/pi-subagent/…jsonl`, when `subagent.debugLog` is on), and the report spilled beside
  the transcript (`<transcript>.report.md`, only once the run settles: `composeResult` writes it, `progressDetails` never
  reports it) — and names each one it wrote in `details`. The card links exactly the ones `details` named (`subagentArtifacts`
  in the reader), and the host records the paths in `src/webview/subagent-logs.ts` from the events it forwards and from
  every history snapshot it pushes; `openSubagentArtifact(toolCallId, kind)` resolves that pair against the record and
  re-checks the file (`isReadableArtifact`: an existing `.jsonl`, or `.md` for a report) before `vscode.open`, because
  retention (`subagent.keepTranscripts`) deletes the reports along with the transcripts and may have eaten the file since
  the card was drawn. Letting the surface name the file would be a request to open whatever a webview asks for — the rule
  `prompt-resource.ts` applies to template paths.
- **Every repeated control takes a class.** `.ctl-row-copy` (one per nested call, in the row's action cluster, which is a
  _sibling_ of the `role="button"` row — see the ARIA note in `subagent-calls.tsx`) and `.ctl-subagent-artifact` (up to
  three per card, one per artifact the run reported, and cards repeat). `docs/ui-controls.md` lists both.
- Verification: `subagent-details.test.ts` (the payload reader, the status vocabulary, the one-line clip),
  `subagent-calls.test.tsx` (what each state puts on screen, including the two-half path and which rows the preference
  opens), `webview/src/store.test.ts` (the trail crossing the wire on both an update and a settled
  result), `src/webview/subagent-logs.test.ts` (the host's path record). On the other side, `pi-subagent/__tests__/reasoning.test.ts`
  owns the clipping and the ordering of the trail.

## Managing MCP means editing `mcp.json`, because pi exposes nothing else

A `codemode` MCP server that registers 250 tools is the context problem this feature exists for, and pi 1.5.2 gives
a client **no programmatic way** to turn one down: `docs/rpc-commands.md` has no `mcp` command, the ExtensionAPI only
_adds_ servers to the current session (`pi.registerMcpServer` / `getMcpServers` — file-configured servers never appear
there), the built-in MCP extension publishes nothing on a shared symbol (no `Symbol.for`, unlike pi-subagent's stop
API), and `pi mcp` does add / remove / list / login / logout — no enable, no disable, no scope, and `pi mcp list`
_connects_ to every enabled server, which is not something a dialog opens for. So **the two `mcp.json` files are the
interface**, exactly as they are for pi's own `/mcp` TUI, and `shared/pi-mcp.ts` mirrors pi's reader and writer rather
than paraphrasing its docs. Read this before changing any of it:

- **Two files, and only these.** `<agentDir>/mcp.json` (global — `resolveAgentDir`, the same rule the packages dialog
  uses) and `<cwd>/.pi/mcp.json` (project). The project file is read **only for a trusted project**, decided by
  `resolveProjectTrust` — and `.pi/mcp.json` is itself in `TRUST_REQUIRING_PROJECT_FILES`, so a folder whose only
  trust-requiring file _is_ that file has no stored decision and counts as untrusted: no project rows, no project
  scope, no project writes. `mcpFingerprintOf` counts only what pi would actually read, so a file pi ignores can
  never manufacture a pending reload.
- **A project entry with no `command`/`url`/`type` is an override**, not a definition: it replaces only `enabled`,
  `exposure` and `toolExposure` of the global server of that name and keeps everything else — including `env`,
  `headers` and `auth`. That is why the dialog's project control copies _the state_ and never the entry: a project
  file must not end up holding a credential it did not create. `isMcpServerOverride` is that rule.
- **Defaults are deleted, not written.** `enabled: true` and `exposure: "codemode"` remove the key, so the file keeps
  saying only what a human chose — but an **override** is exempt: it replaces the global entry, so it must state the
  default explicitly or it would silently inherit whatever the global file says next month (`keepDefaults`).
  `patchMcpServerText` preserves unrelated keys, key order and the file's own indentation, refuses rather than
  inventing an entry, and lands through a temp file + rename (`writeTextAtomic`) because pi reads this file at every
  `session_start` and a half-written config is a server that quietly never connects.
- **Nothing is applied until a reload.** pi connects a session's servers at `session_start` (`docs/mcp.md`: "Run
  `/reload` after adding, removing, or changing a server outside the session"), so a toggle is a promise about the
  _next_ start, and the dialog says so with `reloadRequired` — `mcpBaseline` (taken where `packageBaseline` is taken:
  at `connect()` for a runtime this surface has not seen, and on the transition into `ready`) against what the files
  say now. The two baselines stay separate because a package edit is not an MCP edit, and **Reload pi** is
  `reloadPiRuntimes()` — the same respawn, which **resumes the session**, so reloading a server never costs the
  conversation.
- **Where a click writes** follows pi's `saveConfig`: the override if one exists, else the file that defines the
  server, unless the human asked for the project (`inProject`, offered only for a global server with no override in a
  trusted folder). Once an override exists every later change lands in it — which is why such a row shows a
  `project override` badge and no second scope control.
- **There is no undo for an override, deliberately.** pi's own `/mcp` menu can only set a value _inside_ an existing
  override; deleting one is ambiguous with a server the project itself defines. So this dialog has no delete, no add
  and no credential editing at all — every operation is a value pi itself writes, and `toolExposure` is carried across
  untouched so a hand-tuned per-tool table survives every click.
- **Exposure is the control that answers "250 tools in my prompt".** `codemode` (default: scripts only) / `deferred`
  (loaded by `tool_search`) / `direct` (declared to the model) / `hidden` (registered, unreachable): nothing is turned
  off, the tools simply stop being declared. Amulet offers all four; pi's TUI menu lists three because `hidden` is
  missing from its `EXPOSURE_DESCRIPTIONS` even though it is a legal `McpExposure`.
- **A row states files, never connections.** No "connected", no tool count, no "needs sign-in" — those live in the
  child and never cross the RPC pipe. An entry pi would skip (bad name, `sse`, no transport, a `-`/`_` namespace
  collision) is listed anyway with pi's own sentence, because a server pi refused to load is the main reason a human
  opens this dialog. And unlike context surgery or either Stop, none of this needs the bridge or a capability probe:
  it works against any pi that reads `mcp.json`.
- Verification: `shared/pi-mcp.test.ts` (every rule pinned to a line of pi's code), `src/mcp/mcp-service.test.ts`
  (real temp files, both scopes, the trust gate, no temp-file litter), `node scripts/mcp-probe.mjs --cli` (byte-for-byte
  parity and the real `pi mcp list` against the installed runtime).

## A streamed reply is chunked only when asked

`pi --mode rpc` emits one `message_update` per token, and `ChatBridge` forwards each one the moment it lands. That
is the faithful reading of a stream, and it is also the whole cost of a long answer paid many times a second: one
`postMessage`, one reducer pass over the message list, one render wave through the `useChatState()` subscribers, and
— for the paragraph that just grew — a fresh `react-markdown` parse of **the entire block**, which the library does
not cache (its sync `Markdown` rebuilds the processor on every call). **Reduced motion** (`amulet.reducedMotion`,
menu: **Reduced motion**, default off) folds consecutive deltas of the same content slot together and hands them over
on a `STREAM_PACE_MS` cadence instead. Read this before changing any of it:

- **The pacer is the only thing that may move time, and it never reorders events.** A fragment is absorbed only by
  the queue's _last_ entry, and only when it is the same delta kind (`text_delta` / `thinking_delta` /
  `toolcall_delta`) for the same `contentIndex`. A `*_start`/`*_end` therefore queues in place, and **every**
  non-`message_update` event — `tool_execution_start`, `turn_end`, `agent_end` — flushes the queue first, so no
  surface can ever see a delta land after the event that followed it on the wire.
- **Per surface, not per runtime.** One child fans its events out to N bridges and each has its own pacer, because
  what has to stay cheap is that webview's render. And **nothing is mutated**: the event object is shared by those
  N bridges, so a merged fragment is always a new object.
- **Folding is legal because the reducer only appends.** `applyAssistantEvent` concatenates a `*_delta` into its
  block, so one folded delta and the tokens it replaced build the same blocks. That is a test, not an argument:
  `src/webview/stream-pacer.test.ts` replays a wire-shaped stream through the webview reducer twice — raw and paced
  — and compares the transcripts.
- **`message_end` is still the runtime's own payload**, so a folded delta that was somehow wrong is corrected the
  moment the message ends. `usage` on a merged event is the **newest** one, or the context meter would read a chunk
  behind.
- **The switch is live mid-answer.** `postConfig()` is what paces the stream (`setEnabled`) and it runs before the
  config echo, so the menu, the Settings editor (`REDUCED_MOTION_KEY` in the watcher) and a reconnect all apply to
  the next chunk; turning it off flushes what was queued rather than stranding a tail. `detach()` _drops_ the queue
  instead — a surface that is re-binding gets `pushSnapshot()`, not a stale fragment of the old child.
- **What it does not do:** it does not touch the run, the session file, or anything sent back to pi. The only
  observable cost is that a token can appear up to one interval late, and that `firstTokenAt` — and with it the
  throughput readout's time-to-first-token — is stamped at the first _chunk_.
- The webview half of the same path is **always on**, not a mode: `MdRender` parses through `useDeferredValue` with
  a memoised element, so the parse runs in an interruptible pass and a paragraph whose text did not change is never
  re-parsed; `ExecBlock` is memoised so a card whose call is not the one typing stays unrendered; and the transcript
  follows the bottom once per frame instead of once per delta.

## A tokens-per-second readout is measured on the runtime's clock

Both throughput figures — the **`D:` of the "Working" indicator** and the subagent card's `t/s` — divide output tokens
by some interval, and there are two intervals available: the runtime's and the client's. They are not interchangeable,
which is the whole reason Amulet's number used to read lower than a provider's dashboard. Read this before touching
`progress-bar/token-rate.ts`, `turn-meter.ts` or `subagent-rate.ts`:

- **The wire does carry the runtime's clock.** `message_end.message` arrives with `durationMs` — pi's monotonic
  request-start→response-end span, beside `usage` and `timestamp` — verified against a live 1.6.1 child
  (`scripts/rpc-probe.mjs` capture). The store keeps the pair as `UiMessage.generated` (via `generatedOf`, which needs
  **both** halves: `usage.output` with no duration is a numerator with no denominator, and a deferred response has no
  duration at all). It is absent while a response is in flight, because that is when the runtime reports it.
- **`durationMs` is not decode time.** It contains the prefill, and a prompt re-sent to a large context is most of a
  short response: a measured call wrote 29 tokens in 6 598 ms, which is 4.4 t/s on the raw pair and 60 t/s once the
  measured time-to-first-token is subtracted (`generationMs`). Subtracting it is the single largest correction in the
  feature. The floor in `generationMs` exists because a response whose first token _is_ its whole span would otherwise
  divide by nothing.
- **`CHARS_PER_TOKEN` is a starting value, never the answer.** The same model was measured across one session at 4.9,
  3.3, 3.9 and 6.1 characters per output token (dense command JSON on one side, prose on the other), so a fixed
  constant is wrong in both directions by up to 2×. `countOutputTokens` therefore _calibrates_: between two `usage`
  reports of the same message the runtime has named the tokens and the client has counted the characters, and that pair
  re-rates the estimate — carried into the next message of the run rather than restarted.
- **A live client number is biased low and cannot be corrected.** The window's denominator is the interval between two
  _arrivals_: network, the stdio hop, the pacer, and React are all inside it. That is why the window is a **seed** — it
  starts from the run's measured figure (`fold` + `measuredRate`) and is clamped to `WINDOW_TRUST` (2×) of it, so an
  estimate can move the readout but cannot outrun what the runtime actually reported. Measured end to end on the local
  provider: the model wrote at 63–70 t/s, the raw pair said 7.1–66 depending on the prompt, the old uncalibrated window
  said 38–52, the meter says 41–55 and anchors the next call at the measured figure.
- **A child's deltas never reach the pipe to sample,** so pi-subagent ships the summed pair instead
  (`details.generated`) and, since the response in flight, its live sibling (`details.stream`): while a child writes,
  the card's figure is `stream.outputTokens / stream.decodeMs` — the runtime's own decode window, prefill excluded, with
  a leading `~` when `estimated` — and between responses it falls back to the windowed maths over `generated`. See
  "What a subagent card is allowed to know". The two measured shapes are one type (`GeneratedTokens` in
  `shared/protocol.ts`) with two documented scopes: per response on a message, per run on a card; `SubagentStream` is
  the third, in-flight one, and it is never mixed into the cumulative series.
- **The "Working" bar does not go silent for a child.** While no assistant message is streaming and exactly **one**
  `subagent` call runs, the bar shows that child's figure: `use-token-rates.ts` reads the running tool's payload
  through `resolveSubagentCard` + `measureSubagentRate` — the card's own maths, no second measurement, no change to
  `turn-meter.ts`. A turn whose only worker is a child used to print no rate at all for the whole run, which reads as
  a hang. Two children at once ⇒ no figure, because the bar carries no label to say which one it means.
  Verification: `use-token-rates.test.ts` (the selector), `subagent-rate.test.ts` (the live window and the fold
  order).
- Verification: `token-rate.test.ts` (calibration, prefill subtraction, the refused halves), `turn-meter.test.ts` (fold
  once, fold only what it watched, weighting, the clamp), `store.test.ts` (the pair off the wire and off a reload), and
  the scratch harness `tmp/rate-check.ts` (gitignored; bundle it with esbuild and it drives the real meter against a
  live child, printing the runtime's figure beside the meter's).

## The corner jump controls hide so the transcript can be read

Two buttons at the bottom-right of `#chat-log` — **Jump to previous prompt** and **Jump to bottom** —
are the mouse route back through a long session. They are webview-only, need no host message and no
bridge: the log already owns the scroll position, and they ask it for a jump. Read this before
changing any of it:

- **The scroller is the only jumper, and it holds two separate bottom states.** `EntryList` publishes one
  handle (`stores/turn-nav-store.ts`: `scrollToTurn`, `scrollToPreviousPrompt`, `scrollToTop`,
  `scrollToBottom`) because that element also owns `stickToBottom`. A jump that ignored the follow would be
  undone by the next streamed token, and the one jump _to_ the newest row is the reader rejoining the stream
  — so only that one takes the follow back. Never scroll the log from a surface. `stickToBottom` is _should
  the follow run_; a separate `reportedAtBottom` is _what the scrim and the corner were last told_, and
  `onScroll` compares against the latter. Sharing one ref is the bug: a smooth hop upwards starts at the
  bottom, so its own first scroll event reads `atBottom`, disagrees with the follow the jump just cleared,
  and re-arms it — mid-reply, `followToBottom` then cancels the jump on the spot. The mirror case: an
  instant jump to the bottom pre-sets the follow, so its scroll event reports nothing and the composer's
  scrim stays stuck on the reply the reader asked to land on.
- **The rule is a pure function, so a control cannot offer a jump it would refuse.**
  `entry-list/jump-controls/jump-targets.ts` answers "which head is above the view" in the log's own
  document space (`rect.top - logRect.top + scrollTop`), and the same predicate decides both whether the
  button exists and where its click lands. "Previous prompt" is the **nearest** head above the top edge,
  so the first click from the middle of a reply reveals the prompt that started that reply (the question
  the reader is working through) and each further click walks one back. A slop of `HEAD_SLOP_PX` keeps a
  head that merely crossed the edge from being its own "previous prompt" — that click would move nothing.
- **Right-click is the long trip.** Going to the head of the transcript is a second gesture on the same
  control, because a reader two hundred messages deep who wants the first thing they ever typed should
  not click a hundred and forty times. The control lives outside `#chat-log`, so `preventDefault()` is
  all it takes: the transcript's own context menu never sees the event.
- **Hidden has to mean `pointer-events: none` on the container, not on the buttons.** The corner is
  transcript, and `opacity: 0` does not remove hit-testing: a faded-out control still owns its box, so it
  swallows the click that lands in the flex gap between the two buttons and kills a selection drag started
  there. `pointer-events` is inherited, so `none` goes on `.jump-controls` and `auto` comes back on `.btn`
  alone. A keyboard reader reaches the pair through the tab order, where `:focus-within` is the reveal — which
  is also why `&:focus-visible` has to re-paint the focus halo the variant's own `box-shadow` outranks.
- **A coarse pointer gets the pair always up.** There is no hover and no resting pointer on a touchscreen,
  so `@media (pointer: coarse)` leaves the pair visible and tappable; the hook ignores `pointerType ===
'touch'` rather than pretending a tap has a position near something.
- **Proximity, not a padded hit-target.** `hooks/use-pointer-proximity.ts` asks whether the pointer is
  inside `hotZone()` — the control's box reached out by `PROXIMITY_PX` — instead of laying an invisible
  oversized hover pad over the corner, which would have been the same obstruction in another form. The
  zone deliberately does **not** reach down: the composer hangs there, and a reach over the Send button
  would reveal the pair every time a hand went to submit. Entering needs the zone and leaving needs it
  grown by `PROXIMITY_HYSTERESIS_PX`, or a wheel gesture that jitters on its edge strobes the fade.
- **No `getBoundingClientRect()` on a pointer path.** The box is read once and invalidated by the three
  things that can actually move it: a window resize, the stack's own `ResizeObserver` (a button appearing
  changes its height), and a `style` mutation — which is `reserveForComposer` moving the pair off a
  composer that just grew.
- **One measurement, two consumers.** `stores/composer-reserve-store.ts` already owns the composer's
  measured height for the log's scroll padding; the controls' `bottom` comes from the same write, so a
  growing textarea cannot leave the buttons under the composer or on top of it. A consumer that registers
  after the composer's single `ResizeObserver` callback would otherwise keep the stylesheet's placeholder
  forever, which is why `usePublishComposerHeight` replays the height on _either_ registration.
  `clearComposerReserve` hands both elements their own value back.
- **A button with nowhere to go is not rendered.** The log publishes `hasPrevious` and `atBottom` into
  `stores/transcript-jump-store.ts`, and it publishes a value only when it **flips** — a scroll event is
  one per pixel of wheel movement, and a store that wrote on each would repaint the corner on all of them.
  `hasPrevious` rides the existing anchor scan in `syncActiveTurn`, which stops at the edge rather than
  measuring the whole transcript every frame.
- **Theme, not colour.** The pair is built from `--amulet-surface-elevated` / `--amulet-border-strong`
  (the same surface and border tokens as `.chat-find`; the shadow is `-md`, a corner control is not a find
  bar) and its rules are written at
  `.jump-controls .btn.btn-secondary` so they outrank the button variants no matter which stylesheet the
  bundler emits last.
- Verification: `jump-targets.test.ts` (the walk, the slop, and the two edge rules agreeing with each
  other), `use-pointer-proximity.test.ts` (the band), `jump-controls.test.tsx` (what each state puts on
  screen), `transcript-jump-store.test.ts` (no notify for a scroll that changed nothing),
  `composer-reserve-store.test.ts` (the shared measurement). Then an F5 pass: the pair appears only when
  the pointer comes near the corner, the text underneath it is still selectable while it is gone, **Up**
  walks the prompts, right-click goes to the top, and **Down** lands on a streaming reply and keeps it.

## Escape belongs to whatever is on screen

Escape is one key with several claimants: a completion menu wants to dismiss itself, a dialog wants to close, a find bar wants to
vanish, and the run wants to be aborted.
Until recently every claimant answered the key and none of them stopped it, so **a keystroke aimed at the UI also killed the turn** —
the case that made the whole feature feel broken was preparing a second prompt _during_ a turn (`/code`, Tab, a dialog) and watching
the running one stop.
Read this before touching any key binding:

- **Claiming is the mechanism, and capture is what makes it a rule rather than a race.**
  [`webview/src/hooks/use-escape-key.ts`](webview/src/hooks/use-escape-key.ts) exposes two bindings.
  `useEscapeKey` — every dialog, flyout and menu — listens on `document` in the **capture** phase, then
  `preventDefault()` + `stopPropagation()`, and that is the priority: a surface that mounts later (a dialog opened while a turn streams)
  would otherwise register after the shell and lose a race decided purely by mount order.
  `useUnclaimedEscapeKey` — the shell's abort, its only caller — listens in the **bubble** phase on `document`, which every React handler
  and every claiming capture listener is inside of, so it fires only on a key nobody answered.
  Its `enabled` list in [`webview/src/app-shell.tsx`](webview/src/app-shell.tsx) is now a belt, not the rule: it used to be the only
  defence and it was permanently one dialog behind (a flyout, the reason form, the confirm modal and the context editor were all missing
  from it, and Escape in any of them stopped the run).
- **A draft outranks the run.** [`webview/src/utils/composer-escape.ts`](webview/src/utils/composer-escape.ts) answers who owns an Escape
  while a turn streams, and the answer is asked _by the abort binding itself_ in
  [`webview/src/app-shell.tsx`](webview/src/app-shell.tsx) against `composer.draft()` — not by the textarea's own key handler,
  because a keystroke aimed at a draft does not require the caret to still be in the field.
  `readDraft` reads the DOM element through the handle the composer already publishes
  ([`webview/src/stores/composer-store.ts`](webview/src/stores/composer-store.ts)): publishing the draft as store state would
  re-render the panel on every keystroke to answer one key.
  The shortcut the placeholder promises survives because an empty field is the one case that still reaches the abort — and a placeholder
  is only ever painted on an empty field, so the promise and the behaviour cannot disagree.
  The Stop tooltip names the condition out loud ("Stop (Esc with an empty draft)") because the tooltip is visible over a draft.
  A completion menu is dismissed before this rule matters (`hooks/use-slash-commands.ts`, `hooks/use-file-mentions.ts`), and both now
  stop the event, which is what makes the menu footer's `Esc Dismiss` true instead of merely intended.
- **Tab is the other key that could end a run, and an un-trapped `aria-modal` is how.** Every dialog here is a portal appended to `body`
  _after_ the app root, so the ring **backwards** from an open panel — Shift+Tab, whose first stop is the panel itself, which is no tab
  stop — runs into the composer toolbar, whose last control is **Stop**: a button that exists _only_ while a turn is running, so the trap
  matters exactly then.
  [`webview/src/hooks/use-focus-trap.ts`](webview/src/hooks/use-focus-trap.ts) moves only the two boundary cases (panel-or-first back to
  last, last forward to first) and treats the panel as the head of the trap; the ring in between stays the browser's.
  It is on every modal in the panel — the five with a stored panel ref (prompt, packages, MCP, compaction, session info) plus the permission
  prompt, the context editor, the reason form and the confirm modal — and its `active` flag is the _open_ flag, not a constant: a component
  that mounts empty (the confirm modal) would otherwise install the listener on a node that does not exist yet.
  The inline flyouts (`ui/menu-item/`, `ui/flyout/`) are not trapped — they are transient surfaces, not `aria-modal` panels — so Tab out of a
  menu can still reach the toolbar; their Escape is claimed, which is the half that used to cost a run.
  The login dialog used to release Escape mid-restart, which handed the key to the abort; it now claims it at every step and answers "nothing".
  Tab forward out of the composer into that toolbar is **not** trapped: a human who tabs to Stop and presses Enter asked for it, and that
  route is the keyboard's only way to stop a run without the mouse.
- **A command that is _not_ aimed at the draft still stops the run,** and that is deliberate: the palette's `Amulet: Stop Agent`, the
  Stop button, and **Abort this turn** on a card are unchanged.
  See "Stopping one command is not aborting the turn" for the run-level controls this section must not be confused with — that one is about
  a stop that is asked for; this one is about a stop that was never asked for.
- Verification: [`webview/src/utils/composer-escape.test.ts`](webview/src/utils/composer-escape.test.ts) (the draft/run split), then an F5 pass with
  a turn running: **Esc** with an empty composer stops it; **Esc** with `/code` in the draft keeps both — from the textarea _and_ from a
  transcript row;
  **Esc** with the `/` or `@` menu up dismisses the menu only; **Esc** in any dialog closes that dialog only; **Shift+Tab** immediately after
  the **Insert prompt** dialog opens lands on its own last control instead of on Stop.

## Prompt templates and skills are inserted, never sent as commands

A `source: 'prompt'` or `source: 'skill'` row of `get_commands` is a markdown file on disk, and pi expands **at most one**
per message: `expandPromptTemplate` is anchored at `^`, so a draft of `/a "x"\n/b "y"` hands `/b "y"` to `/a` as extra
arguments and an argument no placeholder reads is dropped without a word. That is why Amulet stopped shipping these commands
and started expanding them itself. Read this before changing any of it:

- **Expansion is a byte-for-byte copy of pi's, and that is the contract.** `shared/prompt-template.ts` mirrors
  `substituteArgs`/`parseCommandArgs`/`_expandSkillCommand` (`$1`, `$@`/`$ARGUMENTS`, `${1:-default}`, `${@:N:L}`, the
  non-recursive single pass, the falsy test that makes an empty argument take the default). What the dialog previews must be
  what pi would have sent, or the preview lies about the token cost. Parity is checked against the installed runtime, not
  against a paraphrase — see `shared/prompt-template.test.ts`.
- **The file is the only source of the argument shape.** `argumentHint` never crosses the wire (it is computed by pi's TUI),
  so the number of fields comes from reading the same file pi reads: `sourceInfo.path` (already on the wire, previously
  dropped by `CommandInfo`) → `src/prompts/prompt-resource.ts` → `analysePromptTemplate`. Fields = the positions the template
  actually references (capped for the form, never for the substitution) plus a `$@` field when the template reads the list.
- **Never accept a path from the webview.** The surface sends a _name_; the host resolves it in the runtime's own
  `get_commands` answer and refuses anything outside the folders pi reported (`baseDir`, `agentDir`, `<cwd>/.pi`,
  `.agents/skills`), non-`.md` paths, `builtin:` pseudo-paths, and files over `MAX_PROMPT_RESOURCE_BYTES`.
- **Client-side prose is the whole point.** Expanded text does not start with `/`, so no command dispatch, no `steer`/`follow_up`
  rejection, no `disposition: handled` with nothing to show, and no queueing race — and any number of prompts can share one
  draft. **Insert never sends**: the submit button is still the only thing that runs a turn, so the human edits and chooses.
- **Mirror pi's dispatch precedence when deciding what to intercept** (`leadingPromptCommand`): an _extension_ command of the
  same name wins (pi runs it before it expands anything), and a skill only counts when the literal `skill:` namespace was
  typed, because that is what pi's expander matches — `/pdf-tools` is prose to pi, so it stays prose here.
- **Privacy mode censors the preview, never the insertion**, like every other text leaf: paint with `useRedact()`, insert
  the untouched body the host read.
- Extension commands are untouched by all of this: the launcher, `submitText`, `reportSilentCommand` and the `longRunning`
  budget still do what `f585c7b` built them to do.

## Gotchas

- Dialog routing must not depend on `WebviewView.visible`/`WebviewPanel.visible`: VS Code only pushes that
  flag on `onDidChangeVisibility` (it starts `false`), so it is wrong in both directions across versions. The
  host therefore shows a dialog on **every** live surface, the webview proves it painted one by measuring its
  own overlay (`extensionUiShown`), and if nothing proves it within the watchdog window the host answers with
  a native VS Code dialog. `extension_ui_response` goes out exactly once per request id. Every step logs as
  `[ui] …` in the Amulet output channel.
- A surface renders **one** dialog at a time, so a second question that arrives while the first is parked
  (a pi-gate approval with a subagent budget dialog behind it) can never prove a paint. Its silence is not
  "nobody showed it", so the webview reports the queue instead (`extensionUiQueued` → `queueUiRequest`), which
  swaps that dialog's 1.5 s paint watchdog for the 5-minute `UI_DIALOG_QUEUE_TIMEOUT_MS` ceiling. Rules that
  make the claim mean something: the report is believed only for a dialog the surface was really forwarded
  (`ChatBridge.forwardedUi`) and never for the queue's **front** (`frontDialogOf` — the map's insertion order
  is every surface's queue order, because a claim and its fan-out are one synchronous step); a repeated report
  re-arms nothing, so the ceiling is a deadline rather than a rolling promise; and a visible paint proof wins
  outright, both by refusing the report and by clearing `queued`. When a request retires, exactly **one**
  dialog is handed the paint watchdog (`promoteFrontDialog`): the new front, and only if it was waiting. That
  is what keeps VS Code's QuickPick from popping over a dialog Amulet is showing — promoting the whole tail
  would race a webview round trip against the watchdog, and promoting past a dialog that a surface painted
  (dismissal reaches the webview before the retirement) would do the same thing worse. `DialogDeps.queueKey`
  (= `runtime.cwd`) keeps one folder's answer from promoting another's; the ceiling is the backstop for a
  queue that stopped advancing (view hidden, runtime swapped). The list itself is `queuedDialogs`, which
  excludes the head. Verification: `ui-request-routing.test.ts` (`queueUiRequest`), `dialog-queue.test.ts`.
- The `pi` binary is external and may not be on VS Code's PATH. Bootstrap logic and version detection live in [`src/runtime/bootstrap.ts`](src/runtime/bootstrap.ts).
- Right-click inside the chat transcript is owned by the webview, not by VS Code. A block that renders a
  source string (`MdRender`, a thinking body) marks itself `data-copy-unit` and registers that string in a
  `WeakMap<Element, …>` — the menu must hand back the **raw markdown**, never the rendered DOM; only a partial
  selection (or a source-less `<pre>`) goes through `serializeDom`. Anything the menu declines (no unit under
  the cursor, no items) must leave the `contextmenu` event alone so the native menu still appears, and the
  selection is snapshotted at right-click time because clicking a menu item destroys it.
- **A newline the author typed is a line break in the transcript — by default.** Markdown treats a
  single `\n` as a soft break and renders it as a space, so a composer draft of `1\n2` came back as
  `1 2` and only `1\n\n2` kept the line. [`webview/src/utils/md-breaks.ts`](webview/src/utils/md-breaks.ts)
  is the one owner of the other reading: a remark plugin that rewrites soft newlines into `break` nodes,
  with `MdRender` as its only consumer and `amulet.preserveLineBreaks` (menu: **Line breaks**) choosing
  between them. Fix it there, never in the submitted text — the session file, the prompt and the
  transcript's raw copy source must all keep exactly what the author typed, and `serializeDom` already
  turns a `<br>` back into a markdown hard break.
- **The composer's keystroke path must never touch the transcript's layout.** Typing used to
  cost the whole `#chat-log`: the composer's height was published as an _inherited_ custom
  property on `documentElement`, which makes Blink recompute the style of every node in the
  conversation, and a `transition` on the `padding-bottom` that consumes it laid the log out
  once per frame for 260 ms. Four rules, all in
  [`webview/src/stores/composer-reserve-store.ts`](webview/src/stores/composer-reserve-store.ts)
  and [`webview/src/components/input-bar/input-bar/composer.tsx`](webview/src/components/input-bar/input-bar/composer.tsx):
  - reserve the log's tail by writing a **non-inherited property on the log element
    itself** (`reserveForComposer`) — never a custom property above its consumer, and never
    React state, which would re-render every turn;
  - size the textarea with `field-sizing: content` where the engine has it, and keep the
    measured fallback to one layout read (a read after a height write is a forced layout of
    the _document_, and the old code did it twice per keystroke);
  - take the height from `ResizeObserverEntry.borderBoxSize` instead of calling
    `getBoundingClientRect()` inside the observer callback;
  - memoise anything rendered inside `.input-bar` that walks `messages` (`ContextMeter`
    does) — the draft is local textarea state, so a scan of the conversation is otherwise
    paid for on every keystroke.
- The webview cannot access the microphone, filesystem, or Node APIs directly — everything goes through the host bridge.
- **Session lifetime is a prompt-cache asset.** pi rebuilds the model context from the session file
  before _every_ request, so the conversation itself never depends on the child process staying up —
  but everything in front of it is cached by the provider: the system prompt sections, the tool
  definitions, the model and the thinking level. Four rules keep that prefix intact (owning code in
  [`src/runtime/pi-runtime.ts`](src/runtime/pi-runtime.ts)):
  - switching sessions is the `switch_session` **command**, not a process restart — pi >= 1.4 answers
    it in-process (verified against 1.5.0: `{ cancelled: false }`, same PID, new `sessionFile`). The
    old "kill the child, respawn with `--session`" route survives only as the fallback for a runtime
    that does not answer, because pi 0.80.x never replied to that command.
  - `restart()`, `restartAll()` and crash recovery **resume the loaded session** (`resumeTarget()` ←
    `get_state.sessionFile`), because every restart trigger in the extension is a settings or package
    change, never a request to forget the conversation. An empty session file is deliberately not
    resumed.
  - `amulet.defaultModel` is a spawn argument for a **fresh** session only (`buildStartupArgs`).
    Command-line argv overrides the model recorded in the session file, and a model change makes pi
    drop the replayed thinking blocks — so pinning it on a resume silently moves an ongoing
    conversation to another model and forces a full prefill.
  - `client.onExit` is identity-guarded (`if (client !== this.client) return`): `stopClient()` nulls the
    client before killing it, so the exit of an intentionally retired child never enters crash recovery.
    Without it, `RpcProcess.stop()` resolving on its SIGKILL timeout lets a late exit null the current
    client and spawn a **second** live child for the same cwd — two processes appending to one session
    file and one context window.
    `SYSTEM.md`, `APPEND_SYSTEM.md`, `AGENTS.md` and installed packages/skills are therefore cache-bearing:
    pi re-reads them per prompt and folds a change into the head of the request, which costs a full
    prefill of the whole context on the next message.
- Compaction reports itself over **events**, not over the command that started it: pi answers `compact`
  only when the summarisation LLM call resolves (minutes on a large window), so the RPC client gives
  `compact`/`fork` a longer response budget (`LONG_RUNNING_COMMANDS`) and the UI drives progress and
  result off `compaction_start` / `compaction_end` / `summarization_retry_*`. The summary text never
  crosses the wire while it is being written, so a live compaction shows elapsed time and a cancel
  (`abort` cancels one), not a stream. A `compaction_end` always follows a `compaction_start` —
  failures arrive as `aborted: true` or `errorMessage`, never as a missing event — and
  `contextUsage.tokens` is `null` until the next assistant response, so the context meter falls back
  to the newest boundary's `estimatedTokensAfter`.
- Compaction boundaries never come back in the transcript. `get_messages` answers with the model-context
  **projection**, which hoists the newest boundary to the head of the list, zeroes every older one,
  and reports only `summary`/`tokensBefore`/`timestamp` — one card at the top of a reloaded session,
  which reads as a bug. So `postHistory` strips that role (`stripCompactionBoundaries`) and the
  boundaries live in the compact-history list instead: `requestCompactions` answers with rows read
  off the session file (`readBranchCompactions` in `src/session/session-store.ts`, branch-walked by
  `shared/session-entries.ts`), and `requestCompactionDetail` fetches one summary when its row is
  clicked. Both are on demand, so summaries never cross the wire unread. Not via `get_entries`
  either: it returns every persisted entry (multi-megabyte) to answer one list.
- An extension command is **prompt-only text and has no output channel**. There is no "run command"
  RPC: `/name args` executes because pi's `prompt` matches its first token against the registered
  extension commands, and `steer`/`follow_up` reject such text outright (pi 1.5.0: `Extension command
"/gatec" cannot be queued`). So every webview submission goes through `submitText` in
  [`src/webview/chat-bridge.ts`](src/webview/chat-bridge.ts), which sends a recognised command as a
  `prompt` even when the webview asked to queue it; the names come from `get_commands` cached on the
  runtime (`isExtensionCommand`) and matched by [`shared/command-invocation.ts`](shared/command-invocation.ts),
  which mirrors pi's rule exactly (offset 0, name up to the first literal space, case-sensitive). A
  recognised command answers `disposition: 'handled'`, writes nothing to the session and emits **no
  events**, so the extension's own `extension_ui_request`s are the only thing the user can see — which
  is why command output is a dialog concern, not a transcript one. `get_commands` ships
  `name`/`description`/`source`/`sourceInfo` only: argument hints (`getArgumentCompletions`,
  `argumentHint`) never cross the wire, so no client may build an argument menu — the launcher writes
  the invocation into the composer and the human finishes it. `ctx.ui.custom()` is a runtime-side no-op
  in RPC mode, so a TUI-only extension (`/system-prompt`) shows nothing in any client — not a bug
  Amulet can fix. Its `prompt` response only lands when the handler returns, so a dialog parks it:
  `submitText` sends it with `longRunning: true` (the 15-minute budget, not the 30s default). And
  when `handled` arrives with no dialog, toast or transcript event in sight (`visibleOutput`,
  `isUserVisibleUiMethod`), `reportSilentCommand` posts a `notice` HostMessage — one standalone
  `role: 'system'` row — rather than leaving the human with "nothing happened".
- **Packages are settings on disk, not wire state.** pi exposes no RPC command for `settings.json`, so
  the Packages dialog reads that file itself and edits one array element to enable or disable a
  declaration: `autoload: false` is pi's own disable flag (the same value its `pi config` TUI writes)
  and re-enabling collapses back to the plain string form unless resource filters remain in the entry.
  Only install and remove shell out, because those move npm/git checkouts — and both always pass an
  explicit trust flag (`-na` for user scope, `-l -a` for project scope), since without one `pi install`
  loads and runs the workspace's own extensions just to work out which scope it may write. Trust itself
  is decided the way pi decides it (`resolveProjectTrust`), not by reading `trust.json` alone: a folder
  with nothing trust-requiring is trusted without any stored decision, which is exactly the state a
  first `pi install -l` starts from. Nothing
  re-reads settings mid-run, so every change is pending until the runtimes restart: `reloadRequired` is
  a content fingerprint of the declarations against the value captured at `connect()` — never an mtime,
  because pi rewrites `settings.json` for unrelated reasons — and `reloadPackages` applies it. Broken
  declarations are still listed (unrecognised entry, missing checkout, unreadable file): a package pi
  skipped at startup is the main reason a human opens the dialog. pi dedupes declarations by package
  identity (npm name, git host/path, resolved local path) with project-before-user precedence, so rows
  carry `identity` and `shadowed`: a row pi will ignore is marked and its controls disabled.
- `dist/` is a build artifact (git-ignored) — never edit it by hand.
- **The bridge bundle must be ESM (`.mjs`).** pi loads an extension with `jiti.import(path, { default: true })`, and
  an esbuild `format: 'cjs'` bundle resolves to the export _namespace_ instead of the factory, so pi refuses to
  load it (`Extension does not export a valid factory function`). `dist/pi-bridge/amulet-bridge.mjs` is the shape
  that works; verify any change with `node scripts/bridge-probe.mjs`, which drives a real child without VS Code.
- A context edit is invisible in `get_messages` from the moment it is durable, and the in-memory override that
  makes it immediate lives in the **child**: a runtime restart re-reads the bridge's sidecar
  (`amulet-context-overrides--<session>.json`, written next to the session file, never a `.jsonl`), so an edit that
  was never persisted keeps applying until its `turn_end` draft lands.
