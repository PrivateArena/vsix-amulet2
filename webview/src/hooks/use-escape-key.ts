import { useEffect } from 'react';
import { CTX_MENU_CLASS } from '../components/ui/ctx-menu';

/**
 * Shared plumbing for the two Escape bindings below.
 *
 * `claim` is the whole design: whoever claims the key listens in the **capture** phase of
 * `document`, which runs before React's delegated listener on the app root and before every bubble
 * listener above it, then retires the event. Without capture the winner would be whichever listener
 * was registered first — and a dialog that opens while a turn is streaming registers after the shell,
 * so the run would be aborted underneath the dialog that was about to close.
 *
 * The claim is exact about what it retires: every handler *inside* `document` (the composer's own
 * `onKeyDown`, a card's, a menu item's) and the bubble step where the abort binding lives. Two
 * claimants mounted at once — a flyout over a dialog — both answer the same Escape, which is the
 * lenient reading of "close the top thing" and why this does not reach for `stopImmediatePropagation()`.
 */
function useEscapeBinding(
  callback: () => void,
  enabled: boolean,
  claim: boolean,
) {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // A context menu dismisses itself on this key, and its listener is not the only one on
      // `document`: while its node is in the DOM the menu owns Escape, so the key must not also
      // reach the surface underneath — which for the shell means aborting a streaming run.
      if (document.querySelector(`.${CTX_MENU_CLASS}`)) return;
      if (claim) {
        e.preventDefault();
        e.stopPropagation();
      }
      callback();
    };
    document.addEventListener('keydown', onKey, claim);
    return () => document.removeEventListener('keydown', onKey, claim);
  }, [callback, enabled, claim]);
}

/**
 * Run `callback` on Escape, and take the key out of circulation.
 *
 * This is the binding for a surface that is on screen and can answer the key — a dialog, a flyout, a
 * field. Claiming it here is what makes "Escape closes this" stop meaning "Escape closes this and
 * stops the run": see {@link useUnclaimedEscapeKey} for the one owner that must lose.
 */
export function useEscapeKey(callback: () => void, enabled = true) {
  useEscapeBinding(callback, enabled, true);
}

/**
 * Run `callback` on Escape only when no other surface claimed it first — the binding for an action
 * that is what Escape means when nothing else wants the key.
 *
 * Listening in the bubble phase is the ordering: every claiming surface, and every React handler on
 * the app root, is inside `document`, so an event that reaches this listener is one nobody else
 * answered. Aborting a run is exactly that action, which is why the shell is the only caller.
 */
export function useUnclaimedEscapeKey(callback: () => void, enabled = true) {
  useEscapeBinding(callback, enabled, false);
}
