/**
 * The tokens-per-second of one subagent run.
 *
 * The meter is stateful — it remembers the counter values this card has been shown — but pure: the payload
 * carries its own time, so there is no clock to tick and nothing to poll. That makes the measurement a plain
 * function of the sequence of payloads, so it happens **during render**: an effect would add a frame of "no
 * speed yet" to every card, and would not run at all in a server render, which is what the card's tests use.
 *
 * Which also means a re-render that brings no new payload changes nothing: the meter folds a counter it has
 * already seen and answers with the same number it gave last time. While the child sits in a tool the
 * counters do not move, so the readout simply keeps saying what it said — it is never re-asked on a timer.
 *
 * A card mounted for the first time has no history to differentiate, and answers with the run's own average,
 * which is the honest number for a child whose beginning it never saw.
 */
import { useRef } from 'react';
import {
  createSubagentRateMeter,
  type SubagentRateMeter,
} from './subagent-rate';
import type { SubagentGenerated } from './subagent-details';

export function useSubagentRate(
  generated: SubagentGenerated | undefined,
  running: boolean,
): number | null {
  const meterRef = useRef<SubagentRateMeter | null>(null);
  if (!meterRef.current) meterRef.current = createSubagentRateMeter();
  return meterRef.current.measure(generated, running);
}
