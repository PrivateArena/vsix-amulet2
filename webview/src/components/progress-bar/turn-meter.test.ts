import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage, RpcEvent, Usage } from '../../../../shared/protocol';
import { initialState, reducer } from '../../store';
import { createTurnMeter, NO_RATES, type MeteredMessage } from './turn-meter';

const usage = (over: Partial<Usage> = {}): Usage => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  ...over,
});

const gen = (outputTokens: number, ms: number) => ({ outputTokens, ms });

/** A message the meter has watched stream and the runtime has finished writing. */
const settled = (over: Partial<MeteredMessage>): MeteredMessage =>
  ({ uid: 'a1', streaming: false, ...over }) as MeteredMessage;

/** Watch `uid`, then fold its finished message: the pair of calls the hook performs. */
const watchedFold = (
  meter: ReturnType<typeof createTurnMeter>,
  message: MeteredMessage,
) => {
  meter.follow({ uid: message.uid, streaming: true });
  meter.fold(message);
};

describe('turn meter', () => {
  it('says nothing until a response has finished', () => {
    const meter = createTurnMeter();
    expect(meter.read()).toEqual(NO_RATES);
    // A streaming message is never a measurement: `durationMs` does not exist yet.
    meter.follow({ uid: 'a1', streaming: true });
    expect(meter.read()).toEqual(NO_RATES);
  });

  it('folds one finished response into the runtime’s own figure', () => {
    const meter = createTurnMeter();
    // 112 tokens in 3 557 ms of which the first token took 2 037: the server said 73.8 t/s for this call.
    watchedFold(
      meter,
      settled({
        startedAt: 0,
        firstTokenAt: 2_037,
        generated: gen(112, 3_557),
        usage: usage({ input: 3_551 }),
      }),
    );
    const rates = meter.read();
    expect(rates.decode).toBeCloseTo(73.8, 0);
    // 3 551 prompt tokens before that first token.
    expect(rates.prefill).toBeCloseTo(3_551 / 2.037, -1);
  });

  it('folds a response exactly once, whatever re-reads it', () => {
    const meter = createTurnMeter();
    const a1 = settled({
      startedAt: 0,
      firstTokenAt: 100,
      generated: gen(200, 4_100),
    });
    watchedFold(meter, a1);
    const once = meter.read();
    meter.fold(a1);
    meter.fold(a1);
    expect(meter.read()).toEqual(once);
  });

  it('folds nothing it did not watch stream', () => {
    const meter = createTurnMeter();
    // A response off a reloaded transcript, or one that ended before this component mounted.
    meter.fold(settled({ uid: 'older', generated: gen(5_000, 1_000) }));
    expect(meter.read()).toEqual(NO_RATES);
  });

  it('refuses a response whose pair is incomplete', () => {
    const meter = createTurnMeter();
    // No `generated` at all (a deferred response has no duration), and an empty numerator.
    watchedFold(meter, settled({ uid: 'a1', startedAt: 0, firstTokenAt: 100 }));
    watchedFold(meter, settled({ uid: 'a2', generated: gen(0, 1_000) }));
    expect(meter.read()).toEqual(NO_RATES);
  });

  it('weights the run’s figure by time, not by response count', () => {
    const meter = createTurnMeter();
    watchedFold(meter, settled({ uid: 'a1', generated: gen(1_000, 20_000) })); // 50 t/s
    watchedFold(meter, settled({ uid: 'a2', generated: gen(10, 1_000) })); // 10 t/s, and hardly any time
    // 1 010 tokens over 21 s — not the average of 50 and 10.
    expect(meter.read().decode).toBe(48);
  });

  it('forgets the run when it is reset', () => {
    const meter = createTurnMeter();
    watchedFold(meter, settled({ uid: 'a1', generated: gen(200, 4_000) }));
    expect(meter.read().decode).toBe(50);
    meter.reset();
    expect(meter.read()).toEqual(NO_RATES);
    // Nothing is remembered as watched either: the same settled message, re-offered, folds into nothing.
    meter.fold(settled({ uid: 'a1', generated: gen(200, 4_000) }));
    expect(meter.read()).toEqual(NO_RATES);
  });

  it('keeps the prefill figure of the latest response that reported one', () => {
    const meter = createTurnMeter();
    watchedFold(
      meter,
      settled({
        uid: 'a1',
        startedAt: 0,
        firstTokenAt: 500,
        generated: gen(100, 1_500),
        usage: usage({ input: 1_000 }),
      }),
    );
    expect(meter.read().prefill).toBeCloseTo(2_000, 0);
    // A response with no prompt to speak of leaves the last measurement standing.
    watchedFold(
      meter,
      settled({
        uid: 'a2',
        startedAt: 10_000,
        firstTokenAt: 10_010,
        generated: gen(100, 1_500),
        usage: usage({ input: 5 }),
      }),
    );
    expect(meter.read().prefill).toBeCloseTo(2_000, 0);
  });
});

describe('turn meter — replayed wire events', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const host = (event: RpcEvent) => ({
    type: 'host' as const,
    message: { type: 'rpcEvent', event } satisfies HostMessage,
  });

  it('measures nothing while a response streams and the server’s figure once it ends', () => {
    // The shape pi 1.x sends: zeroed usage on every delta, the real figures only at the
    // first `*_end`, and `durationMs` on the settled message alone.
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    let state = reducer(
      initialState,
      host({
        type: 'message_start',
        message: { role: 'assistant', content: [], usage: usage() },
      }),
    );
    const target = () =>
      state.messages.find((m) => m.uid === state.currentUid) ?? null;
    const meter = createTurnMeter();

    for (const [i, at] of [2_037, 3_000, 4_000, 4_700].entries()) {
      vi.setSystemTime(1000 + at);
      state = reducer(
        state,
        host({
          type: 'message_update',
          usage: i === 3 ? usage({ input: 3_551, output: 112 }) : usage(),
          assistantMessageEvent: {
            type: 'thinking_delta',
            contentIndex: 0,
            delta: 'x'.repeat(60),
          },
        }),
      );
      meter.follow(target());
      // Nothing is measurable mid-call, and the meter does not pretend otherwise.
      expect(meter.read()).toEqual(NO_RATES);
    }

    const message = state.messages[0];
    expect(message.firstTokenAt! - message.startedAt!).toBe(2_037);

    vi.setSystemTime(4781);
    state = reducer(
      state,
      host({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [],
          // req=45 of a live capture: 112 tokens, 3 557 ms of the runtime's clock, server said 73.8 t/s.
          usage: usage({ input: 3_551, output: 112, totalTokens: 3_663 }),
          durationMs: 3_557,
        },
      }),
    );
    const ended = state.messages[0];
    expect(ended.generated).toEqual({ outputTokens: 112, ms: 3_557 });
    meter.fold(ended);
    expect(meter.read().decode).toBeCloseTo(73.8, 0);
    expect(meter.read().prefill).toBeCloseTo(3_551 / 2.037, -1);

    // The turn goes quiet: the last measurement stands, because it is a fact about the run, not a heartbeat.
    vi.setSystemTime(20_000);
    state = reducer(state, host({ type: 'agent_end' }));
    meter.follow(target());
    expect(meter.read().decode).toBeCloseTo(73.8, 0);
  });
});
