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
