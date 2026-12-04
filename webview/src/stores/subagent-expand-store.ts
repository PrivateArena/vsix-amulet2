import { create } from 'zustand';
import type { WebviewConfig } from '../../../shared/protocol';

/**
 * Whether a subagent card keeps its body open after the child finishes, with the child's thoughts open inside it
 * (menu: **Uncollapse subagents**, `amulet.expandSubagent`).
 *
 * Host-owned state like Privacy mode and the line-break rule: the value arrives in the `config` HostMessage and the
 * webview only ever asks the host to write it, so the Settings editor, another surface and this menu stay in
 * agreement because none of them owns the number.
 *
 * It is a setting rather than a verdict because the two readings are both right and the choice is situational. A
 * child that answers a question you meant to read wants to stay open; a run that delegated six files of work to a
 * child whose report you only skim leaves six transcripts standing in the way of the conversation you were having.
 * The default keeps the behaviour this had before the switch existed — a finished card folds, and the parent's own
 * reply is the summary — and one click in the menu reverses it, because a card you have to open every time is a
 * card you stop reading.
 *
 * Unlike `expandThinking`, which lives in the chat store, this is a store of its own: its reader is a tool card, and
 * a card subscribed to the whole chat state repaints on every streamed token — which is what the card's own
 * memoisation is there to avoid.
 */
interface SubagentExpandState {
  /** A finished subagent card opens, and stays open, without being clicked — and so do the thoughts inside it. */
  expanded: boolean;
}

/** The manifest default, so the first paint is right before the host's `config` lands. */
const EXPAND_SUBAGENT_DEFAULT = false;

export const useSubagentExpandStore = create<SubagentExpandState>(() => ({
  expanded: EXPAND_SUBAGENT_DEFAULT,
}));

/** Apply the subagent-expansion half of a `config` push; ignore anything that did not change. */
export function applySubagentExpandConfig(config: WebviewConfig): void {
  const next = config.expandSubagent;
  if (useSubagentExpandStore.getState().expanded === next) return;
  useSubagentExpandStore.setState({ expanded: next });
}

/**
 * Whether a finished subagent card stays open — the menu checkmark, the card's own default, and the default of every
 * thinking row inside it.
 *
 * Subscribes so a flip repaints an open transcript, then reads the live value: under
 * `useSyncExternalStore` a *server* render answers with the initial state, so a selected value would freeze the
 * shipped default in a test render. `useLineBreaks()` and `useRedact()` hold the same line.
 */
export function useExpandSubagent(): boolean {
  useSubagentExpandStore((s) => s.expanded);
  return useSubagentExpandStore.getState().expanded;
}
