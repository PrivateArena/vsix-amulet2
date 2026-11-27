/**
 * How fast the child's model is writing, from the two counters the payload reports.
 *
 * Nothing about a child reaches the RPC pipe, so the card cannot sample a child's stream the way the
 * "Working" indicator samples the parent's — see `../../progress-bar/token-rate.ts` for that one, which
 * differentiates streamed characters over the client's own wall clock. What pi-subagent ships instead is a
 * pair of cumulative counters on the parent tool's `details`: output tokens, and the generation time those
 * tokens claim (`durationMs` per response, request start to response end). Their ratio is a rate as soon as
 * there is one response in it, and its denominator excludes every tool call the child waited on — which is
 * the difference between "how fast does this model write" and "how often did this child pause".
 *
 * The window is measured in that same generation time rather than in wall-clock seconds, so a three-minute
 * build cannot dilute the figure into a number that means the tool, not the model.
 */
import { roundTokenRate } from '../../progress-bar/token-rate';
import type { SubagentGenerated } from './subagent-details';

/** Trailing span of model time a live rate is averaged over — a handful of child turns. */
const RATE_WINDOW_MS = 20_000;
/** Shortest generation span a rate may be claimed from: below this, one response is noise. */
const MIN_RATE_MS = 2_000;
/** Fewest tokens a rate may be claimed from, for the same reason. */
const MIN_RATE_TOKENS = 8;
/** The window is a few ticks deep; the counter only steps once per finished response. */
const MAX_SAMPLES = 32;

/** One point of the run's production record. */
interface RateSample {
  tokens: number;
  ms: number;
}

export interface SubagentRateMeter {
  /**
   * Fold in what the card was just told and answer with the current tokens per second, or null when the
   * payload has not reported enough of a run to have a speed yet.
   *
   * `running` picks the question: a live card is asked "how fast is it going", a settled one "how fast was
   * the run" — so a finished child is measured over all of its own time rather than over its report turn.
   */
  measure(
    generated: SubagentGenerated | undefined,
    running: boolean,
  ): number | null;
}

/** Tokens per second over the newest samples whose generation time fits the window. */
function windowRate(samples: RateSample[]): number | null {
  const last = samples[samples.length - 1];
  if (!last) return null;
  let i = samples.length - 1;
  while (i > 0 && last.ms - samples[i - 1].ms <= RATE_WINDOW_MS) i--;
  const first = samples[i];
  return between(first, last);
}

/** The rate between two points of the counters, or null when neither side carries a measurement. */
function between(from: RateSample, to: RateSample): number | null {
  const ms = to.ms - from.ms;
  const tokens = to.tokens - from.tokens;
  if (ms < MIN_RATE_MS || tokens < MIN_RATE_TOKENS) return null;
  return roundTokenRate((tokens * 1000) / ms);
}

export function createSubagentRateMeter(): SubagentRateMeter {
  const samples: RateSample[] = [];
  return {
    measure(generated, running) {
      if (!generated) return null;
      const { outputTokens, ms } = generated;
      const last = samples[samples.length - 1];
      // Counters that went backwards are a different run in the same card (a reload, a fresh mount of the
      // meter against a payload from an older one): forget the history rather than average across it.
      if (last && (outputTokens < last.tokens || ms < last.ms))
        samples.length = 0;
      const fresh = samples[samples.length - 1];
      if (!fresh || fresh.tokens !== outputTokens || fresh.ms !== ms) {
        samples.push({ tokens: outputTokens, ms });
        if (samples.length > MAX_SAMPLES) samples.shift();
      }
      if (running) {
        const live = windowRate(samples);
        if (live != null) return live;
      }
      // Whole run, either because it ended or because the window holds nothing yet.
      return between({ tokens: 0, ms: 0 }, { tokens: outputTokens, ms });
    },
  };
}

/**
 * The rate in the footer's vocabulary: `8.4 t/s`, `120 t/s`.
 *
 * The unit is the one the "Working" indicator already uses, so the two readouts of the same model cannot
 * look like two different measurements.
 */
export function subagentRateText(rate: number | null): string {
  if (rate == null || !Number.isFinite(rate) || rate <= 0) return '';
  return `${rate} t/s`;
}
