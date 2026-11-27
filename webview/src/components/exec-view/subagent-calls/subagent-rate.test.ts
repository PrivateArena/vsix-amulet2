import { describe, expect, it } from 'vitest';
import {
  createSubagentRateMeter,
  liveDecodeRate,
  measureSubagentRate,
  subagentRateText,
} from './subagent-rate';
import type { SubagentStream } from './subagent-details';

/** A payload as the card would be told it: the counters after some number of finished responses. */
const gen = (outputTokens: number, ms: number) => ({ outputTokens, ms });

/** A stream sample as the reader hands it over: the response in flight, decoding. */
const stream = (over: Partial<SubagentStream> = {}): SubagentStream => ({
  turn: 1,
  ms: 3_000,
  decodeMs: 2_000,
  chars: 240,
  outputTokens: 60,
  estimated: false,
  ...over,
});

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

describe('liveDecodeRate', () => {
  it('measures the response in flight over its own decode window', () => {
    // 60 tokens over the 2 seconds since the first token: 30 t/s, prefill excluded by construction.
    expect(
      liveDecodeRate(stream({ decodeMs: 2_000, outputTokens: 60 })),
    ).toEqual({
      rate: 30,
      estimated: false,
    });
    expect(
      liveDecodeRate(stream({ decodeMs: 1_200, outputTokens: 18 })),
    ).toEqual({ rate: 15, estimated: false });
  });

  it('waits for the first token: prefill is not decode', () => {
    expect(liveDecodeRate(undefined)).toBeNull();
    // `ms` alone would divide the prompt's cost as if the model had written it.
    expect(
      liveDecodeRate(stream({ decodeMs: undefined, ms: 30_000 })),
    ).toBeNull();
  });

  it('refuses a span or a count below the floor', () => {
    // The floors mirror the producer's own rule (`pi-subagent/card/details.ts::formatRate`).
    expect(liveDecodeRate(stream({ decodeMs: 999 }))).toBeNull();
    expect(liveDecodeRate(stream({ outputTokens: 9 }))).toBeNull();
  });

  it('says so when the count is the character estimate', () => {
    expect(liveDecodeRate(stream({ estimated: true }))).toEqual({
      rate: 30,
      estimated: true,
    });
  });

  it('answers from the sample alone, never against the previous one', () => {
    // Two consecutive responses, the second restarting the counters lower: a function with no history
    // cannot differentiate across the boundary, so each sample answers for itself.
    expect(
      liveDecodeRate(stream({ turn: 2, decodeMs: 2_000, outputTokens: 60 })),
    ).toEqual({ rate: 30, estimated: false });
    expect(
      liveDecodeRate(stream({ turn: 3, decodeMs: 1_500, outputTokens: 30 })),
    ).toEqual({ rate: 20, estimated: false });
  });
});

describe('measureSubagentRate', () => {
  it('prefers the live decode window over the windowed maths', () => {
    const meter = createSubagentRateMeter();
    // The finished responses measured 10 t/s; the response decoding right now writes at 30.
    expect(
      measureSubagentRate(
        meter,
        { generated: gen(400, 40_000), stream: stream() },
        true,
      ),
    ).toEqual({ rate: 30, estimated: false });
  });

  it('falls back to the windowed maths when no response is decoding', () => {
    const meter = createSubagentRateMeter();
    // Still prefilling…
    expect(
      measureSubagentRate(
        meter,
        {
          generated: gen(400, 40_000),
          stream: stream({ decodeMs: undefined }),
        },
        true,
      ),
    ).toEqual({ rate: 10, estimated: false });
    // …and the older runtime that reports no stream at all.
    expect(
      measureSubagentRate(meter, { generated: gen(400, 40_000) }, true),
    ).toEqual({ rate: 10, estimated: false });
  });

  it('never folds the in-flight estimate into the generated series', () => {
    const meter = createSubagentRateMeter();
    // An estimate that lands far above what the provider will measure is safe here: it rides past the
    // meter, which must never see it — a step backwards in the series would wipe its history.
    expect(
      measureSubagentRate(
        meter,
        {
          generated: gen(100, 10_000),
          stream: stream({
            decodeMs: 1_000,
            outputTokens: 500,
            estimated: true,
          }),
        },
        true,
      ),
    ).toEqual({ rate: 500, estimated: true });
    // The next snapshot has no stream (the response just ended): the window still knows the first
    // sample — it was folded even though the live figure outvoted it — and answers across the two.
    expect(
      measureSubagentRate(meter, { generated: gen(300, 20_000) }, true),
    ).toEqual({ rate: 20, estimated: false });
  });

  it('ignores the stream on a settled card', () => {
    const meter = createSubagentRateMeter();
    // The producer says `stream` is always absent once the run settled; a payload that broke that
    // promise still gets the finished responses' figure, not a phantom decode window.
    expect(
      measureSubagentRate(
        meter,
        { generated: gen(1_000, 60_000), stream: stream() },
        false,
      ),
    ).toEqual({ rate: 17, estimated: false });
  });
});

describe('subagentRateText', () => {
  it('prints nothing when there is no measurement', () => {
    expect(subagentRateText(null)).toBe('');
    expect(subagentRateText({ rate: 0, estimated: false })).toBe('');
    expect(subagentRateText({ rate: Number.NaN, estimated: false })).toBe('');
  });

  it('uses the unit the Working indicator already uses', () => {
    expect(subagentRateText({ rate: 8.4, estimated: false })).toBe('8.4 t/s');
    expect(subagentRateText({ rate: 120, estimated: false })).toBe('120 t/s');
  });

  it('marks the character estimate with a leading tilde', () => {
    // ±2× on the count: a number on a card must never look more certain than the data behind it.
    expect(subagentRateText({ rate: 12, estimated: true })).toBe('~12 t/s');
  });
});
