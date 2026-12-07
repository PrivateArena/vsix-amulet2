import { create } from 'zustand';

/**
 * Imperative handle the composer publishes so host-driven commands
 * (`amulet.addFileToChat`, `amulet.focusInput`, `amulet.editMessage`) can drive
 * the draft. The composer owns its own input state, so the shell can't set it
 * directly — it goes through here.
 */
export interface ComposerApi {
  /** Append to the current draft, keeping whatever the user already typed. */
  insertText: (text: string) => void;
  /**
   * Put text at the *head* of the draft. pi anchors a slash command at offset 0, so an
   * appended `/name` would be read as prose; this is the insertion that keeps it a command.
   * Idempotent: an already-prefixed draft is left alone.
   */
  prefixDraft: (text: string) => void;
  /**
   * Drop a quoted passage in under the draft, so a right-click "Quote"/"Reply" on the
   * transcript reads as a reply block rather than as one run-on line.
   */
  quote: (text: string) => void;
  /**
   * Put a finished block of prose where `range` is, separated from whatever runs into it, and
   * park the caret after it. Unlike `insertText`/`prefixDraft`, which can only touch the ends of
   * a draft, this one replaces text the human already wrote — which is what makes it the insertion
   * for an expanded prompt: the `/name args` token it completes simply disappears.
   */
  insertBlock: (text: string, range: { start: number; end: number }) => void;
  /** Replace the draft outright (fork mode reloads a previous message). */
  setText: (text: string) => void;
  /**
   * What the human has typed, as it stands. The one read on this handle, and the reason it is not
   * routed through `run`: a read must never queue up to be replayed against the next draft, and an
   * unmounted composer's answer is honestly "nothing typed".
   */
  readDraft: () => string;
  focus: () => void;
}

type ComposerOp = (api: ComposerApi) => void;

interface ComposerStore {
  api: ComposerApi | null;
  /**
   * Ops that arrived before the composer mounted. A right-click "Add File to
   * Chat" on a cold window activates the extension, so the first `insertText`
   * can land while the splash screen is still up and no composer exists yet.
   */
  pending: ComposerOp[];
  register: (api: ComposerApi) => () => void;
  run: (op: ComposerOp) => void;
}

/** Bounded so a webview that never mounts a composer can't grow this forever. */
const MAX_PENDING = 32;

export const useComposerStore = create<ComposerStore>((set, get) => ({
  api: null,
  pending: [],
  register: (api) => {
    const queued = get().pending;
    set({ api, pending: [] });
    for (const op of queued) op(api);
    return () => {
      if (get().api === api) set({ api: null });
    };
  },
  run: (op) => {
    const api = get().api;
    if (api) {
      op(api);
      return;
    }
    set((s) => ({ pending: [...s.pending, op].slice(-MAX_PENDING) }));
  },
}));

/** Module-level facade so non-component code can drive the composer. */
export const composer = {
  /**
   * The draft as it stands, for a decision that must not be wrong about what is on screen — see
   * `utils/composer-escape`, which decides between a run and a draft. No composer, no draft.
   */
  draft: (): string => useComposerStore.getState().api?.readDraft() ?? '',
  insertText: (text: string) =>
    useComposerStore.getState().run((api) => api.insertText(text)),
  prefixDraft: (text: string) =>
    useComposerStore.getState().run((api) => api.prefixDraft(text)),
  quote: (text: string) =>
    useComposerStore.getState().run((api) => api.quote(text)),
  insertBlock: (text: string, range: { start: number; end: number }) =>
    useComposerStore.getState().run((api) => api.insertBlock(text, range)),
  setText: (text: string) =>
    useComposerStore.getState().run((api) => api.setText(text)),
  focus: () => useComposerStore.getState().run((api) => api.focus()),
};
