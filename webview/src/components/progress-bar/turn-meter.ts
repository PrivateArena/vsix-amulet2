/**
 * The live throughput meter: accumulates samples across ticks and smooths them.
 *
 * Kept out of the hook so it can be tested by replaying a message stream with synthetic clocks (see
 * `turn-meter.test.ts`); the hook only supplies the clock, the streaming message, and the re-render.
 *
 * Two measurements of the same thing arrive at different times, so the meter holds both:
 *
 * - the **authoritative** one, folded once per response at `message_end`: output tokens over the runtime's own
 *   `durationMs`, minus the measured prefill. Summing the halves across the run's responses (rather than
 *   averaging their ratios) weights them by time, which is what a throughput figure means.
 * - the **window** one, sampled while a response is in flight: characters of output at the model's measured
 *   chars-per-token, differentiated over a trailing span of arrival times. It is the only thing available
 *   mid-call, and it is biased low — everything between the model and the pixel is in its denominator.
 *
 * So the window is seeded by, and never allowed to disagree wildly with, what the runtime has already said.
 */
import type {
  ContentBlock,
  GeneratedTokens,
  Usage,
} from '../../../../shared/protocol';
import {
  countOutputTokens,
  generationMs,
  NO_BASELINE,
  prefillTokensPerSecond,
  roundTokenRate,
  timeToFirstToken,
  windowRate,
  type RateSample,
  type TokenBaseline,
} from './token-rate';

/** Trailing span the decode rate is averaged over, so a burst is not mistaken for a rate. */
const DECODE_WINDOW_MS = 4000;
/** No new output for this long retires both rates: a tool is running, not the model. */
const DECODE_IDLE_MS = 2000;
/** Cap on kept samples — the window is a handful of ticks. */
const MAX_SAMPLES = 32;
/** Weight of a new reading in the smoothed rate. */
const DECODE_SMOOTHING = 0.35;
/** How far the live window may pull the readoff away from the runtime's own figure, in either direction. */
const WINDOW_TRUST = 2;

export interface TokenRates {
  /** Output (decode) tokens per second of the model right now. */
  decode: number | null;
  /** Prompt (prefill) tokens per second of the latest API call. */
  prefill: number | null;
  /**
   * True when `decode` is a character estimate rather than a counted figure — set only by the subagent
   * fallback in `use-token-rates.ts` (the child's stream sample, see `subagent-rate.ts`), never by the turn
   * meter, whose numbers are counted or calibrated against counted ones. The readout prints a `~` with it.
   */
  estimated?: boolean;
}

export const NO_RATES: TokenRates = { decode: null, prefill: null };

/** The slice of an assistant message the meter can measure. */
export interface MeteredMessage {
  uid: string;
  content: ContentBlock[];
  usage?: Usage;
  /** Arrival stamps, see `UiMessage`. */
  startedAt?: number;
  firstTokenAt?: number;
  /** The runtime's own cost pair, present once the response ended. */
  generated?: GeneratedTokens;
  /** Only the message the runtime is still writing may be sampled. */
  streaming?: boolean;
}

export interface TurnMeter {
  /**
   * Tell the meter that `message` has finished, if it has.
   *
   * Called with whatever message the hook is looking at, streaming or not: the meter folds a response exactly
   * once, and only one it watched stream, so a transcript scrolled back to an older run can never be mistaken
   * for the run in progress.
   */
  fold(message: MeteredMessage | null): void;
  /** Measure the turn at `now`; `message` is the streaming assistant message, or null. */
  measure(now: number, message: MeteredMessage | null): TokenRates;
}

export function createTurnMeter(): TurnMeter {
  const samples: RateSample[] = [];
  let baseline: TokenBaseline = NO_BASELINE;
  /** Message the samples are currently counting, and its booked output tokens. */
  let uid = '';
  let messageTokens = 0;
  /** Output tokens of the whole turn: what the samples accumulate. */
  let total = 0;
  let lastGrowth = 0;
  let decode: number | null = null;
  let prefill: number | null = null;
  /** The run so far as the runtime itself measured it: summed halves, so the ratio is time-weighted. */
  let authTokens = 0;
  let authMs = 0;
  /** Responses whose pair is already in that sum, so a tick that re-reads one changes nothing. */
  const folded = new Set<string>();
  /** Responses this meter watched stream — the only ones allowed into the sum. */
  const watched = new Set<string>();
  /** Cached count of the last measurement, valid while the message content is untouched. */
  let counted: { baseline: TokenBaseline; tokens: number } = {
    baseline: NO_BASELINE,
    tokens: 0,
  };
  let lastContent: ContentBlock[] | null = null;
  let lastUsage: Usage | undefined;

  /** The run's own measured speed, or null while no response has finished yet. */
  const measuredRate = () => (authMs > 0 ? (authTokens * 1000) / authMs : null);

  return {
    fold(message) {
      if (!message || message.streaming) return;
      const { uid: id, generated } = message;
      if (!generated || folded.has(id) || !watched.has(id)) return;
      // The response's own time, with the prompt's taken out — see `generationMs`.
      const ms = generationMs(
        generated,
        timeToFirstToken(message.startedAt, message.firstTokenAt),
      );
      if (generated.outputTokens <= 0 || ms <= 0) return;
      folded.add(id);
      authTokens += generated.outputTokens;
      authMs += ms;
    },
    measure(now, message) {
      if (message) {
        if (message.uid !== uid) {
          // A new API call: restart the window here rather than let it span the gap
          // since the previous one — that gap is a tool call, not decode — and restart
          // the calibration, since `usage.output` is per message and not per turn.
          uid = message.uid;
          messageTokens = 0;
          // The calibration is *not* reset: what one of this model's tokens costs does not change between
          // two calls of the same run, and the first message is where the constant would otherwise win.
          lastContent = null;
          lastUsage = undefined;
          samples.length = 0;
          watched.add(uid);
          // Start from what the runtime has already measured rather than from nothing: the window needs a
          // few hundred milliseconds of output before it can say anything, and a rate that appears out of
          // nowhere mid-answer is a rate the reader cannot use.
          decode = measuredRate() ?? decode;
        }
        if (message.content !== lastContent || message.usage !== lastUsage) {
          counted = countOutputTokens(
            message.uid,
            message.content,
            message.usage,
            baseline,
          );
          baseline = counted.baseline;
          lastContent = message.content;
          lastUsage = message.usage;
        }
        if (counted.tokens > messageTokens) {
          // Sample the turn total, not the message count: the run's output is what
          // stays monotone across the several API calls one turn makes.
          total += counted.tokens - messageTokens;
          messageTokens = counted.tokens;
          lastGrowth = now;
          samples.push({ at: now, tokens: total });
          if (samples.length > MAX_SAMPLES) samples.shift();
        }
        const rate = windowRate(samples, now, DECODE_WINDOW_MS);
        if (rate != null) {
          const from = decode ?? measuredRate() ?? rate;
          const blended = from + (rate - from) * DECODE_SMOOTHING;
          // A window reading may move the figure, but not by more than the factor the estimate itself is
          // worth: the client counts characters and times arrivals, and both are its own, not the model's.
          const limit = measuredRate();
          decode =
            limit == null
              ? blended
              : Math.min(
                  Math.max(blended, limit / WINDOW_TRUST),
                  limit * WINDOW_TRUST,
                );
        }
        const measuredPrefill = prefillTokensPerSecond(
          message.usage,
          timeToFirstToken(message.startedAt, message.firstTokenAt),
        );
        if (measuredPrefill != null) prefill = measuredPrefill;
      }
      if (now - lastGrowth > DECODE_IDLE_MS) {
        // Nothing is generating: an average over the gap describes a tool call, and a prefill measured minutes
        // ago is not the current speed. So the readout is just the elapsed time until the model starts
        // producing again — the measured sums stay, and seed the next call's reading.
        decode = null;
        prefill = null;
        samples.length = 0;
      }
      return {
        decode: decode == null ? null : roundTokenRate(decode),
        prefill: prefill == null ? null : roundTokenRate(prefill),
      };
    },
  };
}
