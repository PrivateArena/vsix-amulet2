import { create } from 'zustand';

/**
 * The slice of the transcript the floating composer has to keep clear.
 *
 * The composer's measured height is written to every element that floats over the same
 * bottom edge — the log (as scroll padding) and the transcript's jump controls (as an
 * offset) — because only this module is told when the textarea grew.
 *
 * `.chat-input-wrap` is absolutely positioned over `#chat-log`, so the log reserves the
 * bottom of its scroll area for it: without that, the last reply would end under the
 * composer, unreachable behind it. The reservation therefore has to follow the textarea
 * as the draft grows — which is why the number is written straight onto the log element.
 *
 * Two rules this exists to keep:
 *
 * - **Never an inherited custom property on `<html>`.** Changing an inherited custom
 *   property makes Blink recompute the style of *every* descendant, so one composer
 *   height change cost the whole transcript — the composer got slower to type in for
 *   every message already on screen. A non-inherited property on the one consumer
 *   element dirties that element alone.
 * - **Never through React state.** The log re-renders every turn it holds; a height
 *   number in a store would put the transcript on the composer's keystroke path.
 */

/** Gap between the composer's top edge and the last transcript row. */
const TAIL_GAP_PX = 4;

/** Air between the log's reserve line (composer height + tail gap) and the pair sitting above it. */
const JUMP_GAP_PX = 8;

/** One writer for one element's `style`, so a no-op measurement writes no bytes. */
function writeStyle(
  el: HTMLElement,
  property: 'paddingBottom' | 'bottom',
  next: string,
) {
  if (el.style[property] !== next) el.style[property] = next;
}

interface ComposerReserveStore {
  /** The transcript scroller, or `null` while no transcript is mounted. */
  log: HTMLElement | null;
  /**
   * The floating control that has to clear the composer too (the transcript's jump
   * controls), or `null` while it is not mounted. Same number, own element: the
   * composer's height crosses to it here rather than through a second measurement.
   */
  jumpSlot: HTMLElement | null;
  /** Publish the log element for the composer; returns the unregistering handle. */
  registerLog: (log: HTMLElement | null) => () => void;
  registerJumpSlot: (slot: HTMLElement | null) => () => void;
}

export const useComposerReserveStore = create<ComposerReserveStore>(
  (set, get) => ({
    log: null,
    jumpSlot: null,
    registerLog: (log) => {
      set({ log });
      return () => {
        if (get().log === log) set({ log: null });
      };
    },
    registerJumpSlot: (slot) => {
      set({ jumpSlot: slot });
      return () => {
        if (get().jumpSlot === slot) set({ jumpSlot: null });
      };
    },
  }),
);

/** Reserve `heightPx` of scroll padding for the composer (its measured outer height). */
export function reserveForComposer(heightPx: number): void {
  const { log, jumpSlot } = useComposerReserveStore.getState();
  const reserve = Math.max(0, Math.round(heightPx)) + TAIL_GAP_PX;
  // Writing the same value would still dirty the element's style, and the observer
  // that measures the composer fires for sub-pixel growth too.
  if (log) writeStyle(log, 'paddingBottom', `${reserve}px`);
  if (jumpSlot) writeStyle(jumpSlot, 'bottom', `${reserve + JUMP_GAP_PX}px`);
}

/** Hand the log its own bottom padding back (composer unmounted). */
export function clearComposerReserve(): void {
  const { log, jumpSlot } = useComposerReserveStore.getState();
  if (log) log.style.paddingBottom = '';
  if (jumpSlot) jumpSlot.style.bottom = '';
}
