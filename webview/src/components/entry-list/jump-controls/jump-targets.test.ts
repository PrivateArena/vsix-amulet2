import { describe, expect, it } from 'vitest';
import {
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
