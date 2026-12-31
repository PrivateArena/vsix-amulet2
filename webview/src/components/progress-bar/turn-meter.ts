/**
 * The throughput meter: one fold per finished response, and nothing else.
 *
 * Kept out of the hook so it can be tested by handing it finished responses (see `turn-meter.test.ts`); the
 * hook only supplies the messages, tells the meter which one streamed, and re-renders when a fold changes the
 * figure. There is no timer here and no sampling of a response in flight: the only measurement the client can
 * make mid-call is its own arrival clock, and that one is biased low by everything between the model and the
 * pixel (see `token-rate.ts`), so a fold at `message_end` replaced it. The readout moves once per response.
 *
 * What it holds:
 *
 * - the **decode** figure — output tokens over the runtime's own `durationMs` minus the measured prefill,
 *   summed across the run's responses (adding the halves rather than averaging their ratios), which weights
 *   them by time; and
 * - the **prefill** figure — prompt tokens over the measured time-to-first-token of the latest response.
 *
 * A response is folded exactly once, and only one this meter watched stream, so a transcript scrolled back to
 * an older run can never be mistaken for the run in progress.
 */
import type { GeneratedTokens, Usage } from '../../../../shared/protocol';
import {
  generationMs,
  prefillTokensPerSecond,
  roundTokenRate,
  timeToFirstToken,
} from './token-rate';

export interface TokenRates {
  /** Output (decode) tokens per second, as the runtime measured the responses so far. */
  decode: number | null;
  /** Prompt (prefill) tokens per second of the latest response. */
  prefill: number | null;
  /**
   * True when `decode` is a character estimate rather than a counted figure — set only by the subagent
   * fallback in `use-token-rates.ts` (the child's stream sample, see `subagent-rate.ts`), never by the turn
   * meter, whose numbers are counted. The readout prints a `~` with it.
   */
  estimated?: boolean;
}

export const NO_RATES: TokenRates = { decode: null, prefill: null };

/** The slice of an assistant message the meter can measure. */
export interface MeteredMessage {
  uid: string;
  usage?: Usage;
  /** Arrival stamps, see `UiMessage`. */
  startedAt?: number;
  firstTokenAt?: number;
  /** The runtime's own cost pair, present once the response ended. */
  generated?: GeneratedTokens;
  /** Only the message the runtime is still writing may be un-folded. */
  streaming?: boolean;
}

export interface TurnMeter {
  /**
   * Tell the meter which message is streaming now, so its eventual fold is believed.
   *
   * Called on every render with whatever message the hook is looking at: a response this meter never saw
   * streaming is history, not this run, and stays out of the sum.
   */
  follow(message: MeteredMessage | null): void;
  /**
   * Book `message` once it has finished. Called with the message that *was* streaming: only one it watched, and
   * only once per response id, so a re-render over the same settled message changes nothing.
   */
  fold(message: MeteredMessage | null): void;
  /** Forget the run: the next fold starts the sum over, as it does after a remount. */
  reset(): void;
  /** The current readout: the run so far as the runtime measured it. */
  read(): TokenRates;
}

export function createTurnMeter(): TurnMeter {
  /** Output tokens and generation time of every folded response — the ratio of these two is the readout. */
  let authTokens = 0;
  let authMs = 0;
  let prefill: number | null = null;
  /**
   * Responses this meter watched stream — the only ones allowed into the sum, and each only once:
   * `fold` retires the id whether or not it could measure anything.
   */
  const watched = new Set<string>();

  return {
    follow(message) {
      if (message?.streaming) watched.add(message.uid);
    },
    fold(message) {
      if (!message || message.streaming) return;
      const { uid: id, generated } = message;
      // A settled message gets one look whether or not it can be folded: a stopped or failed
      // response has no pair, and keeping it "watched" would only grow the set.
      const wasWatched = watched.delete(id);
      if (!generated || !wasWatched) return;
      const ttftMs = timeToFirstToken(message.startedAt, message.firstTokenAt);
      // The response's own time, with the prompt's taken out — see `generationMs`.
      const ms = generationMs(generated, ttftMs);
      if (generated.outputTokens <= 0 || ms <= 0) return;
      authTokens += generated.outputTokens;
      authMs += ms;
      const measuredPrefill = prefillTokensPerSecond(message.usage, ttftMs);
      if (measuredPrefill != null) prefill = measuredPrefill;
    },
    reset() {
      authTokens = 0;
      authMs = 0;
      prefill = null;
      watched.clear();
    },
    read() {
      const decode = authMs > 0 ? (authTokens * 1000) / authMs : null;
      return {
        decode: decode == null ? null : roundTokenRate(decode),
        prefill: prefill == null ? null : roundTokenRate(prefill),
      };
    },
  };
}
