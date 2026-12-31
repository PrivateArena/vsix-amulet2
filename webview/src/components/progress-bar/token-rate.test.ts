import { describe, expect, it } from 'vitest';
import type { Usage } from '../../../../shared/protocol';
import {
  formatTokensPerSecond,
  generatedTokensPerSecond,
  generationMs,
  prefillTokensPerSecond,
  promptTokens,
  timeToFirstToken,
} from './token-rate';

const usage = (over: Partial<Usage> = {}): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  ...over,
});

describe('token-rate — the runtime’s own clock', () => {
  const gen = (outputTokens: number, ms: number) => ({ outputTokens, ms });

  it('takes the prompt out of a response’s time', () => {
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

  it('lands on the server’s own figure', () => {
    // Captured from a live `pi --mode rpc` child against a local server that logs its own decode rate: the
    // two rows are consecutive responses of one turn, the first with a cold 3.5 k-token prompt. The server
    // printed 73.8 and 60.2 t/s; `durationMs` alone says 31.5 and 51.4, which is the gap this subtraction
    // closes. The client's own time-to-first-token (2 037 / 116 ms) is within a few ms of the server's ttft.
    expect(generatedTokensPerSecond(gen(112, 3_557), 2_037)).toBeCloseTo(
      73.8,
      0,
    );
    expect(generatedTokensPerSecond(gen(36, 701), 116)).toBeCloseTo(60.2, -1);
  });
});

describe('token-rate — prefill', () => {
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
