import { useEffect, useRef, useState } from 'react';
import { useChatState } from '../../contexts/chat-context';
import type { ToolExec, UiMessage } from '../../store';
import {
  createTurnMeter,
  NO_RATES,
  type TokenRates,
  type TurnMeter,
} from './turn-meter';
import {
  isSubagentTool,
  resolveSubagentCard,
} from '../exec-view/subagent-calls/subagent-details';
import {
  createSubagentRateMeter,
  measureSubagentRate,
  type SubagentRate,
  type SubagentRateMeter,
} from '../exec-view/subagent-calls/subagent-rate';

/** Re-measurement period: steadier than the delta stream, cheaper than one per token. */
const TICK_MS = 400;

/**
 * The assistant message currently streaming, which is the message the runtime is
 * generating into — `currentUid`, not a scan for a `streaming` flag: a run that ended
 * without a `message_end` (a Stop, a dropped event) leaves that flag set, and the next
 * run would otherwise start out reporting the previous run's throughput.
 */
function streamingMessage(
  messages: UiMessage[],
  currentUid: string | null,
): UiMessage | null {
  if (!currentUid) return null;
  const message = messages.find((m) => m.uid === currentUid);
  return message && message.role === 'assistant' && message.streaming
    ? message
    : null;
}

/**
 * The one running `subagent` call the bar may speak for, or null when none runs — or when more
 * than one does. A bar rate carries no label, so it belongs to a run nothing competes with; two
 * parallel children would make any number on it a lie about some child. Nested calls are skipped:
 * the bar describes the timeline, and only the parent of a nested call is on it.
 */
export function soleRunningSubagent(
  tools: Record<string, ToolExec>,
): ToolExec | null {
  let found: ToolExec | null = null;
  for (const tool of Object.values(tools)) {
    if (tool.status !== 'running' || tool.parentToolCallId != null) continue;
    if (!isSubagentTool(tool.toolName)) continue;
    if (found) return null;
    found = tool;
  }
  return found;
}

/**
 * Live token throughput of the running turn.
 *
 * The readout stays on `NO_RATES` — so the indicator renders only its duration — until
 * there is a measurement worth showing, and it dies with the component, which is what
 * keeps a rate from surviving into the next run.
 *
 * While a lone `subagent` call runs and no assistant message is streaming, the bar borrows that
 * child's figure (see `subagent-rate.ts`): the child's deltas never reach the pipe, so the turn
 * meter can only fade to nothing for the whole run — a silence that reads as a hung agent. The
 * child's own payload carries the clock, so the fallback reads the card's reader
 * (`resolveSubagentCard`) rather than inventing a second measurement.
 */
export function useTokenRates(): TokenRates {
  const { messages, currentUid, tools } = useChatState();
  const meterRef = useRef<TurnMeter | null>(null);
  if (!meterRef.current) meterRef.current = createTurnMeter();
  const targetRef = useRef<UiMessage | null>(null);
  /** The tools as of the last render: the interval tick must not measure a stale map. */
  const toolsRef = useRef(tools);
  toolsRef.current = tools;
  /** The child the bar is currently timing, and the window meter folded against it. */
  const childRef = useRef<{ id: string; meter: SubagentRateMeter } | null>(
    null,
  );
  const [rates, setRates] = useState<TokenRates>(NO_RATES);

  // Runs after every render, and it is the only thing that tells the meter a response is over: the moment the
  // streaming target moves, the message it *was* is still in this same array, now carrying the `generated`
  // pair that `message_end` wrote into it. Nothing else can catch that instant — the next tick may already be
  // looking at the following call, and a message that ended without ever becoming the target is not this run's.
  useEffect(() => {
    const next = streamingMessage(messages, currentUid);
    const ended = targetRef.current;
    if (ended && ended.uid !== next?.uid) {
      const settled = messages.find((m) => m.uid === ended.uid) ?? ended;
      meterRef.current?.fold(settled);
    }
    targetRef.current = next;
  });

  useEffect(() => {
    const meter = meterRef.current!;
    /** The lone running child's speed, or null when the bar has no child to read for. */
    const childRate = (): SubagentRate | null => {
      const tool = soleRunningSubagent(toolsRef.current);
      if (!tool) {
        childRef.current = null;
        return null;
      }
      if (childRef.current?.id !== tool.toolCallId) {
        // A different child (or the next run): the window belongs to the card it was folded on.
        childRef.current = {
          id: tool.toolCallId,
          meter: createSubagentRateMeter(),
        };
      }
      const details = resolveSubagentCard(
        tool.toolName,
        tool.details,
        tool.args,
      );
      return details
        ? measureSubagentRate(childRef.current.meter, details, true)
        : null;
    };
    const tick = () => {
      let next = meter.measure(Date.now(), targetRef.current);
      if (!targetRef.current) {
        // Nothing of the parent's own is streaming: if exactly one child runs and has a figure,
        // that is the speed of this moment — fresher than the meter's fading last reading.
        const child = childRate();
        if (child) {
          next = {
            decode: child.rate,
            prefill: null,
            estimated: child.estimated,
          };
        }
      }
      setRates((prev) =>
        prev.decode === next.decode &&
        prev.prefill === next.prefill &&
        prev.estimated === next.estimated
          ? prev
          : next,
      );
    };
    const id = setInterval(tick, TICK_MS);
    tick();
    return () => clearInterval(id);
  }, []);

  return rates;
}
