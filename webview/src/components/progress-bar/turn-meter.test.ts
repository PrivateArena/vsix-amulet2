import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ContentBlock,
  HostMessage,
  RpcEvent,
  Usage,
} from '../../../../shared/protocol';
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

const blocks = (chars: number): ContentBlock[] => [
  { type: 'text', text: 'x'.repeat(chars) },
];

const message = (over: Partial<MeteredMessage> = {}): MeteredMessage => ({
  uid: 'a1',
  content: [],
  ...over,
});

describe('turn meter', () => {
  it('stays silent without a streaming message or output', () => {
    const meter = createTurnMeter();
    expect(meter.measure(0, null)).toEqual(NO_RATES);
    expect(meter.measure(1000, message())).toEqual(NO_RATES);
    expect(meter.measure(5000, message({ content: blocks(8) }))).toEqual(
      NO_RATES,
    );
  });

  it('reports the decode rate of a steady stream', () => {
    const meter = createTurnMeter();
    // 40 characters (10 tokens) per second, ticked every second; the first tick
    // only plants a sample, since one sample is not a rate.
    meter.measure(1000, message({ content: blocks(40) }));
    for (let at = 2000; at <= 6000; at += 1000) {
      expect(
        meter.measure(at, message({ content: blocks(40 * (at / 1000)) }))
          .decode,
      ).toBeCloseTo(10, 0);
    }
  });

  it('keeps one continuous rate across the messages of a turn', () => {
    const meter = createTurnMeter();
    // Two messages of 10 tokens each a second apart: the turn runs at 10 tokens/second.
    expect(
      meter.measure(1000, message({ content: blocks(40) })).decode,
    ).toBeNull();
    expect(
      meter.measure(2000, message({ uid: 'a2', content: blocks(40) })).decode,
    ).toBeNull(); // the window restarts with the new API call
    expect(
      meter.measure(3000, message({ uid: 'a2', content: blocks(80) })).decode,
    ).toBeCloseTo(10, 0);
  });

  it('never lets a rate span the gap between two API calls', () => {
    const meter = createTurnMeter();
    meter.measure(1000, message({ content: blocks(400) })); // 100 tokens
    // A tool runs for a second and a half, then the next message starts.
    const rates = meter.measure(
      2500,
      message({ uid: 'a2', content: blocks(40) }),
    );
    expect(rates.decode).toBeNull();
    expect(
      meter.measure(3000, message({ uid: 'a2', content: blocks(60) })).decode,
    ).toBeCloseTo(10, 0); // 5 tokens in the 500ms since the first sample of a2
  });

  it('retires both rates while the model is not generating', () => {
    const meter = createTurnMeter();
    meter.measure(
      1000,
      message({
        content: blocks(40),
        usage: usage({ input: 1000 }),
        startedAt: 500,
        firstTokenAt: 1000,
      }),
    );
    const streaming = meter.measure(
      2000,
      message({
        content: blocks(80),
        usage: usage({ input: 1000 }),
        startedAt: 500,
        firstTokenAt: 1000,
      }),
    );
    expect(streaming.decode).not.toBeNull();
    expect(streaming.prefill).toBeCloseTo(2000, 0);
    // A tool call: nothing arrives, so neither reading describes the current speed.
    expect(meter.measure(6000, null)).toEqual(NO_RATES);
  });

  it('derives the prefill rate once usage and the first token are both known', () => {
    const meter = createTurnMeter();
    const streaming = message({
      content: blocks(40),
      usage: usage({ input: 1000 }),
      startedAt: 1000,
      firstTokenAt: 1500,
    });
    // 1000 prompt tokens in 500ms.
    expect(meter.measure(1600, streaming).prefill).toBeCloseTo(2000, 0);
    // Nothing measurable before the first token arrives.
    const fresh = createTurnMeter();
    expect(
      fresh.measure(1600, message({ content: blocks(40), startedAt: 1600 }))
        .prefill,
    ).toBeNull();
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

  it('measures decode and prefill out of the reducer state of a real stream', () => {
    // The shape pi 1.x sends: zeroed usage on every delta, the real figures only at the
    // first `*_end`, and nothing at all that carries a timestamp.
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
    expect(meter.measure(Date.now(), target())).toEqual(NO_RATES);

    const rates = [600, 1600, 2600, 3600].map((at, i) => {
      vi.setSystemTime(1000 + at);
      state = reducer(
        state,
        host({
          type: 'message_update',
          // The last delta is the block end, where the runtime reports usage at last.
          usage: i === 3 ? usage({ input: 1000, output: 60 }) : usage(),
          assistantMessageEvent: {
            type: 'thinking_delta',
            contentIndex: 0,
            delta: 'x'.repeat(60),
          },
        }),
      );
      return meter.measure(Date.now(), target());
    });

    const message = state.messages[0];
    expect(message.firstTokenAt! - message.startedAt!).toBe(600);
    expect(rates[0].decode).toBeNull();
    expect(rates[1].decode).toBeCloseTo(15, 0); // 60 characters per second
    expect(rates[3].decode).toBeCloseTo(15, 0);
    // 1000 prompt tokens before that first token: 1000 / 0.6s.
    expect(rates[3].prefill).toBeCloseTo(1000 / 0.6, -1);

    // The message settles and the turn goes quiet: the readout goes back to a duration.
    vi.setSystemTime(9000);
    state = reducer(
      state,
      host({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [],
          usage: usage({ output: 60 }),
        },
      }),
    );
    state = reducer(state, host({ type: 'agent_end' }));
    expect(meter.measure(Date.now(), target())).toEqual(NO_RATES);
  });
});

describe('turn meter — the runtime’s own measurements', () => {
  /** A response that ended, as the store holds it: the pair arrived with `message_end`. */
  const settled = (over: Partial<MeteredMessage>): MeteredMessage =>
    message({ streaming: false, ...over });

  const gen = (outputTokens: number, ms: number) => ({ outputTokens, ms });

  it('starts the next call at the speed the runtime reported for the last one', () => {
    const meter = createTurnMeter();
    meter.measure(1000, message({ content: blocks(400) }));
    meter.measure(2000, message({ content: blocks(800) }));
    // 200 output tokens in 4 s of the model’s own time: 50 t/s, whatever the client’s window thought.
    const a1 = settled({
      content: blocks(800),
      usage: usage({ output: 200 }),
      generated: gen(200, 4000),
    });
    meter.fold(a1);
    meter.fold(a1); // a tick that re-reads the same response folds it once

    // The window of a call that has barely started cannot say anything yet — so the readout says what the
    // runtime already proved, instead of staying blank until the characters add up.
    expect(
      meter.measure(3000, message({ uid: 'a2', content: blocks(40) })).decode,
    ).toBe(50);
  });

  it('does not charge the model for reading its prompt', () => {
    const meter = createTurnMeter();
    meter.measure(1000, message({ uid: 'a1', content: blocks(40) }));
    // The measured case: 29 output tokens in a 6 598 ms response whose first token took 6 400 ms. The raw
    // pair is 4.4 t/s; the time the model actually spent writing is 250 ms of the floor.
    meter.fold(
      settled({
        uid: 'a1',
        startedAt: 0,
        firstTokenAt: 6_400,
        generated: gen(29, 6_598),
      }),
    );
    expect(
      meter.measure(7000, message({ uid: 'a2', content: blocks(40) })).decode,
    ).toBe(116);
  });

  it('weights the run’s figure by time, not by response count', () => {
    const meter = createTurnMeter();
    meter.measure(1000, message({ uid: 'a1', content: blocks(40) }));
    meter.fold(settled({ uid: 'a1', generated: gen(1_000, 20_000) })); // 50 t/s
    meter.measure(21000, message({ uid: 'a2', content: blocks(40) }));
    meter.fold(settled({ uid: 'a2', generated: gen(10, 1_000) })); // 10 t/s, and hardly any time
    // 1010 tokens over 21 s — not the average of 50 and 10.
    expect(
      meter.measure(22000, message({ uid: 'a3', content: blocks(40) })).decode,
    ).toBe(48);
  });

  it('lets the live window move the figure, but not outrun it twice over', () => {
    const meter = createTurnMeter();
    meter.measure(1000, message({ uid: 'a1', content: blocks(40) }));
    meter.fold(settled({ uid: 'a1', generated: gen(200, 4000) })); // 50 t/s
    meter.measure(3000, message({ uid: 'a2', content: blocks(40) }));
    // 500 characters in half a second reads as 1000 t/s on the client clock. The estimate is trusted —
    // this model has been measured at 2.5 c/t, so the real figure may be far above 50 — but only to twice
    // the measured speed, because the interval also contains the network, the stdio hop and the renderer.
    const burst = meter.measure(
      3500,
      message({ uid: 'a2', content: blocks(2_040) }),
    );
    expect(burst.decode).toBe(100);
  });

  it('folds nothing it did not watch stream', () => {
    const meter = createTurnMeter();
    // A response off a reloaded transcript, handed in before this run began.
    meter.fold(settled({ uid: 'older', generated: gen(5_000, 1_000) }));
    meter.measure(1000, message({ uid: 'a1', content: blocks(40) }));
    // A short response that the window cannot time either: still no figure to show.
    expect(
      meter.measure(1100, message({ uid: 'a2', content: blocks(40) })).decode,
    ).toBeNull();
  });
});
