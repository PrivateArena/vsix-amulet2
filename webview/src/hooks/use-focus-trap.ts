import { useEffect } from 'react';

/** What a Tab key can land on inside a dialog. */
const FOCUSABLE =
  'a[href], button:not([disabled]), textarea, input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keep Tab inside a modal panel.
 *
 * `aria-modal="true"` is a promise that the rest of the document cannot be reached, and a dialog that
 * never traps focus breaks it. The direction that bites is **Shift+Tab**: every dialog here is a portal appended to
 * `body` *after* the app root, so the linear ring backwards from a panel leads into the transcript and the
 * composer toolbar — whose last control is **Stop**, a button that exists only while a turn is running. A keystroke
 * aimed at the form's previous field can therefore end the run, which is the same accident the Escape bindings are
 * guarded against, from the other key.
 *
 * Only the boundary cases move: the first control (or the panel itself, which is where these dialogs put the caret
 * on open) backs up to the last, and the last forward to the first. The ring in between is the browser's, and a
 * control the dialog is not showing (a disabled Insert, an error footer that never mounted) has no box to land in.
 */
export function useFocusTrap(
  ref: React.RefObject<HTMLElement | null>,
  active = true,
) {
  useEffect(() => {
    if (!active) return;
    const panel = ref.current;
    if (!panel) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      // Listening on the panel is what proves focus was inside it: an event from anywhere else never
      // reaches this node, so it stays the browser's to answer.
      const stops = Array.from(
        panel.querySelectorAll<HTMLElement>(FOCUSABLE),
      ).filter((node) => node.getClientRects().length > 0);
      if (stops.length === 0) return;
      const current = document.activeElement as HTMLElement | null;
      const first = stops[0];
      const last = stops[stops.length - 1];
      // The panel is the head of the trap even though a `tabIndex={-1}` node is no tab stop: from the
      // panel the browser's own backward step leaves the dialog, and that is the step this prevents.
      if (e.shiftKey && (current === first || current === panel)) {
        e.preventDefault();
        e.stopPropagation();
        last.focus();
        return;
      }
      if (!e.shiftKey && current === last) {
        e.preventDefault();
        e.stopPropagation();
        first.focus();
      }
    };
    panel.addEventListener('keydown', onKeyDown);
    return () => panel.removeEventListener('keydown', onKeyDown);
  }, [ref, active]);
}
