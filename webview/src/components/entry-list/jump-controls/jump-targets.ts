/**
 * Where the floating jump controls may land, as pure numbers.
 *
 * The transcript is the only owner of its scroll position (`entry-list/message-list.tsx`,
 * which also decides whether to keep hugging the bottom while a reply streams), so these
 * rules take what that element can measure — a turn head's offset and the scroll position —
 * and answer the one question the buttons ask: *is there a prompt above me, and where is it?*
 *
 * Every offset here is in the log's own **document space**: `rect.top - logRect.top +
 * scrollTop`. A head at `scrollTop` is therefore sitting exactly on the first visible line,
 * and a head at `scrollTop - 2000` is two thousand pixels the reader has scrolled past.
 */

/** A head this far below the top edge is still the turn the reader is looking at. */
export const ANCHOR_EDGE_PX = 16;

/**
 * A head within this of the top edge is _at_ the edge, not above it.
 *
 * Without the slop, a turn whose head sits exactly on the first visible line would be its own
 * "previous prompt", and one click would scroll the view by nothing.
 */
export const HEAD_SLOP_PX = 4;

/** Air left above a jumped-to head, so the prompt is not clipped by the edge it lands on. */
export const TURN_HEAD_INSET_PX = 8;

/** Is this turn the one anchored at the top of the log? */
export function isAnchoredAtTheView(
  top: number,
  scrollTop: number,
  edge = ANCHOR_EDGE_PX,
): boolean {
  return top <= scrollTop + edge;
}

/** Has this turn's head scrolled meaningfully above the view? */
export function isAboveTheView(
  top: number,
  scrollTop: number,
  slop = HEAD_SLOP_PX,
): boolean {
  return top <= scrollTop - slop;
}

/**
 * The head of the prompt to jump to, or `null` when there is no earlier prompt.
 *
 * `tops` is in transcript order (ascending), which is what a `[data-turn]` scan returns. The
 * answer is the **nearest** head above the view, so from the middle of a long reply the first
 * click lands on the prompt that started it — the question the reader wants their answer to —
 * and the next click walks to the one before that.
 */
export function previousPromptTop(
  tops: number[],
  scrollTop: number,
): number | null {
  let target: number | null = null;
  for (const top of tops) {
    if (isAboveTheView(top, scrollTop)) target = top;
  }
  return target;
}

/** Where a jump that "reveals this head" puts the scroll position. */
export function headScrollTop(top: number, inset = TURN_HEAD_INSET_PX): number {
  return Math.max(0, top - inset);
}

/**
 * The per-frame anchor sync, measured lazily.
 *
 * A forward scan reads the box of every head above the top edge, which for a view hugging
 * the bottom of a long session is *every turn in the transcript*, on every streamed frame —
 * hundreds of layout reads where the two answers need only the heads near the top edge.
 * Since tops ascend, the first head at or above the edge found from the newest end **is** the
 * active turn, and the newest head clear above the edge — at most one more step back per
 * head sharing the edge band — is the prompt the corner jumps to. `headTop` is called once
 * per measured head, newest first, so the walk costs what it looks at.
 *
 * Answers the same pair a full forward scan would, for the same `tops` and scroll position;
 * `jump-targets.test.ts` holds them equal.
 */
export function anchorScan(
  count: number,
  headTop: (index: number) => number,
  scrollTop: number,
): { activeIndex: number; previousTop: number | null } {
  let active = -1;
  let activeTop = 0;
  for (let k = count - 1; k >= 0; k--) {
    const top = headTop(k);
    if (isAnchoredAtTheView(top, scrollTop)) {
      active = k;
      activeTop = top;
      break;
    }
  }
  // No head is at or above the edge — the transcript starts below the view's first line.
  // Like the forward scan, the first turn owns the view and nothing is above it to jump to.
  if (active < 0) return { activeIndex: 0, previousTop: null };
  // The active head is itself usually the newest one clear above the edge; only when it
  // sits inside the band does the walk step further back (heads inside the band are
  // contiguous, so this ends within a line height or two).
  let previousTop = isAboveTheView(activeTop, scrollTop) ? activeTop : null;
  for (let k = active - 1; previousTop === null && k >= 0; k--) {
    const top = headTop(k);
    if (isAboveTheView(top, scrollTop)) previousTop = top;
  }
  return { activeIndex: active, previousTop };
}
