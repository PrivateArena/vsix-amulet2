/**
 * The tokens-per-second of one subagent run.
 *
 * The windowed half of the measurement is stateful — the meter remembers the `generated` counter values this
 * card has been shown — but pure: the payload carries its own time, so there is no clock to tick and nothing to
 * poll. That makes the measurement a plain function of the sequence of payloads, so it happens **during render**:
 * an effect would add a frame of "no speed yet" to every card, and would not run at all in a server render, which
 * is what the card's tests use.
 *
 * Which also means a re-render that brings no new payload changes nothing: the meter folds a counter it has
 * already seen and answers with the same number it gave last time. While the child sits in a tool the counters do
 * not move, so the readout simply keeps saying what it said — it is never re-asked on a timer.
 *
 * The live half (`details.stream`) needs no history at all: `decodeMs` is already the runtime's own decode span
 * of the response in flight, so it answers on the first sample the floors accept — which is what shows a rate
 * ~1 s into a child's FIRST response. Its estimated count never enters the meter (see `subagent-rate.ts`), so
 * the windowed series stays exactly what it was.
 *
 * A card mounted for the first time with no stream to read has no history to differentiate, and answers with
 * the run's own average, which is the honest number for a child whose beginning it never saw.
 */
import { useRef } from 'react';
import {
  createSubagentRateMeter,
  measureSubagentRate,
  type SubagentRate,
  type SubagentRateMeter,
} from './subagent-rate';
import type { SubagentDetailsView } from './subagent-details';

export function useSubagentRate(
  details: SubagentDetailsView,
  running: boolean,
): SubagentRate | null {
  const meterRef = useRef<SubagentRateMeter | null>(null);
  if (!meterRef.current) meterRef.current = createSubagentRateMeter();
  return measureSubagentRate(meterRef.current, details, running);
}
