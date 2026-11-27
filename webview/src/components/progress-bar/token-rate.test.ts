import { describe, expect, it } from 'vitest';
import type { ContentBlock, Usage } from '../../../../shared/protocol';
import {
  CHARS_PER_TOKEN,
  countOutputTokens,
  estimateTokens,
  formatTokensPerSecond,
  generatedTokensPerSecond,
  generationMs,
  NO_BASELINE,
  prefillTokensPerSecond,
  promptTokens,
  timeToFirstToken,
  windowRate,
  type RateSample,
} from './token-rate';

const usage = (over: Partial<Usage> = {}): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  ...over,
});

const text = (t: string): ContentBlock[] => [{ type: 'text', text: t }];

describe('token-rate — output counting', () => {
  it('estimates tokens from characters', () => {
    expect(estimateTokens(0)).toBe(0);
    expect(estimateTokens(40)).toBe(10);
    expect(estimateTokens(-5)).toBe(0);
  });

  it('counts text, thinking and streamed tool arguments', () => {
    const blocks: ContentBlock[] = [
      { type: 'thinking', thinking: 'aaaa' },
      { type: 'text', text: 'bbbbbb' },
      { type: 'toolCall', id: 'c1', name: 'bash', partialArgs: '{"comm' },
    ];
    expect(countOutputTokens('m1', blocks, undefined, NO_BASELINE).tokens).toBe(
      estimateTokens(4 + 6 + 6),
    );
  });

  it('anchors on reported usage and estimates only what follows', () => {
    // pi reports usage at block boundaries: 100 output tokens are known while the
    // message has produced 400 characters of them.
    const anchored = countOutputTokens(
      'm1',
      text('x'.repeat(400)),
      usage({ output: 100 }),
      NO_BASELINE,
    );
    expect(anchored.baseline).toEqual({
      uid: 'm1',
      tokens: 100,
      chars: 400,
      charsPerToken: CHARS_PER_TOKEN,
    });
    expect(anchored.tokens).toBe(100);

    // More characters on the same message: the anchor holds, the excess is estimated.
    expect(
      countOutputTokens(
        'm1',
        text('x'.repeat(480)),
        usage({ output: 100 }),
        anchored.baseline,
      ).tokens,
    ).toBe(120);

    // A higher report moves the anchor; a lower one never does.
    expect(
      countOutputTokens(
        'm1',
        text('x'.repeat(500)),
        usage({ output: 130 }),
        anchored.baseline,
      ).baseline.tokens,
    ).toBe(130);
    expect(
      countOutputTokens(
        'm1',
        text('x'.repeat(500)),
        usage({ output: 10 }),
        anchored.baseline,
      ).baseline.tokens,
    ).toBe(100);
  });

  it('re-anchors for a different message instead of inheriting its predecessor', () => {
    const previous = countOutputTokens(
      'm1',
      text('x'.repeat(400)),
      usage({ output: 100 }),
      NO_BASELINE,
    );
    const next = countOutputTokens(
      'm2',
      text(''),
      undefined,
      previous.baseline,
    );
    expect(next.baseline).toEqual({
      uid: 'm2',
      tokens: 0,
      chars: 0,
      charsPerToken: CHARS_PER_TOKEN,
    });
    expect(next.tokens).toBe(0);
  });

  it('learns this model\u2019s chars-per-token from its own reports', () => {
    // Two reports 100 tokens apart, with 250 characters between them: the runtime has just said that one of
    // its tokens costs 2.5 characters. The constant says 4, which is what made the readout report 60 % of the
    // provider's figure on a reasoning model (measured 1.6\u20133.4 c/t on thinking-heavy output).
    const first = countOutputTokens(
      'm1',
      text('x'.repeat(250)),
      usage({ output: 40 }),
      NO_BASELINE,
    );
    const second = countOutputTokens(
      'm1',
      text('x'.repeat(500)),
      usage({ output: 140 }),
      first.baseline,
    );
    // Half-way to the measurement, because one pair of reports is one sample and block ends can straddle a
    // thinking block this side of the count.
    expect(second.baseline.charsPerToken).toBeCloseTo(3.25, 5);
    // The anchor sits exactly on the report, so nothing is estimated at this instant…
    expect(second.tokens).toBe(140);
    // …and what streams after it is counted at the measured rate: 325 more characters are 100 tokens, not
    // the 81 that `CHARS_PER_TOKEN` would have called them.
    expect(
      countOutputTokens(
        'm1',
        text('x'.repeat(825)),
        usage({ output: 140 }),
        second.baseline,
      ).tokens,
    ).toBe(240);

    // A tiny report step is noise, not a measurement: the calibration stays where it was.
    const noisy = countOutputTokens(
      'm1',
      text('x'.repeat(520)),
      usage({ output: 142 }),
      second.baseline,
    );
    expect(noisy.baseline.charsPerToken).toBeCloseTo(3.25, 5);
  });

  it('carries the calibration into the next message instead of restarting at the constant', () => {
    const first = countOutputTokens(
      'm1',
      text('x'.repeat(250)),
      usage({ output: 40 }),
      NO_BASELINE,
    );
    const learned = countOutputTokens(
      'm1',
      text('x'.repeat(500)),
      usage({ output: 140 }),
      first.baseline,
    );
    const next = countOutputTokens(
      'm2',
      text('x'.repeat(200)),
      undefined,
      learned.baseline,
    );
    // m2 has reported nothing, so all of it is estimate \u2014 at the rate this run already measured.
    expect(next.baseline.charsPerToken).toBeCloseTo(3.25, 5);
    expect(next.tokens).toBe(62);
  });
});

describe('token-rate \u2014 the runtime\u2019s own clock', () => {
  const gen = (outputTokens: number, ms: number) => ({ outputTokens, ms });

  it('takes the prompt out of a response\u2019s time', () => {
    // The measured case behind the whole change: a response with a 9 k-token fresh prompt wrote 29 tokens in
    // 6 598 ms, almost all of it prefill. Left in, that prefill is the 4 t/s the readout used to print.
    expect(generationMs(gen(400, 10_000), 2_000)).toBe(8_000);
    // A decode window too thin to time is floored rather than divided by: a rate of infinity is not a speed.
    expect(generationMs(gen(29, 6_598), 6_400)).toBe(250);
    expect(generatedTokensPerSecond(gen(29, 6_598), 6_400)).toBe(116);
    // No stamps yet (a message whose first token arrived before this client was looking): the whole span.
    expect(generationMs(gen(29, 6_598), undefined)).toBe(6_598);
    // The all-cached response, whose 985 ms is nearly pure decode: this is the provider's figure.
    expect(generatedTokensPerSecond(gen(58, 985), undefined)).toBeCloseTo(
      58.9,
      1,
    );
  });

  it('refuses a pair with a missing or empty half', () => {
    expect(generatedTokensPerSecond(undefined, 100)).toBeNull();
    expect(generatedTokensPerSecond(gen(0, 5_000), undefined)).toBeNull();
    expect(generatedTokensPerSecond(gen(100, 0), undefined)).toBeNull();
    // 40 tokens in 2 s: the figure is the run's, not the client's guess.
    expect(generatedTokensPerSecond(gen(40, 2_000), undefined)).toBe(20);
  });
});

describe('token-rate — rates', () => {
  const samples: RateSample[] = [
    { at: 0, tokens: 0 },
    { at: 1000, tokens: 10 },
    { at: 2000, tokens: 40 },
  ];

  it('differentiates samples over the trailing window', () => {
    expect(windowRate(samples, 2000, 4000)).toBeCloseTo(20);
  });

  it('drops samples that fell out of the window', () => {
    // With a 1.5s window the first sample no longer counts: 30 tokens in 1s.
    expect(windowRate(samples, 2000, 1500)).toBeCloseTo(30);
  });

  it('returns null while the window is too thin to mean anything', () => {
    expect(windowRate([], 1000, 4000)).toBeNull();
    expect(windowRate([{ at: 0, tokens: 5 }], 1000, 4000)).toBeNull();
    expect(
      windowRate(
        [
          { at: 1000, tokens: 0 },
          { at: 1200, tokens: 20 },
        ],
        1200,
        4000,
      ),
    ).toBeNull(); // span under the minimum
    expect(
      windowRate(
        [
          { at: 0, tokens: 0 },
          { at: 2000, tokens: 2 },
        ],
        2000,
        4000,
      ),
    ).toBeNull(); // too few tokens moved
  });

  it('sums uncached and cached prompt tokens for the prefill estimate', () => {
    expect(promptTokens(undefined)).toBe(0);
    expect(
      promptTokens(usage({ input: 100, cacheRead: 900, cacheWrite: 50 })),
    ).toBe(1050);
  });

  it('derives the prefill rate from time-to-first-token', () => {
    expect(prefillTokensPerSecond(usage({ input: 1000 }), 500)).toBeCloseTo(
      2000,
    );
    // Nothing measurable before the first token, and nothing meaningful in a tiny prompt.
    expect(
      prefillTokensPerSecond(usage({ input: 1000 }), undefined),
    ).toBeNull();
    expect(prefillTokensPerSecond(undefined, 500)).toBeNull();
    expect(prefillTokensPerSecond(usage({ input: 10 }), 500)).toBeNull();
    expect(prefillTokensPerSecond(usage({ input: 1000 }), 20)).toBeNull();
  });

  it('measures time-to-first-token only when both stamps exist', () => {
    expect(timeToFirstToken(1000, 1400)).toBe(400);
    expect(timeToFirstToken(1000, undefined)).toBeUndefined();
    expect(timeToFirstToken(undefined, 1400)).toBeUndefined();
    expect(timeToFirstToken(1400, 1000)).toBe(0);
  });

  it('formats rates compactly', () => {
    expect(formatTokensPerSecond(52.4)).toBe('52');
    expect(formatTokensPerSecond(999.5)).toBe('1.0k');
    expect(formatTokensPerSecond(1600)).toBe('1.6k');
  });
});
