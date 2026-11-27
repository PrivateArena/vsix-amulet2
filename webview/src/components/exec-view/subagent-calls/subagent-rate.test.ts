import { describe, expect, it } from 'vitest';
import { createSubagentRateMeter, subagentRateText } from './subagent-rate';

/** A payload as the card would be told it: the counters after some number of finished responses. */
const gen = (outputTokens: number, ms: number) => ({ outputTokens, ms });

describe('createSubagentRateMeter', () => {
  it('has no speed to report until the run has produced something measurable', () => {
    expect(createSubagentRateMeter().measure(undefined, true)).toBeNull();
    // A response whose time is unknown is not a rate: its tokens have no denominator.
    expect(createSubagentRateMeter().measure(gen(500, 0), true)).toBeNull();
    // Nor is a run that has written a few tokens in a few hundred milliseconds.
    expect(createSubagentRateMeter().measure(gen(4, 200), true)).toBeNull();
  });

  it('answers a first-seen payload with the run so far', () => {
    // A card mounted mid-run, or reloaded after it: no history to differentiate, so the honest
    // number is what the child has done in total. 600 tokens in 40 seconds of model time.
    expect(createSubagentRateMeter().measure(gen(600, 40_000), true)).toBe(15);
  });

  it('measures the newest span of the run, not the whole of it', () => {
    const meter = createSubagentRateMeter();
    expect(meter.measure(gen(400, 40_000), true)).toBe(10);
    // Then the child spent its next 60 seconds of wall clock in a tool, and wrote 600 tokens in
    // 20 seconds of generation. The window is the model's own time, so the tool is not in the answer.
    expect(meter.measure(gen(1000, 60_000), true)).toBe(30);
  });

  it('falls back to the whole run while the newest span holds no measurement', () => {
    const meter = createSubagentRateMeter();
    expect(meter.measure(gen(5, 1_000), true)).toBeNull();
    // One more response: the span between the two samples is 4 tokens, under the floor — but the
    // run as a whole now carries a measurement, and that is what the footer says.
    expect(meter.measure(gen(9, 3_000), true)).toBe(3);
  });

  it('drops a span wider than the window', () => {
    const meter = createSubagentRateMeter();
    // A slow patch, long ago: 100 tokens in 100 seconds.
    expect(meter.measure(gen(100, 100_000), true)).toBe(1);
    // Then 25 seconds of model time the child wrote nothing (a long build), and the newest span is
    // outside the window — so the figure is the run's, not one measured across the wait.
    expect(meter.measure(gen(100, 125_000), true)).toBe(0.8);
    // A response finally lands: the window now reaches from the end of the wait to it.
    expect(meter.measure(gen(400, 135_000), true)).toBe(30);
  });

  it('reports the whole run once it has ended', () => {
    const meter = createSubagentRateMeter();
    expect(meter.measure(gen(400, 40_000), true)).toBe(10);
    expect(meter.measure(gen(1000, 60_000), true)).toBe(30);
    // Settled: "how fast was that child" is its whole run, not its last report turn.
    expect(meter.measure(gen(1000, 60_000), false)).toBe(17);
  });

  it('starts over when the counters go backwards', () => {
    const meter = createSubagentRateMeter();
    meter.measure(gen(1000, 60_000), true);
    // A payload from another run in the same card: averaging across the two would name a speed
    // belonging to neither, so the history is forgotten and this reads as a first-seen run.
    expect(meter.measure(gen(10, 2_000), true)).toBe(5);
  });

  it('gives one decimal below 10 and whole numbers above', () => {
    expect(createSubagentRateMeter().measure(gen(90, 12_000), true)).toBe(7.5);
    expect(createSubagentRateMeter().measure(gen(91, 12_000), true)).toBe(7.6);
    expect(createSubagentRateMeter().measure(gen(600, 40_000), true)).toBe(15);
  });
});

describe('subagentRateText', () => {
  it('prints nothing when there is no measurement', () => {
    expect(subagentRateText(null)).toBe('');
    expect(subagentRateText(0)).toBe('');
    expect(subagentRateText(Number.NaN)).toBe('');
  });

  it('uses the unit the Working indicator already uses', () => {
    expect(subagentRateText(8.4)).toBe('8.4 t/s');
    expect(subagentRateText(120)).toBe('120 t/s');
  });
});
