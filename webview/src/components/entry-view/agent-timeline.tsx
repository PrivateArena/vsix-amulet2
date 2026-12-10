import { memo } from 'react';
import type { ReactNode } from 'react';
import {
  asText,
  asThinking,
  asToolCall,
  normalizeContent,
} from '../../../../shared/blocks';
import type { ToolExec, ToolStatus, UiMessage } from '../../store';
import { useRedact } from '../../stores/privacy-store';
import { MdRender } from '../md-render';
import { ReasoningBlock } from '../reasoning-block';
import { ExecBlock } from '../exec-view';
import './agent-timeline.scss';

interface AgentTimelineProps {
  /** The assistant/system messages of a single turn, in order. */
  messages: UiMessage[];
  tools: Record<string, ToolExec>;
}

type TimelineKind = 'text' | 'thinking' | 'tool' | 'system' | 'error' | 'caret';

interface TimelineItem {
  key: string;
  kind: TimelineKind;
  /** Tool execution status, only set when `kind === 'tool'`. */
  status?: ToolStatus;
  node: ReactNode;
}

/**
 * Flatten a turn's agent content into a flat list of timeline nodes. Each text
 * paragraph, reasoning block, and tool call becomes its own node so the rail can
 * mark every step of the agent's work — matching the transcript timeline UI.
 */
function buildItems(
  messages: UiMessage[],
  tools: Record<string, ToolExec>,
): TimelineItem[] {
  const items: TimelineItem[] = [];

  for (const m of messages) {
    const isSystem = m.role === 'system';
    // Defensive: a message that somehow carries a non-array body (a runtime we
    // do not normalize yet) must not blank the whole chat view.
    const blocks = normalizeContent(m.content);
    const lastIdx = blocks.length - 1;

    blocks.forEach((block, i) => {
      const active = m.streaming && i === lastIdx;

      const text = asText(block);
      if (text) {
        if (text.text.trim().length === 0) return;
        items.push({
          key: `${m.uid}:${i}`,
          kind: isSystem ? 'system' : 'text',
          node: <MdRender>{text.text}</MdRender>,
        });
        return;
      }

      const thinking = asThinking(block);
      if (thinking) {
        // Skip empty reasoning that produced nothing (ReasoningBlock renders
        // null there) so the rail doesn't carry a dangling dot.
        if (thinking.thinking.trim().length === 0 && !active) return;
        items.push({
          key: `${m.uid}:${i}`,
          kind: 'thinking',
          node: <ReasoningBlock text={thinking.thinking} active={active} />,
        });
        return;
      }

      const call = asToolCall(block);
      if (call) {
        // `partialArgs` is this client's stream buffer: it exists only between
        // `toolcall_start` and `toolcall_end`, so passing it while the reply is still
        // streaming and the runtime has no execution entry yet is what hands the card the
        // arguments in flight — and nothing else keeps a caret lit after the message ends.
        const tool = tools[call.id];
        items.push({
          key: call.id ?? `${m.uid}:${i}`,
          kind: 'tool',
          status: tool?.status ?? 'running',
          node: (
            <ExecBlock
              tool={tool}
              name={call.name}
              args={call.arguments}
              partialArgs={!tool && m.streaming ? call.partialArgs : undefined}
              tools={tools}
            />
          ),
        });
        return;
      }
    });

    // A failed reply says so: pi marks it `stopReason: 'error'` and names the provider's sentence,
    // and the reply can carry no content at all — a rate limit answered before the first token —
    // so the error line is the whole reply and renders on its own.
    if (m.error) {
      items.push({
        key: `${m.uid}:error`,
        kind: 'error',
        node: <ErrorLine message={m.error.message} />,
      });
    }

    // Streaming reply that hasn't emitted any content yet — a blinking caret
    // keeps the rail alive until the first block arrives.
    if (m.streaming && blocks.length === 0) {
      items.push({
        key: `${m.uid}:caret`,
        kind: 'caret',
        node: <span className="caret-blink" />,
      });
    }
  }

  return items;
}

/**
 * One failed reply's error, in the TUI's own words: `Error: <the provider's sentence>`, falling back
 * to `Unknown error` when the runtime named none. Plain text, not markdown — an error string is a
 * quote of the runtime, and a URL in it should stay the text the reader can copy.
 */
function ErrorLine({ message }: { message?: string }) {
  const redact = useRedact();
  const body = message ? redact(message) : 'Unknown error';
  return <div className="error-line">Error: {body}</div>;
}

function propsEqual(a: AgentTimelineProps, b: AgentTimelineProps): boolean {
  if (a.tools !== b.tools) return false;
  if (a.messages.length !== b.messages.length) return false;
  // The reducer keeps unchanged messages referentially stable, so a shallow
  // element compare lets completed turns skip re-rendering while another turn
  // streams.
  for (let i = 0; i < a.messages.length; i++) {
    if (a.messages[i] !== b.messages[i]) return false;
  }
  return true;
}

export const AgentTimeline = memo(function AgentTimeline({
  messages,
  tools,
}: AgentTimelineProps) {
  const items = buildItems(messages, tools);
  if (items.length === 0) return null;

  return (
    <div className="agent-timeline">
      <div className="tl-items">
        {items.map((item) => (
          <div
            key={item.key}
            className={`tl-item tl-${item.kind}${
              item.status ? ` tl-${item.status}` : ''
            }`}>
            <span className="tl-rail" aria-hidden>
              <span className="tl-dot" />
            </span>
            <div className="tl-body">{item.node}</div>
          </div>
        ))}
      </div>
    </div>
  );
}, propsEqual);
