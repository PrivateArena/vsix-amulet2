import { renderToStaticMarkup } from 'react-dom/server';
import { describe, beforeEach, expect, it, vi } from 'vitest';
import type { ToolExec } from '../../../store';

vi.stubGlobal('acquireVsCodeApi', () => ({
  postMessage: () => {},
  getState: () => undefined,
  setState: () => {},
}));

const { chat } = vi.hoisted(() => ({
  chat: {
    streaming: false,
    bridge: { available: false },
    tools: {},
  } as unknown as Record<string, unknown>,
}));
vi.mock('../../contexts/chat-context', () => ({
  useChatState: () => chat,
  useChatDispatch: () => () => {},
  useReady: () => true,
}));
const { SubagentCalls } = await import('./subagent-calls');

/** What the reducer would hold for a nested call. */
function nested(over: Partial<ToolExec>): ToolExec {
  return {
    toolCallId: over.toolCallId ?? 'P/1',
    toolName: 'bash',
    args: { command: 'make world' },
    status: 'done',
    startedAt: 1,
    ...over,
  } as ToolExec;
}

function body(props: Parameters<typeof SubagentCalls>[0]): string {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    return renderToStaticMarkup(<SubagentCalls {...props} />);
  } finally {
    const reported = errors.mock.calls.map(([message]) => String(message));
    errors.mockRestore();
    reported
      .filter(
        (message) =>
          !message.startsWith(
            'Warning: useLayoutEffect does nothing on the server',
          ),
      )
      .forEach((message) => console.error(message));
  }
}

describe('subagent card body', () => {
  beforeEach(() => {
    Object.assign(chat, { streaming: false, bridge: { available: false } });
  });

  it('gives every nested call its own copy control', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: { status: 'running' },
      calls: [
        nested({
          toolCallId: 'P/1',
          toolName: 'bash',
          args: { command: 'make world' },
        }),
        nested({
          toolCallId: 'P/2',
          toolName: 'read',
          args: { path: 'a/b.ts' },
        }),
      ],
      tools: {},
    });
    // A row is a control that repeats, so it is addressed by class and never by `id`.
    expect(html.match(/ctl-row-copy/g)?.length).toBe(2);
    expect(html).toContain('Copy the command');
    expect(html).toContain('Copy the path');
    expect(html).not.toContain('id="ctl-row-copy"');
  });

  it('offers no copy control for a call with nothing to copy', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: { status: 'running' },
      calls: [nested({ args: {} })],
      tools: {},
    });
    expect(html).not.toContain('ctl-row-copy');
  });

  it('states the live phase in the footer, in its own tone', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        phase: 'finalReport',
        title: 'Explore',
        turns: 4,
      },
      calls: [],
      tools: {},
    });
    expect(html).toContain('Writing the final report…');
    expect(html).toContain('sub-agent-state is-report');
    expect(html).toContain('Explore · 4 turns');
  });

  it('says how fast the child is writing', () => {
    // The counters of a real run against a local provider: 279 output tokens in 5.94 s of the model's own
    // time (`generated`), out of a 2.7 k token bill (`tokens`) that is mostly prompts re-sent every turn.
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        title: 'Review',
        turns: 7,
        elapsedMs: 32_000,
        generated: { outputTokens: 279, ms: 5_940 },
      },
      calls: [],
      tools: {},
    });
    // A card that has seen one payload shows the run so far; the newest-span window is what several
    // renders across a long run produce.
    expect(html).toContain('Review · 7 turns · 32s · 47 t/s');
  });

  it('shows no speed at all for a child it cannot yet time', () => {
    const payload = {
      toolCallId: 'P',
      status: 'running' as const,
      calls: [],
      tools: {},
    };
    // An older pi-subagent reports no counters…
    const none = body({
      ...payload,
      details: {
        status: 'running',
        title: 'Review',
        turns: 7,
        elapsedMs: 32_000,
      },
    });
    expect(none).toContain('Review · 7 turns · 32s');
    expect(none).not.toContain('t/s');
    // …and a child whose only response finished in 1.6 s is not a measurement either. The first number
    // from a live capture, and the footer waits rather than rounding a moment into a rate.
    const tooShort = body({
      ...payload,
      details: {
        status: 'running',
        title: 'Review',
        turns: 1,
        elapsedMs: 1_668,
        generated: { outputTokens: 71, ms: 1_654 },
      },
    });
    expect(tooShort).not.toContain('t/s');
  });

  it('shows a rate from the response that is still streaming', () => {
    // One response, still in flight, two seconds past its first token: the footer answers now
    // instead of waiting for finished responses — and the prefill is out of the denominator.
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        title: 'Explore',
        turns: 1,
        elapsedMs: 9_000,
        stream: {
          turn: 1,
          ms: 3_000,
          decodeMs: 2_000,
          chars: 240,
          outputTokens: 60,
          estimated: false,
        },
      },
      calls: [],
      tools: {},
    });
    expect(html).toContain('Explore · 1 turns · 9.0s · 30 t/s');
  });

  it('marks a live rate with a tilde when the count is the character estimate', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        title: 'Explore',
        stream: {
          turn: 1,
          ms: 3_000,
          decodeMs: 2_000,
          chars: 240,
          outputTokens: 60,
          estimated: true,
        },
      },
      calls: [],
      tools: {},
    });
    expect(html).toContain('~30 t/s');
  });

  it('prints the thinking tail as the live entry of the Thinking section', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        phase: 'thinking',
        reasoning: [{ turn: 1, text: 'First, look at the tree.' }],
        stream: {
          turn: 2,
          ms: 5_000,
          decodeMs: 3_000,
          chars: 300,
          outputTokens: 70,
          estimated: true,
          channel: 'thinking',
          tail: '…so the bug is in the reducer',
        },
      },
      calls: [],
      tools: {},
    });
    // The settled trail keeps its row, and the response in flight is the live one beside it —
    // never a row among the calls, which are anchored by ids a thought does not have.
    expect(html).toContain('Turn 1');
    expect(html).toContain('Turn 2');
    expect(html).toContain('so the bug is in the reducer');
    expect(html).toContain('is-live');
  });

  it('prints the call being typed as a live line, with the tool it names', () => {
    const withTool = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        phase: 'calling',
        stream: {
          turn: 4,
          ms: 6_000,
          decodeMs: 4_000,
          chars: 90,
          outputTokens: 20,
          estimated: true,
          channel: 'toolCall',
          tool: 'bash',
          tail: '{"command": "grep -rn',
        },
      },
      calls: [],
      tools: {},
    });
    expect(withTool).toContain('calling bash:');
    expect(withTool).toContain('grep -rn');
    expect(withTool).toContain('sub-call-live');
    // No name reported: the card says what it can and invents no tool.
    const noTool = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        stream: {
          turn: 4,
          ms: 6_000,
          decodeMs: 4_000,
          chars: 90,
          outputTokens: 20,
          estimated: true,
          channel: 'toolCall',
          tail: '{"pat',
        },
      },
      calls: [],
      tools: {},
    });
    expect(noTool).toContain('writing a call:');
    expect(noTool).not.toContain('calling undefined');
  });

  it('previews the running report from the text channel', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        phase: 'finalReport',
        stream: {
          turn: 9,
          ms: 8_000,
          decodeMs: 7_000,
          chars: 600,
          outputTokens: 150,
          estimated: false,
          channel: 'text',
          tail: 'The build is green; two files changed.',
        },
      },
      calls: [],
      tools: {},
    });
    expect(html).toContain('sub-report-preview');
    expect(html).toContain('The build is green; two files changed.');
  });

  it('keeps a settled card off the stream, even one that arrived stale', () => {
    const html = body({
      toolCallId: 'P',
      status: 'done',
      details: {
        status: 'completed',
        exit: 'done',
        stream: {
          turn: 2,
          ms: 5_000,
          decodeMs: 3_000,
          chars: 300,
          outputTokens: 70,
          estimated: false,
          channel: 'thinking',
          tail: 'still writing',
        },
      },
      calls: [],
      tools: {},
    });
    expect(html).not.toContain('is-live');
    expect(html).not.toContain('still writing');
  });

  it('shows a growing bill from details.usage while the child runs', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        title: 'Explore',
        turns: 2,
        elapsedMs: 30_000,
        usage: {
          input: 1_000,
          output: 200,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 1_200,
        },
      },
      calls: [],
      tools: {},
    });
    expect(html).toContain('1.2k token');
  });

  it('shows what the child thought, newest first on screen', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        phase: 'calling',
        activity: 'bash',
        reasoning: [
          { turn: 1, text: 'First, look at the tree.' },
          { turn: 2, text: 'Now read the manifest.' },
        ],
        reasoningTruncated: true,
      },
      calls: [],
      tools: {},
    });
    expect(html).toContain('sub-agent-thinking');
    expect(html).toContain('Turn 1');
    expect(html).toContain('Turn 2');
    // The newest thought is the one being watched, so it is the one left open under SSR defaults.
    expect(html).toContain('Now read the manifest.');
    expect(html).toContain('the transcript holds all of it');
  });

  it('omits the thinking section when the runtime reports none', () => {
    const html = body({
      toolCallId: 'P',
      status: 'done',
      details: { status: 'completed', exit: 'done', report: 'Two files.' },
      calls: [],
      report: 'Two files.',
      tools: {},
    });
    expect(html).not.toContain('sub-agent-thinking');
    expect(html).toContain('sub-agent-state is-done');
  });

  it('offers the transcript only when the runtime named one', () => {
    const withLog = body({
      toolCallId: 'P',
      status: 'done',
      details: {
        status: 'completed',
        exit: 'done',
        childSessionFile: '/home/u/.pi/…/subagent/a.jsonl',
      },
      calls: [],
      tools: {},
    });
    expect(withLog).toContain('ctl-subagent-log');
    expect(withLog).toContain('Open the subagent transcript');

    const withoutLog = body({
      toolCallId: 'P',
      status: 'done',
      details: { status: 'completed', exit: 'done' },
      calls: [],
      tools: {},
    });
    expect(withoutLog).not.toContain('ctl-subagent-log');
  });
});
