/**
 * Token-throughput maths, shared by the live "Working" indicator and the subagent card.
 *
 * Every figure here is the runtime's, not the client's. `message_end` carries `usage.output` beside
 * `durationMs`, pi's monotonic request-start→response-end span of that one response, and {@link
 * generatedTokensPerSecond} turns that pair into the number a provider's own dashboard prints. The client
 * contributes exactly two stamps to it — the arrival of `message_start` and of the first output delta, whose
 * difference is time-to-first-token — because `durationMs` contains the prefill and has to be relieved of it.
 *
 * Nothing here samples a response *in flight*. The client's arrival clock cannot be corrected — network, the
 * stdio hop, Reduced Motion's pacing and React's render are all inside its intervals, and they can only ever
 * make the answer slower — so a mid-call number was the reason this readout used to read lower than the
 * server's log line, and it cost a character scan of the growing message on every tick to produce one.
 *
 * Prefill keeps the same shape: it cannot be sampled live at all (the prompt is not counted until the runtime
 * reports usage, which is after the first token by definition), so it stays derived from time-to-first-token
 * and reads as "how fast the prompt went in", not a hard prefill benchmark.
 */
import type { GeneratedTokens, Usage } from '../../../../shared/protocol';
import { formatTokens } from '../../utils/format';

/** Shortest window a decode rate may be computed from; also the floor of a decode span. */
export const MIN_DECODE_WINDOW_MS = 500;

/** Below these, the prefill figure is dominated by round-trip latency rather than prompt size. */
export const MIN_PREFILL_TTFT_MS = 50;
export const MIN_PREFILL_PROMPT_TOKENS = 32;

/**
 * Time-to-first-token of one message, measured from arrival stamps, or null while
 * either half is still unknown.
 */
export function timeToFirstToken(
  startedAt: number | undefined,
  firstTokenAt: number | undefined,
): number | undefined {
  if (startedAt == null || firstTokenAt == null) return undefined;
  return Math.max(0, firstTokenAt - startedAt);
}

/**
 * The part of a finished response that was spent *writing*, rather than reading the prompt.
 *
 * `durationMs` is request start → response end, so a call with a big fresh prompt pays its whole prefill here —
 * and a 9 k-token prefill measured against 29 output tokens is what made the readout say 4 t/s for a model
 * writing at thirty. The client's time-to-first-token is the same span from the other side (arrival stamps,
 * so it also pays for the network), which is the only prefill figure either side of the wire has.
 *
 * Falls back to the whole response when the stamps are missing or say the first token arrived with the last,
 * and never returns 0 for a response that took time: a denominator of 0 is a rate of infinity.
 *
 * The subtraction is what makes the readout agree with the server: measured against a local llama.cpp-style
 * log on two consecutive responses, the server printed 73.8 and 60.2 t/s for pairs this formula reads as 73.7
 * and 61.5, while the raw `output / durationMs` pair printed 31.5 and 51.4 for the same two calls.
 */
export function generationMs(
  generated: GeneratedTokens,
  ttftMs: number | undefined,
): number {
  if (generated.ms <= 0) return 0;
  if (ttftMs == null || ttftMs < MIN_PREFILL_TTFT_MS) return generated.ms;
  return Math.max(generated.ms - ttftMs, MIN_DECODE_WINDOW_MS / 2);
}

/**
 * The runtime's own throughput for one finished response, or null while either half is missing.
 *
 * This is the figure a provider's dashboard prints: tokens it counted, over time it measured. Nothing about it
 * depends on how fast the client's renderer happened to keep up.
 */
export function generatedTokensPerSecond(
  generated: GeneratedTokens | undefined,
  ttftMs: number | undefined,
): number | null {
  if (!generated || generated.outputTokens <= 0) return null;
  const ms = generationMs(generated, ttftMs);
  if (ms <= 0) return null;
  return (generated.outputTokens * 1000) / ms;
}

/** Prompt tokens the runtime had to process for one call, cached reads included. */
export function promptTokens(usage?: Usage): number {
  if (!usage) return 0;
  return (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
}

/**
 * A rate the way a human reads one: one decimal below 10, whole numbers above.
 *
 * Enough resolution to tell 8.4 t/s from 5.1 t/s on a slow local model, and none of the
 * re-render churn that a hundred digits of a fast one would cause. Shared by the "Working"
 * indicator and the subagent card so both round the same number the same way.
 */
export function roundTokenRate(rate: number): number {
  return rate < 10 ? Math.round(rate * 10) / 10 : Math.round(rate);
}

/**
 * Prefill (prompt processing) rate from the measured time-to-first-token, or null
 * while either half of the measurement is still unknown or too small to be meaningful.
 */
export function prefillTokensPerSecond(
  usage: Usage | undefined,
  ttftMs: number | undefined,
): number | null {
  if (ttftMs == null || ttftMs < MIN_PREFILL_TTFT_MS) return null;
  const tokens = promptTokens(usage);
  if (tokens < MIN_PREFILL_PROMPT_TOKENS) return null;
  return tokens / (ttftMs / 1000);
}

/** Rate for the readout: whole tokens per second, magnitude-suffixed like the context meter. */
export function formatTokensPerSecond(tokensPerSecond: number): string {
  return formatTokens(Math.round(tokensPerSecond));
}
