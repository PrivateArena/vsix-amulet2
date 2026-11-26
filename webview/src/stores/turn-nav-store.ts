import { create } from 'zustand';

/**
 * Imperative handle the transcript publishes so anything outside its scroll layer can move
 * it: the topbar's prompt navigator, and the floating jump controls at the corner of the
 * log. The list owns scrolling (it also decides whether to keep hugging the bottom while a
 * reply streams), so a caller asks it instead of reaching into the DOM.
 */
export interface TranscriptNav {
  /** Reveal the turn that starts with this user message. */
  scrollToTurn: (uid: string) => void;
  /** Reveal the prompt above the view, or do nothing when the view is already at the first. */
  scrollToPreviousPrompt: () => void;
  /** Reveal the head of the transcript. */
  scrollToTop: () => void;
  /** Reveal the newest row, and take the tail back under the stream follow. */
  scrollToBottom: () => void;
}

interface TurnNavStore {
  /** uid of the user turn anchored at the top of the transcript, or `null`. */
  activeUid: string | null;
  nav: TranscriptNav | null;
  setActiveUid: (uid: string | null) => void;
  register: (nav: TranscriptNav) => () => void;
}

export const useTurnNavStore = create<TurnNavStore>((set, get) => ({
  activeUid: null,
  nav: null,
  setActiveUid: (uid) => {
    if (get().activeUid === uid) return;
    set({ activeUid: uid });
  },
  register: (nav) => {
    set({ nav });
    return () => {
      if (get().nav === nav) set({ nav: null });
    };
  },
}));

/** Module-level facade so non-component code (the topbar, the jump controls) can drive the list. */
export const transcript = {
  scrollToTurn: (uid: string) =>
    useTurnNavStore.getState().nav?.scrollToTurn(uid),
  scrollToPreviousPrompt: () =>
    useTurnNavStore.getState().nav?.scrollToPreviousPrompt(),
  scrollToTop: () => useTurnNavStore.getState().nav?.scrollToTop(),
  scrollToBottom: () => useTurnNavStore.getState().nav?.scrollToBottom(),
};
