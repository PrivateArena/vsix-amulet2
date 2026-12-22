import { create } from 'zustand';

/**
 * Whether quick-find has the transcript's collapsed card bodies surfaced.
 *
 * Search reads the DOM, not state (`chat-find` indexes rendered text nodes, so it finds
 * text inside collapsed cards), and a collapsed tool card no longer keeps its body
 * mounted. So opening the find bar reveals every body for the duration of the search,
 * and closing the bar folds the ones nobody opened away again.
 *
 * A store of its own, like `subagent-expand-store`: its readers are tool cards, and a
 * card subscribed to the whole chat state would repaint on every streamed token.
 */
interface FindRevealState {
  /** True while the find bar is open and the collapsed bodies are mounted for it. */
  revealed: boolean;
}

export const useFindRevealStore = create<FindRevealState>(() => ({
  revealed: false,
}));

/** Called by the find bar as it opens and closes. */
export function setFindReveal(revealed: boolean): void {
  if (useFindRevealStore.getState().revealed === revealed) return;
  useFindRevealStore.setState({ revealed });
}

/** Whether the find bar is currently surfacing collapsed bodies. */
export function useRevealedByFind(): boolean {
  // Subscribe, then read the live value: under `useSyncExternalStore` a *server* render
  // answers with the initial state, so a selected value would freeze the shipped default
  // in a test render. `useExpandSubagent()` and `useRedact()` hold the same line.
  useFindRevealStore((s) => s.revealed);
  return useFindRevealStore.getState().revealed;
}
