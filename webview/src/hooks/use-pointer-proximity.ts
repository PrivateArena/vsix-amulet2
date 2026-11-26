import { useEffect, useRef, useState } from 'react';

/**
 * Reveal a floating control only while the pointer is close to it.
 *
 * A control that permanently occupies a corner of the transcript sits on top of somebody's text:
 * it blocks selection, and that corner is the one pixel region a reader never stops needing. So the
 * jump controls fade out when nobody is near them and fade in when the pointer enters the zone
 * around their box — a hover test with reach, answered from coordinates rather than from an
 * oversized invisible hit-target, which would have obstructed the transcript in exactly the way the
 * control itself does.
 */

/** How far the pointer may sit from the box and still want the control. */
export const PROXIMITY_PX = 72;

/**
 * The same reach on the underside, which is deliberately tiny.
 *
 * The composer hangs below the pair, so a reach there would reveal the controls every time a hand
 * went for the Send button — a corner of the _composer_ is not the corner of the transcript.
 */
export const PROXIMITY_BELOW_PX = 4;

/**
 * Extra distance the pointer may travel before an already-revealed control hides again.
 *
 * Without the band, a pointer parked one pixel off the edge would strobe the fade on the sub-pixel
 * jitter of a wheel gesture.
 */
export const PROXIMITY_HYSTERESIS_PX = 24;

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The area a pointer has to be inside for the control sitting at `box` to reveal itself. */
export function hotZone(
  box: RectLike,
  radius = PROXIMITY_PX,
  below = PROXIMITY_BELOW_PX,
): RectLike {
  return {
    left: box.left - radius,
    top: box.top - radius,
    right: box.right + radius,
    bottom: box.bottom + below,
  };
}

/**
 * Whether a pointer at `x`,`y` leaves the control revealed, given its current state.
 *
 * Entering needs the zone itself, leaving needs it grown by `hysteresis`: two thresholds are what
 * make its edge a band instead of a flicker.
 */
export function isProximate(
  zone: RectLike,
  x: number,
  y: number,
  revealed: boolean,
  hysteresis = PROXIMITY_HYSTERESIS_PX,
): boolean {
  const pad = revealed ? hysteresis : 0;
  return (
    x >= zone.left - pad &&
    x <= zone.right + pad &&
    y >= zone.top - pad &&
    y <= zone.bottom + pad
  );
}

/**
 * `true` while the pointer is inside the hot zone of `el`.
 *
 * A keyboard reader is not left out: the control stays in the tab order and the consumer reveals it
 * on `:focus-within` as well, which is why this never hides the element from the pointer-events
 * side of the stylesheet.
 *
 * `el` is the element rather than a ref, so the whole listener set is one effect that runs once per
 * element — and a control that mounts empty (no button offered yet) keeps its listener while its
 * children come and go.
 */
export function usePointerProximity(
  el: HTMLElement | null,
  radius = PROXIMITY_PX,
): boolean {
  const [revealed, setRevealed] = useState(false);
  const shown = useRef(false);

  useEffect(() => {
    if (!el) return;
    /** The zone, or `null` when something moved the element and it has not been read again. */
    let zone: RectLike | null = null;
    /** The last pointer position, so an invalidated zone can be re-judged without a new move. */
    let pointer: { x: number; y: number } | null = null;
    let frame = 0;

    const decide = () => {
      if (!pointer) return;
      zone ??= hotZone(el.getBoundingClientRect(), radius);
      const next = isProximate(zone, pointer.x, pointer.y, shown.current);
      if (next === shown.current) return;
      shown.current = next;
      setRevealed(next);
    };

    /** One pass per frame: a wheel gesture is a stream of `pointermove` events. */
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        decide();
      });
    };

    const onMove = (event: PointerEvent) => {
      // A touch has no resting position near anything, so proximity means nothing to it: the
      // stylesheet keeps the pair up on a coarse pointer, where the first tap is the one that acts.
      if (event.pointerType === 'touch') return;
      pointer = { x: event.clientX, y: event.clientY };
      schedule();
    };

    /**
     * The box is read once and kept until something moves the element.
     *
     * A `getBoundingClientRect()` on a pointer path is a layout read the gesture should not pay for,
     * and nothing here moves on its own: the element's `bottom` is written by `reserveForComposer`
     * when the composer grows, the panel can be resized, and the stack changes height when a button
     * appears or retires. Those are the three things that invalidate the cache — each rare enough
     * that re-reading after one of them is free.
     */
    const invalidate = () => {
      zone = null;
      schedule();
    };

    const hide = () => {
      pointer = null;
      if (!shown.current) return;
      shown.current = false;
      setRevealed(false);
    };

    const resized = new ResizeObserver(invalidate);
    resized.observe(el);
    // `style` is the attribute `reserveForComposer` writes the new offset with.
    const restyled = new MutationObserver(invalidate);
    restyled.observe(el, { attributes: true, attributeFilter: ['style'] });

    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('resize', invalidate);
    window.addEventListener('blur', hide);
    document.addEventListener('pointerleave', hide);

    return () => {
      resized.disconnect();
      restyled.disconnect();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('resize', invalidate);
      window.removeEventListener('blur', hide);
      document.removeEventListener('pointerleave', hide);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [el, radius]);

  return revealed;
}
