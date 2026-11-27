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
import type { SubagentGenerated, SubagentStream } from './subagent-details';

/** Trailing span of model time a live rate is averaged over — a handful of child turns. */
const RATE_WINDOW_MS = 20_000;
/** Shortest generation span a rate may be claimed from: below this, one response is noise. */
const MIN_RATE_MS = 2_000;
/** Fewest tokens a rate may be claimed from, for the same reason. */
const MIN_RATE_TOKENS = 8;
/** The window is a few ticks deep; the counter only steps once per finished response. */
const MAX_SAMPLES = 32;
/**
 * Shortest decode span, and fewest tokens, the *live* rate may be claimed from. These mirror the producer's
 * own rule (`pi-subagent/card/details.ts::formatRate`: 1 s, 10 tokens) rather than the wider floors of the
 * windowed maths below: the decode window is one response measured on the runtime's clock, not a heartbeat
 * that needs two finished responses to say anything — which is the whole point of `details.stream`.
 */
const STREAM_MIN_MS = 1_000;
const STREAM_MIN_TOKENS = 10;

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

/** A rate, and whether the token count being divided is the character estimate rather than the provider's. */
export interface SubagentRate {
  rate: number;
  estimated: boolean;
}

/**
 * The speed of the response that is streaming right now, or null while there is nothing measurable in flight.
 *
 * This is the only figure that can answer before the first response ends, and it is already the runtime's own
 * measurement: `decodeMs` is first-token → now on the same clock as `generated.ms`, so the prefill is out and no
 * client arrival is in. Two rules the producer's contract imposes (`pi-subagent/streaming.ts`):
 * - the sample is **never** differentiated against an earlier one — it resets per response, and `turn` is a
 *   hint, not an identifier — so this function is stateless by construction;
 * - its `outputTokens` is **never** folded into the `generated` series — an estimate can land above the
 *   provider's measured count, which would step the series backwards and wipe the window meter's history.
 */
export function liveDecodeRate(
  stream: SubagentStream | undefined,
): SubagentRate | null {
  // No `decodeMs` is still prefill: `ms` would divide the prompt's cost as if the model had written it.
  if (stream?.decodeMs == null) return null;
  if (
    stream.decodeMs < STREAM_MIN_MS ||
    stream.outputTokens < STREAM_MIN_TOKENS
  ) {
    return null;
  }
  const perSecond = (stream.outputTokens * 1000) / stream.decodeMs;
  if (!Number.isFinite(perSecond) || perSecond <= 0) return null;
  return { rate: roundTokenRate(perSecond), estimated: stream.estimated };
}

/**
 * One card's speed: the live decode window while the child writes, else the windowed maths over `generated`.
 *
 * The stream wins whenever it carries a measurement — that is what makes a first response show a rate ~1 s
 * into it instead of after two responses finished. Between responses (no `stream`, or one still prefilling)
 * the meter answers as it always did, and a settled card never reads the stream at all: the producer says it
 * is absent there, and "how fast was that run" is the finished responses' figure.
 */
export function measureSubagentRate(
  meter: SubagentRateMeter,
  details: { generated?: SubagentGenerated; stream?: SubagentStream },
  running: boolean,
): SubagentRate | null {
  // Fold first, answer second: a snapshot the live window outvotes is still a point the windowed series
  // must know about, or the figure between two responses would fall back over holes of its own making.
  const measured = meter.measure(details.generated, running);
  const live = running ? liveDecodeRate(details.stream) : null;
  if (live) return live;
  return measured == null ? null : { rate: measured, estimated: false };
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
 * The rate in the footer's vocabulary: `8.4 t/s`, `~12 t/s`, `120 t/s`.
 *
 * The unit is the one the "Working" indicator already uses, so the two readouts of the same model cannot
 * look like two different measurements. The leading `~` is the honesty rule for the in-flight sample: a
 * character-estimated count is ±2×, and a number on a card must never look more certain than its data.
 */
export function subagentRateText(rate: SubagentRate | null): string {
  if (rate == null || !Number.isFinite(rate.rate) || rate.rate <= 0) return '';
  return `${rate.estimated ? '~' : ''}${rate.rate} t/s`;
}
