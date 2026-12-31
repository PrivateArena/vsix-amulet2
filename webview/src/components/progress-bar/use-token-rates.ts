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
  type SubagentRateMeter,
} from '../exec-view/subagent-calls/subagent-rate';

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
 * The prompt this run answers, or null before the first one: the uid the bar keys its run on.
 *
 * The bar is mounted on `state.streaming`, which `agent_end` clears — but a run that ends without one (a crash,
 * a dropped event) leaves the bar mounted, and the next `agent_start` would then print the previous run's rate
 * until its first response ended. A new prompt is the one thing a new run always appends, so it is the reset.
 */
function lastUserUid(messages: UiMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return messages[i].uid;
  }
  return null;
}

/**
 * Live token throughput of the running turn.
 *
 * Event-driven, not polled: the figure is recomputed when the streaming message changes or a response settles,
 * never on a timer. There is nothing to measure between two of those events — the only mid-call number the
 * client could make is its own arrival clock, which every hop between the model and the pixel slows down — so
 * a reading stays on screen until the runtime reports the next one.
 *
 * The readout stays on `NO_RATES` — so the indicator renders only its duration — until the first response of
 * the run ends, and it dies with the component, which is what keeps a rate from surviving into the next run.
 *
 * While a lone `subagent` call runs and no assistant message is streaming, the bar borrows that child's figure
 * (see `subagent-rate.ts`): the child's deltas never reach the pipe, so the turn meter can only stay quiet for
 * the whole run. The child's own payload carries the clock, so the fallback reads the card's reader
 * (`resolveSubagentCard`) rather than inventing a second measurement, and it re-reads it when the payload
 * changes — pi-subagent reports at most once a second, so that is the cadence, with no timer of ours.
 */
export function useTokenRates(): TokenRates {
  const { messages, currentUid, tools } = useChatState();
  const meterRef = useRef<TurnMeter | null>(null);
  if (!meterRef.current) meterRef.current = createTurnMeter();
  /** The message this render is measuring, so the next one can be folded when it is gone. */
  const targetRef = useRef<UiMessage | null>(null);
  /** The prompt the metered run answers, so a run the bar never saw end cannot leak its figures. */
  const runRef = useRef<string | null>(null);
  /** The child the bar is currently timing, and the window meter folded against it. */
  const childRef = useRef<{ id: string; meter: SubagentRateMeter } | null>(
    null,
  );
  const [rates, setRates] = useState<TokenRates>(NO_RATES);

  // Runs after every render, and it is the only thing that measures anything: the moment the streaming target
  // moves, the message it *was* is still in this same array, now carrying the `generated` pair that
  // `message_end` wrote into it. Nothing else can catch that instant — the next render may already be looking
  // at the following call, and a message that ended without ever becoming the target is not this run's.
  useEffect(() => {
    const meter = meterRef.current!;
    const run = lastUserUid(messages);
    if (runRef.current !== run) {
      runRef.current = run;
      meter.reset();
    }
    const next = streamingMessage(messages, currentUid);
    meter.follow(next);
    const ended = targetRef.current;
    if (ended && ended.uid !== next?.uid) {
      const settled = messages.find((m) => m.uid === ended.uid);
      if (settled) meter.fold(settled);
    }
    targetRef.current = next;

    let value = meter.read();
    if (!next) {
      // Nothing of the parent's own is streaming: if exactly one child runs and has a figure,
      // that is the speed of this moment — newer than the run average the meter holds, which
      // includes the turns before the child was started.
      const tool = soleRunningSubagent(tools);
      if (tool) {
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
        const child = details
          ? measureSubagentRate(childRef.current.meter, details, true)
          : null;
        if (child)
          value = {
            decode: child.rate,
            prefill: null,
            estimated: child.estimated,
          };
      } else {
        childRef.current = null;
      }
    }
    setRates((prev) =>
      prev.decode === value.decode &&
      prev.prefill === value.prefill &&
      prev.estimated === value.estimated
        ? prev
        : value,
    );
  }, [messages, currentUid, tools]);

  return rates;
}
