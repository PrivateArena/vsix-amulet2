import { create } from 'zustand';
import type {
  ThinkingLevel,
  ThinkingMemory,
  WebviewConfig,
} from '../../../shared/protocol';
import {
  rememberedLevel,
  type ModelName,
} from '../../../shared/thinking-memory';

/**
 * The thinking levels humans have picked per model (`amulet.thinkingByModel`), as the host echoed them.
 *
 * Host-owned state like Privacy mode and the line-break rule: the map arrives in the `config` HostMessage, the
 * host is the only thing that writes it (on a pick in this very picker) and the only thing that acts on it (it
 * puts the runtime on the level), so the webview reads one shared copy rather than deciding anything.
 *
 * It is a store rather than a chat-state field because the map describes the model, not the conversation: the
 * composer has no reason to repaint when a transcript arrives, and a picker repainting on a settings echo is
 * exactly what it should do.
 */
interface ThinkingMemoryState {
  /** Levels keyed by `provider/modelId`, the spelling pi uses for a model. */
  byModel: ThinkingMemory;
}

export const useThinkingMemoryStore = create<ThinkingMemoryState>(() => ({
  byModel: {},
}));

/** Apply the per-model thinking memory of a `config` push; ignore an echo that changed nothing. */
export function applyThinkingMemoryConfig(config: WebviewConfig): void {
  const next = config.thinkingByModel ?? {};
  const current = useThinkingMemoryStore.getState().byModel;
  // Every connect, restart and unrelated toggle re-echoes the settings, so compare content: a store
  // that wrote on an identical map would repaint the composer for nothing.
  if (JSON.stringify(current) === JSON.stringify(next)) return;
  useThinkingMemoryStore.setState({ byModel: next });
}

/**
 * The level `amulet.thinkingByModel` holds for {@link model}, which is what the picker says the model
 * was asked to run on and what **Forget thinking level** would undo.
 *
 * Subscribes so a pick in either surface repaints, then reads the live value: under
 * `useSyncExternalStore` a *server* render answers with the initial state, so a selected value would
 * freeze the shipped default in a test render. `useRedact()` and `useExpandSubagent()` hold the same line.
 */
export function useRememberedThinking(
  model: ModelName | null | undefined,
): ThinkingLevel | undefined {
  useThinkingMemoryStore((s) => s.byModel);
  return rememberedLevel(useThinkingMemoryStore.getState().byModel, model);
}
