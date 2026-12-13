import { describe, expect, it } from 'vitest';
import type { SessionStats, Usage } from '../../../../../shared/protocol';
import type { UiMessage } from '../../../store';
import { contextTokensOf, contextUsageOf } from './context-usage';

const usage = (
  input: number,
  output: number,
  total = input + output,
): Usage => ({
  input,
  output,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: total,
});

const stats = (contextUsage?: SessionStats['contextUsage']): SessionStats => ({
  userMessages: 1,
  assistantMessages: 1,
  toolCalls: 0,
  toolResults: 0,
  totalMessages: 2,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  cost: 0,
  contextUsage,
});

const assistant = (streaming: boolean, u?: Usage): UiMessage => ({
  uid: 'a1',
  role: 'assistant',
  content: [],
  streaming,
  usage: u,
});

describe('contextTokensOf', () => {
  it('uses totalTokens, falling back to the sum of the buckets', () => {
    expect(contextTokensOf(usage(2880, 15))).toBe(2895);
    expect(
      contextTokensOf({ ...usage(2880, 15), totalTokens: 0, cacheRead: 40 }),
    ).toBe(2935);
  });

  it('treats an all-zero usage as "not reported yet"', () => {
    expect(contextTokensOf(undefined)).toBeNull();
    expect(contextTokensOf(usage(0, 0, 0))).toBeNull();
  });
});

const compaction = (tokensAfter: number | undefined): UiMessage => ({
  uid: 'c1',
  role: 'compaction',
  content: [],
  streaming: false,
  compaction: {
    outcome: 'done',
    reason: 'manual',
    endedAt: 0,
    tokensBefore: 150_000,
    tokensAfter,
  },
});

describe('contextUsageOf', () => {
  it('needs a context window to say anything', () => {
    expect(contextUsageOf(null, [])).toBeNull();
    expect(contextUsageOf(stats(), [])).toBeNull();
    expect(
      contextUsageOf(stats({ tokens: 100, contextWindow: 0, percent: 0 }), []),
    ).toBeNull();
  });

  it('ignores a missing or nullish contextUsage (pi after a compaction)', () => {
    expect(
      contextUsageOf(stats({ tokens: 0, contextWindow: 0, percent: 0 }), []),
    ).toBeNull();
    expect(
      contextUsageOf({ ...stats(), contextUsage: undefined }, []),
    ).toBeNull();
  });

  it('falls back to the compaction estimate while usage is unreported', () => {
    // `contextUsage.tokens` is null right after a compaction, until the next assistant
    // response — without the estimate the meter disappears exactly when the reader wants to
    // watch the context drop.
    const cleared = stats({
      tokens: null,
      contextWindow: 200_000,
      percent: null,
    });
    expect(contextUsageOf(cleared, [compaction(32_000)])).toEqual({
      tokens: 32_000,
      contextWindow: 200_000,
      percent: 16,
      live: false,
    });
    // A card with no estimate leaves the meter off, as before.
    expect(contextUsageOf(cleared, [compaction(undefined)])).toBeNull();
    // The runtime's own reading wins again as soon as it has one.
    expect(
      contextUsageOf(
        stats({ tokens: 40_000, contextWindow: 200_000, percent: 20 }),
        [compaction(32_000)],
      )?.tokens,
    ).toBe(40_000);
  });

  it('reports the runtime figure when the agent is idle', () => {
    const view = contextUsageOf(
      stats({ tokens: 117_500, contextWindow: 470_592, percent: 24.97 }),
      [assistant(false, usage(9_999_999, 9_999_999))],
    );
    expect(view).toEqual({
      tokens: 117_500,
      contextWindow: 470_592,
      percent: 25,
      live: false,
    });
  });

  it('holds the runtime figure across a tool call, then follows the next request', () => {
    // A tool call is the case the meter cannot read off its own transcript: the reply has stopped streaming (so
    // there is no live figure), and the result the call just produced is not in the runtime's answer either —
    // `get_session_stats` counts persisted messages, and the host pushes on `turn_end`. So the ring holds still
    // rather than dropping to the finished message's count, which is smaller than the context the call left.
    const before = contextUsageOf(
      stats({ tokens: 117_500, contextWindow: 200_000, percent: 58.75 }),
      [assistant(false, usage(110_000, 200, 110_200))],
    );
    expect(before).toEqual({
      tokens: 117_500,
      contextWindow: 200_000,
      percent: 59,
      live: false,
    });
    // The next request carries the result, and the first delta that reports usage says so: the meter moves at the
    // same moment the provider's own count does, not one turn late.
    const after = contextUsageOf(
      stats({ tokens: 117_500, contextWindow: 200_000, percent: 58.75 }),
      [
        assistant(false, usage(110_000, 200, 110_200)),
        assistant(true, usage(160_000, 10, 160_010)),
      ],
    );
    expect(after?.tokens).toBe(160_010);
    expect(after?.percent).toBe(80);
    expect(after?.live).toBe(true);
  });

  it('follows the streaming message instead of the stale baseline', () => {
    const view = contextUsageOf(
      stats({ tokens: 1000, contextWindow: 10_000, percent: 10 }),
      [
        assistant(false, usage(500, 500)),
        { ...assistant(true), uid: 'u1', role: 'user' },
        assistant(true, usage(4000, 600, 4600)),
      ],
    );
    expect(view?.tokens).toBe(4600);
    expect(view?.percent).toBe(46);
    expect(view?.live).toBe(true);
  });

  it('keeps the last known figure while the first deltas still carry zero usage', () => {
    const view = contextUsageOf(
      stats({ tokens: 1234, contextWindow: 10_000, percent: 12 }),
      [assistant(true, usage(0, 0, 0))],
    );
    expect(view?.tokens).toBe(1234);
    expect(view?.live).toBe(false);
  });

  it('clamps the percentage into 0..100', () => {
    const over = contextUsageOf(
      stats({ tokens: 12_000, contextWindow: 10_000, percent: 120 }),
      [],
    );
    expect(over?.percent).toBe(100);
  });
});
