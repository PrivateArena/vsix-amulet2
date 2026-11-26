import { describe, expect, it } from 'vitest';
import {
  PROXIMITY_BELOW_PX,
  PROXIMITY_HYSTERESIS_PX,
  PROXIMITY_PX,
  hotZone,
  isProximate,
} from './use-pointer-proximity';

const BOX = { left: 100, top: 100, right: 140, bottom: 180 };
const ZONE = hotZone(BOX);

describe('hotZone', () => {
  it('reaches out on every side but the composer side', () => {
    expect(ZONE).toEqual({
      left: 100 - PROXIMITY_PX,
      top: 100 - PROXIMITY_PX,
      right: 140 + PROXIMITY_PX,
      bottom: 180 + PROXIMITY_BELOW_PX,
    });
  });
});

describe('isProximate', () => {
  it('reveals inside the zone', () => {
    expect(isProximate(ZONE, 120, 140, false)).toBe(true);
    expect(isProximate(ZONE, 100 - PROXIMITY_PX, 140, false)).toBe(true);
  });

  it('stays hidden outside it', () => {
    expect(isProximate(ZONE, 100 - PROXIMITY_PX - 1, 140, false)).toBe(false);
    expect(isProximate(ZONE, 120, 100 - PROXIMITY_PX - 1, false)).toBe(false);
  });

  it('keeps a revealed control shown until the band is crossed', () => {
    // A pointer just outside the zone, on a control already showing: the wheel gesture jitters
    // by single pixels here, and one threshold would strobe the fade.
    const justOutside = 100 - PROXIMITY_PX - 1;
    expect(isProximate(ZONE, justOutside, 140, true)).toBe(true);
    const edge = 100 - PROXIMITY_PX - PROXIMITY_HYSTERESIS_PX;
    expect(isProximate(ZONE, edge, 140, true)).toBe(true);
    expect(isProximate(ZONE, edge - 1, 140, true)).toBe(false);
  });

  it('ignores a point below the box, because that is the composer', () => {
    expect(isProximate(ZONE, 120, 181, false)).toBe(true);
    expect(isProximate(ZONE, 120, 185, false)).toBe(false);
    // Not even for a control that is already showing: Send is not a reason to keep the pair up.
    expect(isProximate(ZONE, 120, 260, true)).toBe(false);
  });
});
