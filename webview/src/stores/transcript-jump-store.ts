import { create } from 'zustand';

/**
 * What the transcript's jump controls are allowed to offer right now.
 *
 * Only the scroller knows where its turns are and whether it is hugging the tail, so it
 * publishes these two answers and the floating controls render from them. The rule that
 * keeps the transcript off the scroll path: **a value is published only when it flips**,
 * exactly like `setActiveUid` in `stores/turn-nav-store.ts` — a scroll event is a stream of
 * them, and a store that wrote on each one would repaint on every pixel of wheel movement.
 */
interface TranscriptJumpStore {
  /** There is a user prompt whose head is above the view, so "up" has somewhere to go. */
  hasPrevious: boolean;
  /** The view sits at the newest row, so there is nothing below to reveal. */
  atBottom: boolean;
  publish: (
    patch: Partial<{ hasPrevious: boolean; atBottom: boolean }>,
  ) => void;
}

export const useTranscriptJumpStore = create<TranscriptJumpStore>(
  (set, get) => ({
    // A transcript mounts hugging its tail and holding no earlier prompt, which is the
    // honest reading before the scroller has measured anything.
    hasPrevious: false,
    atBottom: true,
    publish: (patch) => {
      const current = get();
      const next: Partial<TranscriptJumpStore> = {};
      for (const [key, value] of Object.entries(patch)) {
        if (current[key as 'hasPrevious' | 'atBottom'] !== value) {
          next[key as 'hasPrevious' | 'atBottom'] = value;
        }
      }
      if (Object.keys(next).length > 0) set(next);
    },
  }),
);

/** Module-level facade so the scroller can publish without a subscription. */
export const transcriptJump = {
  publish: (
    patch: Partial<{ hasPrevious: boolean; atBottom: boolean }>,
  ): void => useTranscriptJumpStore.getState().publish(patch),
};
