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
vi.mock('../../../contexts/chat-context', () => ({
  useChatState: () => chat,
  useChatDispatch: () => () => {},
  useReady: () => true,
}));
const { SubagentCalls, NestedCallTip, ThoughtTip } =
  await import('./subagent-calls');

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

  it('keeps a streaming thought to its title line until it settles', () => {
    // The live row's text is the folded stream tail — one line by construction — so the preview already
    // carries it, and a body under it would repeat the same one-liner in a second box. The full text
    // belongs to the settled trail, which is the row that opens (the newest-first rule above).
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        phase: 'thinking',
        stream: {
          turn: 1,
          ms: 3_000,
          decodeMs: 2_000,
          chars: 240,
          outputTokens: 60,
          estimated: true,
          channel: 'thinking',
          tail: 'so the bug is in the reducer',
        },
      },
      calls: [],
      tools: {},
    });
    // The tail rides the title line, with the pulse and the live marker…
    expect(html).toContain('so the bug is in the reducer');
    expect(html).toContain('is-live');
    // …and nothing else: no body, no disclosure — the row is not a button while it streams.
    expect(html).not.toContain('sub-thought-body');
    expect(html).not.toContain('aria-expanded');
    expect(html).not.toContain('role="button"');
    expect(html).not.toContain('sub-call-row-openable');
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

  it('shows nothing inside a call that is still running', () => {
    // The row is one line and its body waits for the call to return: pi reports no output for a nested `write`,
    // and a shell's output behind a click is what this card has always done. A window of arriving text inside
    // every running row was tried and read as noise, so the row keeps its silence — and offers no disclosure.
    const write = body({
      toolCallId: 'P',
      status: 'running',
      details: { status: 'running' },
      tools: {},
      calls: [
        nested({
          toolCallId: 'P/1',
          toolName: 'write',
          status: 'running',
          args: { path: '/a/b.ts', content: 'export const a = 1;\n' },
          resultText: undefined,
        }),
      ],
    });
    // Not even a disclosure: there is nothing honest to open, so the row is not a button.
    expect(write).not.toContain('aria-expanded');
    expect(write).not.toContain('sub-call-patch');
    // A shell that has printed something can be opened, and its output is the settled one the runtime reported.
    const shell = body({
      toolCallId: 'P',
      status: 'running',
      details: { status: 'running' },
      tools: {},
      calls: [nested({ toolCallId: 'P/2', resultText: 'gcc -c foo.c' })],
    });
    expect(shell).toContain('aria-expanded="false"');
    expect(shell).not.toContain('sub-stream');
  });

  it('offers a disclosure for the change a finished file call made', () => {
    const html = body({
      toolCallId: 'P',
      status: 'done',
      details: { status: 'completed', exit: 'done' },
      calls: [
        nested({
          toolCallId: 'P/1',
          toolName: 'write',
          status: 'done',
          args: { path: '/a/b.ts', content: 'export const a = 1;\n' },
          // No output of its own: the row is openable because of the change it made, and nothing else.
          resultText: undefined,
        }),
      ],
      tools: {},
    });
    // Folded, like every row of a settled card — but *openable*, which it would not be: a `write`'s own result is a
    // receipt the runtime never sent here, so the change is the only reason this row has a body at all.
    expect(html).toContain('sub-call-row-openable');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('sub-call-patch');
  });

  it("holds the child's thoughts open when the preference holds the card open", () => {
    const props = {
      toolCallId: 'P',
      status: 'done' as const,
      details: {
        status: 'completed',
        exit: 'done',
        reasoning: [
          {
            turn: 1,
            text: 'Look at the tree.\nThe manifest is the second half.',
          },
          { turn: 2, text: 'Read the manifest.\nThen patch the reducer.' },
        ],
      },
      calls: [],
      tools: {},
    };
    // Folded, a thought is its first line only — which is exactly why the switch looked dead: the headline of
    // every row was already on screen, and the body behind the click was the part that never arrived.
    const folded = body({ ...props, expandSubagent: false });
    expect(folded).toContain('Look at the tree.');
    expect(folded).not.toContain('The manifest is the second half.');
    expect(folded).not.toContain('sub-thought-body');

    const open = body({ ...props, expandSubagent: true });
    expect(open).toContain('The manifest is the second half.');
    expect(open).toContain('Then patch the reducer.');
    expect(open.match(/sub-thought-body/g)).toHaveLength(2);
    expect(open.match(/aria-expanded="true"/g)).toHaveLength(2);
  });

  it('leaves the live thought rule alone when the preference is on', () => {
    // While the child runs, only the newest thought opens itself — every settled thought of a long run standing
    // open at once is the noise the preference exists to avoid, and the card body is open regardless.
    const html = body({
      toolCallId: 'P',
      status: 'running',
      expandSubagent: true,
      details: {
        status: 'running',
        reasoning: [
          {
            turn: 1,
            text: 'Look at the tree.\nThe older half must stay folded.',
          },
          {
            turn: 2,
            text: 'Read the manifest.\nThe newest half is the one being watched.',
          },
        ],
      },
      calls: [],
      tools: {},
    });
    expect(html).not.toContain('The older half must stay folded.');
    expect(html).toContain('The newest half is the one being watched.');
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

  it("shows how full the child's context window is", () => {
    // A child cannot compact, so this is the figure that says how much of the run is left — and the reason a
    // reader can still stop it while there is a report to get.
    const html = body({
      toolCallId: 'P',
      status: 'running',
      details: {
        status: 'running',
        title: 'Explore',
        turns: 4,
        contextUsage: { tokens: 172_000, contextWindow: 200_000, percent: 86 },
      },
      calls: [],
      tools: {},
    });
    expect(html).toContain('sub-agent-ctx is-near');
    expect(html).toContain('ctx 172.0k/200.0k (86%)');
    // The window figure is its own part, so the bill keeps its own words: two questions, two numbers.
    expect(html).toContain('sub-agent-stats');
  });

  it('states a nearly-full window as loudly as the composer meter states one', () => {
    const tone = (percent: number) =>
      body({
        toolCallId: 'P',
        status: 'running',
        details: {
          status: 'running',
          turns: 1,
          contextUsage: { tokens: 1_000, contextWindow: 1_000, percent },
        },
        calls: [],
        tools: {},
      });
    expect(tone(12)).toContain('class="sub-agent-ctx"');
    expect(tone(74)).toContain('sub-agent-ctx is-near');
    expect(tone(91)).toContain('sub-agent-ctx is-full');
  });

  it('prints no window figure for a runtime that reports none', () => {
    const html = body({
      toolCallId: 'P',
      status: 'done',
      details: {
        status: 'completed',
        exit: 'done',
        report: 'Two files.',
        turns: 2,
      },
      calls: [],
      report: 'Two files.',
      tools: {},
    });
    // An older pi-subagent costs the card a figure, never a zero — and no empty part with a separator on it.
    expect(html).not.toContain('sub-agent-ctx');
    expect(html).toContain('sub-agent-stats');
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

describe('the nested-row hover tip', () => {
  function tip(props: Parameters<typeof NestedCallTip>[0]): string {
    return renderToStaticMarkup(<NestedCallTip {...props} />);
  }

  it('labels the command and the output and divides them with a horizon', () => {
    // The complaint the sections exist for: command and output blended into one mono
    // wall, so the reader could not tell which half the machine had said.
    const html = tip({
      label: 'Bash',
      command: 'make world',
      output: 'built ok',
    });
    expect(html).toContain('>Command<');
    expect(html).toContain('>Output<');
    expect(html).toContain('class="sub-tip-horizon"');
    expect(html.indexOf('make world')).toBeLessThan(
      html.indexOf('sub-tip-horizon'),
    );
    expect(html.indexOf('sub-tip-horizon')).toBeLessThan(
      html.indexOf('built ok'),
    );
  });

  it('renders a forty-line command whole — the surface scrolls, nothing is clipped to a budget', () => {
    // `tipHead` would have ended this at line 14 with a “more chars” note; the tip now
    // carries the whole text and CSS does the clipping.
    const command = Array.from({ length: 40 }, (_, i) => `step ${i}`).join(
      '\n',
    );
    const html = tip({ label: 'Bash', command });
    expect(html).toContain('step 0');
    expect(html).toContain('step 39');
    expect(html).not.toContain('more chars');
  });

  it('paints an errored output in the error colour', () => {
    const html = tip({
      label: 'Bash',
      command: 'false',
      output: 'command not found',
      isError: true,
    });
    expect(html).toContain('sub-tip-output is-error');
  });

  it('shows no horizon for a call with no output — a reloaded row is the command alone', () => {
    const html = tip({ label: 'Bash', command: 'make world', isError: true });
    expect(html).toContain('>Command<');
    expect(html).not.toContain('sub-tip-horizon');
    expect(html).not.toContain('>Output<');
  });
});

describe('the thought hover', () => {
  it('labels the thought and shows its whole text', () => {
    // The settled thought row: one ellipsized line on the card, the whole text here.
    const html = renderToStaticMarkup(
      <ThoughtTip
        text={'Start with the tree.\nThe reducer is the second half.'}
      />,
    );
    expect(html).toContain('>Thought<');
    expect(html).toContain('Start with the tree.');
    expect(html).toContain('The reducer is the second half.');
  });
});
