/**
 * The vertical half of a floating box's placement, as arithmetic on plain numbers
 * so it can be tested without a DOM.
 *
 * This is the rule a browser's own context menu follows: the box keeps the side it
 * was asked for, and its top edge slides along the axis until the whole box clears
 * the viewport. Without it a surface whose cap is a large fraction of the viewport
 * (`.sub-call-tip` is 57.5vh) opens off the bottom of the window when its trigger
 * sits low in the log, and the reader gets a box they cannot see the end of.
 */

export interface FloatingBox {
  /** Trigger's top edge, viewport coordinates. */
  triggerTop: number;
  /** Trigger's bottom edge, viewport coordinates. */
  triggerBottom: number;
  /** Viewport height. */
  viewportHeight: number;
  /** Gap kept between the trigger and the box, in px. */
  gap: number;
  /** Min gap kept between the box and the viewport edge, in px. */
  margin: number;
  /** Measured box height, in px; 0 means "not measured yet". */
  height: number;
}

/**
 * The side a box should actually take when the requested one has no room for it.
 *
 * `placeVerticalTop` keeps a box on screen, but a `top` box that cannot fit above a
 * trigger is clamped to the viewport's top margin — which paints it over its own
 * trigger. For a hover surface that is fatal: the tip covers the button that spawned
 * it, the pointer never leaves the tip, and the click lands on the tip instead. So a
 * side choice is only final once the measured height is known: flip to the other side
 * when that one can actually hold the box. A box taller than both sides keeps its
 * requested side and lets `placeVerticalTop` clamp it — the scrollable transcript
 * tips are that case, and their body is meant to be entered.
 */
export function flipVerticalSide(
  side: 'top' | 'bottom',
  box: FloatingBox,
): 'top' | 'bottom' {
  if (box.height <= 0) return side;
  const roomAbove = box.triggerTop - box.gap - box.margin;
  const roomBelow =
    box.viewportHeight - box.triggerBottom - box.gap - box.margin;
  const room = side === 'top' ? roomAbove : roomBelow;
  if (box.height <= room) return side;
  // Only a side that can actually hold the box is worth flipping to; when neither
  // fits, keep the requested side and let the clamp deal with the overflow.
  const other = side === 'top' ? roomBelow : roomAbove;
  if (box.height > other) return side;
  return side === 'top' ? 'bottom' : 'top';
}

/**
 * The box's top edge in viewport coordinates, on `side`, clamped into the viewport.
 *
 * A `height` of 0 (the box has not been laid out) leaves the anchor at the trigger,
 * which is where the bottom side wants it anyway; the caller repositions once the box
 * has a height. A box taller than the viewport between the two margins keeps its top
 * at the margin, because a clipped head is worse than a clipped tail.
 */
export function placeVerticalTop(
  side: 'top' | 'bottom',
  box: FloatingBox,
): number {
  const raw =
    side === 'bottom'
      ? box.triggerBottom + box.gap
      : box.triggerTop - box.gap - box.height;
  const lowest = Math.max(
    box.margin,
    box.viewportHeight - box.margin - box.height,
  );
  return Math.round(Math.min(Math.max(raw, box.margin), lowest));
}
