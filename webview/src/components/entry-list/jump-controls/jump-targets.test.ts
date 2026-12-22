import { describe, expect, it } from 'vitest';
import {
  anchorScan,
  HEAD_SLOP_PX,
  headScrollTop,
  isAboveTheView,
  isAnchoredAtTheView,
  previousPromptTop,
} from './jump-targets';

/** Three prompts, 400px apart, heads at 100 / 500 / 900. */
const TOPS = [100, 500, 900];

describe('previousPromptTop', () => {
  it('walks to the head of the prompt the reader is inside', () => {
    // Deep in the second reply: the prompt that started it is the one to go back to.
    expect(previousPromptTop(TOPS, 700)).toBe(500);
  });

  it('walks one further back once the reader is above that prompt', () => {
    // The head of prompt 2 is 30px above the fold, so it is still the nearest one above.
    expect(previousPromptTop(TOPS, 530)).toBe(500);
    // And from its head, the answer is the prompt before it.
    expect(previousPromptTop(TOPS, 400)).toBe(100);
  });

  it('ignores a head that only just crossed the top edge', () => {
    // A jump to a head this close would move the view by nothing, so it is "at" the edge.
    expect(previousPromptTop(TOPS, 500)).toBe(100);
    expect(previousPromptTop(TOPS, 500 + HEAD_SLOP_PX - 1)).toBe(100);
  });

  it('answers null at the first prompt', () => {
    expect(previousPromptTop(TOPS, 60)).toBeNull();
    expect(previousPromptTop(TOPS, 102)).toBeNull();
  });

  it('answers null for a transcript with no user turn', () => {
    expect(previousPromptTop([], 900)).toBeNull();
  });
});

describe('the two edge rules', () => {
  it('calls a head near the top the anchored turn', () => {
    expect(isAnchoredAtTheView(500, 490)).toBe(true);
    expect(isAnchoredAtTheView(500, 400)).toBe(false);
  });

  it('calls a head above the top an earlier turn', () => {
    expect(isAboveTheView(500, 900)).toBe(true);
    // 3px of headroom is inside the slop, so the reader still counts as looking at it.
    expect(isAboveTheView(500, 503)).toBe(false);
  });

  it('agrees that anything above the view is anchored to it', () => {
    // `syncActiveTurn` stops scanning at the anchored edge, so a head that counts as
    // "earlier" must never sit past the point where it stops.
    for (let top = -200; top < 1200; top += 7) {
      if (isAboveTheView(top, 600))
        expect(isAnchoredAtTheView(top, 600)).toBe(true);
    }
  });
});

describe('headScrollTop', () => {
  it('leaves a little air above the head it jumped to', () => {
    expect(headScrollTop(500)).toBe(492);
  });

  it('never asks for a negative scroll position', () => {
    expect(headScrollTop(3)).toBe(0);
  });
});

/** The forward walk `syncActiveTurn` did before heads were measured lazily. */
function forwardScan(
  tops: number[],
  scrollTop: number,
): { activeIndex: number; previousTop: number | null } {
  let activeIndex = 0;
  let previous: number | null = null;
  for (let k = 0; k < tops.length; k++) {
    if (!isAnchoredAtTheView(tops[k], scrollTop)) break;
    activeIndex = k;
    if (isAboveTheView(tops[k], scrollTop)) previous = tops[k];
  }
  return { activeIndex, previousTop: previous };
}

describe('anchorScan', () => {
  it('answers what a forward scan answers, for random transcripts', () => {
    let seed = 42;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let run = 0; run < 500; run++) {
      const count = Math.floor(rnd() * 24);
      const tops: number[] = [];
      // Heads climb by up to 30px, so several can share the 20px edge band — the case
      // the backward step-back past the active head exists for.
      let top = rnd() * 400 - 200;
      for (let k = 0; k < count; k++) {
        top += Math.floor(rnd() * 30);
        tops.push(top);
      }
      const scrollTop = rnd() * 1400 - 100;
      expect(anchorScan(count, (k) => tops[k], scrollTop)).toEqual(
        forwardScan(tops, scrollTop),
      );
    }
  });

  it('measures the newest heads first, so a view at the bottom costs a few reads', () => {
    const tops = Array.from({ length: 150 }, (_, k) => k * 400);
    const scrollTop = tops[149];
    const measured: number[] = [];
    const got = anchorScan(
      tops.length,
      (k) => {
        measured.push(k);
        return tops[k];
      },
      scrollTop,
    );
    expect(got).toEqual({ activeIndex: 149, previousTop: tops[148] });
    // The active head, then one step back for the prompt: never the whole transcript.
    expect(measured).toEqual([149, 148]);
  });

  it('says the first turn owns the view when every head is below the edge', () => {
    // A short transcript scrolled to its head: the forward scan never assigns an active
    // head and leaves the first turn, and there is no prompt above to jump to.
    expect(anchorScan(3, (k) => [1000, 1100, 1200][k], 500)).toEqual({
      activeIndex: 0,
      previousTop: null,
    });
  });
});
