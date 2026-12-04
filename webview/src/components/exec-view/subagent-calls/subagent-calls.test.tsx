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
// A running row carries the Stop controls, which read the shared chat state — and this suite has no provider. The
// specifier has to be the one the card actually imports. The file used to mock `'../../contexts/chat-context'`, which
// from this folder is a path that does not exist: the mock never applied, and `useChatState` throws outside a provider
// (`chat-context.tsx:22`) — which is why no test here had ever rendered a *running* nested row.
//
// What this file cannot see: `renderToStaticMarkup` never runs a layout effect, so no test here observes
// `useStickToBottom` — which window is followed, and which is left at its head, is the business of
// `use-stick-to-bottom.test.ts` and of an F5 pass, not of these strings.
vi.mock('../../../contexts/chat-context', () => ({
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

  it('keeps the file name when the path does not fit', () => {
    // A nested row is one line wide, and a long absolute path is wider than the row. The directory is the half
    // that gives way (the same rule the card header uses), so the reader still sees WHICH file was opened — and
    // the line window travels with the name, because that is the half that survives.
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: { status: 'running' },
      tools: {},
      calls: [
        nested({
          toolName: 'read',
          args: {
            path: '/home/me/project/webview/src/components/store.ts',
            offset: 10,
            limit: 5,
          },
        }),
      ],
    });
    expect(html).toContain(
      'class="sub-call-dir">/home/me/project/webview/src/components<',
    );
    expect(html).toContain('class="sub-call-file">/store.ts:10-14<');
    // A command is not a path, so nothing is split in the middle of a shell line.
    const shell = body({
      toolCallId: 'P',
      status: 'running',
      details: { status: 'running' },
      tools: {},
      calls: [nested({ toolName: 'bash', args: { command: 'ls -a | head' } })],
    });
    expect(shell).not.toContain('sub-call-dir');
    expect(shell).toContain('class="sub-call-file">ls -a | head<');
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
          tail: '…so the bug is in the reducer,\nnot in the wire format.',
        },
      },
      calls: [],
      tools: {},
    });
    // The settled trail keeps its row, and the response in flight is the live one beside it —
    // never a row among the calls, which are anchored by ids a thought does not have.
    expect(html).toContain('Turn 1');
    expect(html).toContain('Turn 2');
    expect(html).toContain('is-live');
    // And the thought is a window of rows, not one clipped line: what the model wrote on two lines is on
    // two lines, which is the whole reason this section can be read while it is still arriving.
    expect(html).toContain('so the bug is in the reducer,');
    expect(html).toContain('not in the wire format.');
    expect(html.match(/class="sub-stream-line"/g)).toHaveLength(2);
    expect(html).toContain('exec-stream-caret');
  });

  it('folds the rows a box cannot hold and says how many', () => {
    const tail = Array.from(
      { length: 40 },
      (_, i) => `thought number ${i}`,
    ).join('\n');
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        stream: {
          turn: 3,
          ms: 5_000,
          chars: 900,
          outputTokens: 200,
          estimated: true,
          channel: 'thinking',
          tail,
        },
      },
      calls: [],
      tools: {},
    });
    // Bounded DOM per progress tick, whatever the length of the answer — and the window is the *box*, so what is
    // above it is counted by the fold note rather than hidden behind an inner scrollbar.
    expect(html.match(/class="sub-stream-line"/g)).toHaveLength(6);
    expect(html).toContain('34 earlier lines');
    expect(html).toContain('thought number 39');
    expect(html).not.toContain('>thought number 0<');
  });

  it('prints the call being typed as a live window, with the tool it names', () => {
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
          tail: '{"command": "grep -rn reducer webview/src',
        },
      },
      calls: [],
      tools: {},
    });
    expect(withTool).toContain('calling bash');
    expect(withTool).toContain('sub-stream-head');
    // The argument text a reader needs is the end of what has been typed, so it is a window, set in the
    // code face — the same choice the card makes for a shell command of its own.
    expect(withTool).toContain('sub-stream is-code');
    expect(withTool).toContain('grep -rn reducer webview/src');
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
    expect(noTool).toContain('writing a call');
    expect(noTool).not.toContain('calling undefined');
  });

  it('keeps the page a finished response ended on, without a cursor', () => {
    // A child's answer usually lands between two progress events, and the runtime keeps the prose it ended on for
    // exactly that gap. The card still shows it — but nothing more is coming, so a blinking caret would lie.
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        stream: {
          turn: 3,
          ms: 9_000,
          decodeMs: 7_000,
          chars: 900,
          outputTokens: 210,
          estimated: false,
          channel: 'text',
          tail: 'the tests pass,\nthe build is green',
          ended: true,
        },
      },
      calls: [],
      tools: {},
    });
    expect(html).toContain('the build is green');
    expect(html).toContain('sub-stream-line');
    expect(html).not.toContain('exec-stream-caret');
  });

  it('writes the running report into a window, not a preview line', () => {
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
          tail: 'The build is green; two files changed.\nThe meter now divides decode time.',
        },
      },
      calls: [],
      tools: {},
    });
    expect(html).toContain('sub-agent-report is-live');
    expect(html).toContain('sub-stream');
    // The report is prose, so it is set in the card's own face — and every line the runtime sent is a row.
    expect(html).toContain('sub-stream is-prose');
    expect(html).toContain('The meter now divides decode time.');
    expect(html).not.toContain('sub-report-preview');
    // The label belongs to what the run is doing, not to which channel last had characters: a sentence in the middle
    // of a run survives its response, and calling it the Report would promise the answer before there is one.
    expect(html).toContain('>Writing<');
    expect(html).not.toContain('>Report<');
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

  it('shows the output a running shell call is producing', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: { status: 'running', phase: 'calling', activity: 'bash' },
      calls: [
        nested({
          toolCallId: 'P/1',
          status: 'running',
          resultText:
            'gcc -c foo.c\ngcc -c bar.c\nld -o world foo.o bar.o\nmake: nothing to be done',
        }),
      ],
      tools: {},
    });
    // The reading fix: the command's own output is on the screen while the call runs, not one line of
    // command and a click. The row is a window over the arriving text, newest line last.
    expect(html).toContain('sub-stream');
    expect(html).toContain('ld -o world foo.o bar.o');
    expect(html).toContain('make: nothing to be done');
    expect(html.match(/class="sub-stream-line"/g)).toHaveLength(4);
  });

  it('shows the file a running write is putting on disk', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: { status: 'running', phase: 'calling', activity: 'write' },
      calls: [
        nested({
          toolCallId: 'P/1',
          toolName: 'write',
          status: 'running',
          args: {
            path: '/src/app.ts',
            content: 'export const a = 1;\nexport const b = 2;',
          },
        }),
      ],
      tools: {},
    });
    // A write's result is a receipt, so this is the only place the child's own words can be read.
    expect(html).toContain('export const a = 1;');
    expect(html).toContain('export const b = 2;');
  });

  it('shows no body for a running call the runtime reports nothing about', () => {
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: { status: 'running' },
      calls: [
        nested({ toolCallId: 'P/1', toolName: 'read', status: 'running' }),
      ],
      tools: {},
    });
    // pi streams a shell and nothing else; a `read` mid-flight has no text to window, and inventing a
    // placeholder line would claim a state the runtime never reported.
    expect(html).not.toContain('sub-stream');
  });

  it('hands a finished call output back to the disclosure', () => {
    const html = body({
      toolCallId: 'P',
      status: 'done',
      details: { status: 'completed', exit: 'done' },
      calls: [
        nested({
          toolCallId: 'P/1',
          status: 'done',
          resultText: 'make: nothing to be done',
        }),
      ],
      tools: {},
    });
    // The window is the arriving form of the text; a settled list reads from its head, and every row of a
    // twenty-call run holding its own open output is not a list a reader can scan.
    expect(html).not.toContain('sub-stream');
    expect(html).toContain('aria-expanded="false"');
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

  it('offers a link per artifact the runtime named', () => {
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
    expect(withLog).toContain('ctl-subagent-artifact');
    expect(withLog).toContain('Open the subagent transcript');
    expect(withLog).toContain('>transcript</button>');
    // The icon button this replaces is gone, and a file nobody named gets no link.
    expect(withLog).not.toContain('ctl-subagent-log');
    expect(withLog).not.toContain('Open the subagent run log');
    expect(withLog).not.toContain('Open the subagent report');

    const withRunLog = body({
      toolCallId: 'P',
      status: 'done',
      details: {
        status: 'completed',
        exit: 'done',
        turnLogFile: '/tmp/pi-subagent/a.jsonl',
      },
      calls: [],
      tools: {},
    });
    expect(withRunLog).toContain('Open the subagent run log');
    expect(withRunLog).toContain('>run log</button>');
    expect(withRunLog).not.toContain('Open the subagent transcript');

    const withoutLog = body({
      toolCallId: 'P',
      status: 'done',
      details: { status: 'completed', exit: 'done' },
      calls: [],
      tools: {},
    });
    expect(withoutLog).not.toContain('ctl-subagent-artifact');
    expect(withoutLog).not.toContain('sub-agent-artifacts');
  });

  it('links the spilled report only once the run has settled', () => {
    // `progressDetails` reports the transcript and the harness log but never the report: pi-subagent writes
    // that file in `composeResult`. So a live card must not offer a link to a file that cannot exist yet.
    const running = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        phase: 'finalReport',
        childSessionFile: '/home/u/.pi/…/subagent/a.jsonl',
        turnLogFile: '/tmp/pi-subagent/a.jsonl',
      },
      calls: [],
      tools: {},
    });
    expect(running).toContain('Open the subagent transcript');
    expect(running).toContain('Open the subagent run log');
    expect(running).not.toContain('Open the subagent report');
    expect(running).not.toContain('>report</button>');

    const settled = body({
      toolCallId: 'P',
      status: 'done',
      details: {
        status: 'completed',
        exit: 'done',
        childSessionFile: '/home/u/.pi/…/subagent/a.jsonl',
        turnLogFile: '/tmp/pi-subagent/a.jsonl',
        reportFile: '/home/u/.pi/…/subagent/a.report.md',
      },
      calls: [],
      tools: {},
    });
    expect(settled).toContain('Open the subagent report');
    expect(settled).toContain('>report</button>');
    // The rule the whole control exists to obey: the paths stay on the host side of the wire. If a future
    // title or tooltip spells one into the DOM, this card has become a way to name a file.
    expect(settled).not.toContain('a.report.md');
    expect(settled).not.toContain('subagent/a.jsonl');
    expect(settled).not.toContain('pi-subagent/');
  });

  it('right-aligns the links as one group, separated the way the footer separates everything else', () => {
    const html = body({
      toolCallId: 'P',
      status: 'done',
      details: {
        title: 'Explore',
        status: 'completed',
        exit: 'done',
        turns: 4,
        childSessionFile: '/home/u/.pi/…/subagent/a.jsonl',
        turnLogFile: '/tmp/pi-subagent/a.jsonl',
        reportFile: '/home/u/.pi/…/subagent/a.report.md',
      },
      calls: [],
      tools: {},
    });
    // One wrapper carries the alignment; the links themselves sit inside it, joined by the CSS `·`.
    const group = html.match(
      /<span class="sub-agent-artifacts">[\s\S]*?<\/span>\s*<\/div>/,
    )?.[0];
    expect(group).toBeDefined();
    expect(group).toContain('class="sub-agent-artifact"');
    expect(group?.match(/ctl-subagent-artifact/g)).toHaveLength(3);
    expect(group?.indexOf('sub-agent-artifacts')).toBeLessThan(
      group?.indexOf('ctl-subagent-artifact') ?? 0,
    );
  });
});
