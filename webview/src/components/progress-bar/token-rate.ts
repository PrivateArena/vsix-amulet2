/**
 * Token-throughput maths, shared by the live "Working" indicator and the subagent card.
 *
 * Two clocks are on this wire and they answer different questions, so the readout uses both:
 *
 * - **the runtime's**, which is authoritative and arrives late: `message_end` carries `usage.output` beside
 *   `durationMs`, the monotonic request-start→response-end span of that one response. {@link
 *   generatedTokensPerSecond} turns that pair into the number a provider's own dashboard prints. A finished
 *   response's `usage` also calibrates the *live* path: the span between two reports says what one of this
 *   model's tokens costs in characters, which is the only way to know before the response ends.
 * - **the client's**, which is live and biased: `message_update` deltas arrive with a `usage` block that stays
 *   all-zero until the first `*_end` of the message, so an in-flight call is counted in characters and
 *   differentiated over a trailing window of arrival times. Everything between the model and the pixel — the
 *   network, the stdio hop, Reduced Motion's pacing, React's render — lands in that denominator and can only
 *   ever make the answer slower. Which is why the window is a *seed*, never the final word on a call that has
 *   already told us how long it took.
 *
 * Prefill is the exception: it cannot be sampled live at all (the prompt is not counted until the runtime
 * reports usage, which is after the first token by definition), so it stays derived from time-to-first-token
 * and reads as "how fast the prompt went in", not a hard prefill benchmark.
 */
import type {
  ContentBlock,
  GeneratedTokens,
  Usage,
} from '../../../../shared/protocol';
import { asText, asThinking, asToolCall } from '../../../../shared/blocks';
import { formatTokens } from '../../utils/format';

/**
 * Rough character cost of one token, for extrapolating between usage reports.
 *
 * Only a *starting* value: the real cost is measured per run from the runtime's own reports (see
 * {@link countOutputTokens}), because the constant is the whole difference between a readout that matches the
 * provider and one that is half of it — measured on a reasoning model, thinking ran at 1.6–3.4 chars/token.
 */
export const CHARS_PER_TOKEN = 4;

/** Fewest tokens a usage report must add before its chars-per-token may re-calibrate the count. */
export const MIN_CALIBRATION_TOKENS = 8;

/** How much of a fresh measurement the calibration takes; the run's own history is the better estimate. */
const CALIBRATION_SMOOTHING = 0.5;

/** Shortest window, and fewest tokens, a decode rate may be computed from. */
export const MIN_DECODE_WINDOW_MS = 500;
export const MIN_DECODE_TOKENS = 4;

/** Below these, the prefill figure is dominated by round-trip latency rather than prompt size. */
export const MIN_PREFILL_TTFT_MS = 50;
export const MIN_PREFILL_PROMPT_TOKENS = 32;

/** Characters of model output in a message so far (text, thinking and tool arguments). */
export function outputChars(blocks: ContentBlock[]): number {
  let chars = 0;
  for (const block of blocks) {
    const text = asText(block);
    if (text) {
      chars += text.text.length;
      continue;
    }
    const thinking = asThinking(block);
    if (thinking) {
      chars += thinking.thinking.length;
      continue;
    }
    const call = asToolCall(block);
    if (call) chars += call.partialArgs?.length ?? sizeOf(call.arguments);
  }
  return chars;
}

/** JSON length of parsed tool arguments — a stand-in for the streamed argument text. */
function sizeOf(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === 'string') return value.length;
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return 0;
  }
}

/** Estimated token cost of `chars` characters of output, at the model's measured rate where one is known. */
export function estimateTokens(
  chars: number,
  charsPerToken = CHARS_PER_TOKEN,
): number {
  return Math.max(0, Math.round(chars / Math.max(0.25, charsPerToken)));
}

/** Where a message's output count was last anchored to reported usage. */
export interface TokenBaseline {
  uid: string;
  /** `usage.output` at the anchor. */
  tokens: number;
  /** Output characters at the anchor. */
  chars: number;
  /**
   * Characters per output token, measured between the two anchors of this run (or inherited from the previous
   * message, or still {@link CHARS_PER_TOKEN} until the runtime has reported twice).
   */
  charsPerToken: number;
}

export const NO_BASELINE: TokenBaseline = {
  uid: '',
  tokens: 0,
  chars: 0,
  charsPerToken: CHARS_PER_TOKEN,
};

/**
 * Output tokens produced by one assistant message so far, anchored on reported usage.
 *
 * `usage.output` only updates at block boundaries, so the characters streamed since the anchor are added on top
 * of it. They are added at the model's *own* chars-per-token, measured from the pair of reports around that
 * anchor: a report that moves by N tokens while the text moved by C characters has just told us what one of its
 * tokens costs. A new message — or a higher report for the same one — moves the anchor, which is what keeps the
 * estimate from drifting across a long block, and carries the calibration over from the previous message rather
 * than starting the run over at the constant.
 */
export function countOutputTokens(
  uid: string,
  blocks: ContentBlock[],
  usage: Usage | undefined,
  baseline: TokenBaseline,
): { baseline: TokenBaseline; tokens: number } {
  const chars = outputChars(blocks);
  const reported = usage?.output ?? 0;
  let anchored = baseline;
  if (baseline.uid !== uid) {
    // A new message: nothing is known about it until the runtime reports usage, so its characters are pure
    // estimate until that first report — at the rate this run has already learned.
    anchored = {
      uid,
      tokens: reported,
      chars: reported > 0 ? chars : 0,
      charsPerToken: baseline.charsPerToken,
    };
  } else if (reported > baseline.tokens) {
    // A fresher report describes exactly what has streamed so far, so the span between the two anchors is a
    // measurement rather than a guess. Too small a step is noise, and leaves the calibration alone.
    const gained = reported - baseline.tokens;
    const measured =
      gained >= MIN_CALIBRATION_TOKENS && chars > baseline.chars
        ? (chars - baseline.chars) / gained
        : 0;
    anchored = {
      uid,
      tokens: reported,
      chars,
      charsPerToken:
        measured > 0
          ? baseline.charsPerToken +
            (measured - baseline.charsPerToken) * CALIBRATION_SMOOTHING
          : baseline.charsPerToken,
    };
  }
  return {
    baseline: anchored,
    tokens:
      anchored.tokens +
      estimateTokens(chars - anchored.chars, anchored.charsPerToken),
  };
}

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

export interface RateSample {
  /** Epoch ms of the sample. */
  at: number;
  /** Cumulative output tokens at that instant. */
  tokens: number;
}

/**
 * Tokens/second across the newest span of `samples` that fits in `windowMs`.
 *
 * Returns null while the window is too thin to mean anything (no span, or fewer
 * than `minTokens` moved), which keeps the readout from flickering on a single delta.
 */
export function windowRate(
  samples: RateSample[],
  now: number,
  windowMs: number,
  minTokens = MIN_DECODE_TOKENS,
): number | null {
  if (samples.length < 2) return null;
  const last = samples[samples.length - 1];
  const cut = now - windowMs;
  let i = samples.length - 1;
  while (i > 0 && samples[i - 1].at >= cut) i--;
  const first = samples[i];
  const spanMs = last.at - first.at;
  if (spanMs < Math.min(MIN_DECODE_WINDOW_MS, windowMs)) return null;
  const tokens = last.tokens - first.tokens;
  if (tokens < minTokens) return null;
  return (tokens * 1000) / spanMs;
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
