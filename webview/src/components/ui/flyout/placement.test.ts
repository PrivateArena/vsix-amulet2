import { describe, expect, it } from 'vitest';
import { flipVerticalSide, placeVerticalTop } from './placement';

const VH = 800;
const GAP = 6;
const MARGIN = 8;

function box(
  triggerTop: number,
  height: number,
  extra: Partial<Parameters<typeof placeVerticalTop>[1]> = {},
) {
  return {
    triggerTop,
    triggerBottom: triggerTop + 20,
    viewportHeight: VH,
    gap: GAP,
    margin: MARGIN,
    height,
    ...extra,
  };
}

describe('placeVerticalTop', () => {
  it('anchors a bottom surface under the trigger when it fits', () => {
    expect(placeVerticalTop('bottom', box(200, 300))).toBe(226);
  });

  it('anchors a top surface above the trigger when it fits', () => {
    expect(placeVerticalTop('top', box(600, 300))).toBe(294);
  });

  it('slides a bottom surface that would reach past the viewport back inside it', () => {
    // Trigger near the bottom: 700 + 6 = 706, and 706 + 300 = 1006 is off screen.
    expect(placeVerticalTop('bottom', box(680, 300))).toBe(VH - MARGIN - 300);
  });

  it('slides a top surface that would reach past the header back inside it', () => {
    // 40 - 6 - 300 = -266, so the box keeps its head at the margin instead.
    expect(placeVerticalTop('top', box(40, 300))).toBe(MARGIN);
  });

  it('never moves a box that already fits, on either side', () => {
    const below = placeVerticalTop('bottom', box(100, 200));
    const above = placeVerticalTop('top', box(700, 200));
    expect(below).toBe(126);
    expect(above).toBe(494);
  });

  it('keeps a box taller than the viewport at the top margin', () => {
    expect(placeVerticalTop('bottom', box(400, VH))).toBe(MARGIN);
  });

  it('pushes a bottom surface down to the margin when its trigger sits above it', () => {
    // Trigger bottom at 0, so the anchor (6) is inside the margin.
    expect(placeVerticalTop('bottom', box(-20, 300))).toBe(MARGIN);
  });

  it('uses the trigger edge as the anchor before the box has a measured height', () => {
    expect(placeVerticalTop('bottom', box(300, 0))).toBe(326);
    expect(placeVerticalTop('top', box(300, 0))).toBe(294);
  });
});

describe('flipVerticalSide', () => {
  it('keeps a side that can hold the box', () => {
    expect(flipVerticalSide('top', box(600, 300))).toBe('top');
    expect(flipVerticalSide('bottom', box(200, 300))).toBe('bottom');
  });

  it('flips a top box that does not fit above its trigger to the bottom', () => {
    // The header case: a trigger at the top of the viewport, so a tip kept on top
    // would clamp onto the very button that opened it and eat the click.
    expect(flipVerticalSide('top', box(40, 300))).toBe('bottom');
  });

  it('flips a bottom box that does not fit below its trigger to the top', () => {
    expect(flipVerticalSide('bottom', box(680, 300))).toBe('top');
  });

  it('keeps a box taller than both sides on the requested side', () => {
    expect(flipVerticalSide('bottom', box(400, VH))).toBe('bottom');
  });

  it('keeps the requested side before the box has a measured height', () => {
    expect(flipVerticalSide('top', box(40, 0))).toBe('top');
  });
});
