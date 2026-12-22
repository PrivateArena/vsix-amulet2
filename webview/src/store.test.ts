import { describe, expect, it, vi } from 'vitest';
import type {
  AppMessage,
  Attachment,
  ContextEditView,
  HostMessage,
  RevertResult,
  SessionState,
} from '../../shared/protocol';
import { asToolCall, trimWirePayloads } from '../../shared/blocks';
import { parseStreamingToolArgs } from '../../shared/tool-args';
import {
  resolveSubagentCard,
  subagentContextText,
  subagentContextTone,
} from './components/exec-view/subagent-calls/subagent-details';
import { applyContextEdits, initialState, reducer } from './store';
import type { ChatState } from './store';

const host = (message: HostMessage) => ({ type: 'host' as const, message });

const att = (id: string): Attachment => ({
  id,
  name: `${id}.png`,
  mimeType: 'image/png',
  data: '',
  size: 10,
});

/** A minimal `get_state` answer; a test overrides the one field it is about. */
const SESSION_STATE: SessionState = {
  model: null,
  isStreaming: false,
  isCompacting: false,
  steeringMode: '',
  followUpMode: '',
  autoCompactionEnabled: false,
  messageCount: 0,
  pendingMessageCount: 0,
};

describe('reducer — host state messages', () => {
  it('leaves state untouched (same ref) for messages with no reducer case', () => {
    const next = reducer(
      initialState,
      host({ type: 'authStatus', status: { providers: [], path: '' } }),
    );
    expect(next).toBe(initialState);
  });

  it('applies runtimeStatus', () => {
    const next = reducer(
      initialState,
      host({ type: 'runtimeStatus', status: { phase: 'ready' } }),
    );
    expect(next.status.phase).toBe('ready');
  });

  it('applies models and config', () => {
    const models = [{ id: 'm', name: 'M', provider: 'p' }];
    expect(
      reducer(initialState, host({ type: 'models', models })).models,
    ).toEqual(models);
    expect(
      reducer(
        { ...initialState, expandThinking: true },
        host({
          type: 'config',
          config: {
            expandThinking: false,
            expandSubagent: false,
            preserveLineBreaks: true,
            reducedMotion: false,
            notifySticky: false,
            notifyClickToFocus: true,
            privacyMode: false,
            privacyRules: [],
            thinkingByModel: {},
          },
        }),
      ).expandThinking,
    ).toBe(false);
  });

  it('applies the thinking levels reported by the runtime', () => {
    const next = reducer(
      initialState,
      host({ type: 'thinkingLevels', levels: ['off', 'low', 'xhigh'] }),
    );
    expect(next.thinkingLevels).toEqual(['off', 'low', 'xhigh']);
  });

  it('derives streaming/compacting/thinkingLevel from session state', () => {
    const next = reducer(
      initialState,
      host({
        type: 'state',
        state: {
          model: null,
          thinkingLevel: 'low',
          isStreaming: true,
          isCompacting: false,
          steeringMode: '',
          followUpMode: '',
          autoCompactionEnabled: false,
          messageCount: 0,
          pendingMessageCount: 0,
        },
      }),
    );
    expect(next.streaming).toBe(true);
    expect(next.compaction).toBeNull();
    expect(next.thinkingLevel).toBe('low');
  });

  it('holds a compaction with no start event behind it, and drops it when state clears', () => {
    // `isCompacting` also covers a branch summary and carries no reason or start time, so a
    // surface that opens mid-compaction has nothing better than "unknown, started now".
    const running = reducer(
      initialState,
      host({ type: 'state', state: { ...SESSION_STATE, isCompacting: true } }),
    );
    expect(running.compaction).toMatchObject({ reason: null });
    expect(
      reducer(
        running,
        host({
          type: 'state',
          state: { ...SESSION_STATE, isCompacting: false },
        }),
      ).compaction,
    ).toBeNull();
    // A live run keeps its own start time rather than being re-stamped by a state push.
    const started = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: { type: 'compaction_start', reason: 'manual' },
      }),
    );
    expect(
      reducer(
        started,
        host({
          type: 'state',
          state: { ...SESSION_STATE, isCompacting: true },
        }),
      ).compaction,
    ).toBe(started.compaction);
  });

  it('keeps thinkingLevel null when the runtime has none applied', () => {
    const next = reducer(
      { ...initialState, thinkingLevel: 'medium' },
      host({
        type: 'state',
        state: {
          model: null,
          isStreaming: false,
          isCompacting: false,
          steeringMode: '',
          followUpMode: '',
          autoCompactionEnabled: false,
          messageCount: 0,
          pendingMessageCount: 0,
        },
      }),
    );
    expect(next.thinkingLevel).toBeNull();
  });

  it('tracks thinking_level_changed events (cycle command / extensions)', () => {
    const event = { type: 'thinking_level_changed', level: 'xhigh' };
    const state = {
      ...initialState,
      session: {
        model: null,
        thinkingLevel: 'low' as const,
        isStreaming: false,
        isCompacting: false,
        steeringMode: '',
        followUpMode: '',
        autoCompactionEnabled: false,
        messageCount: 0,
        pendingMessageCount: 0,
      },
    };
    const next = reducer(state, host({ type: 'rpcEvent', event }));
    expect(next.thinkingLevel).toBe('xhigh');
    // The cached session is kept in step, so nothing renders a stale level.
    expect(next.session?.thinkingLevel).toBe('xhigh');
    expect(
      reducer(
        state,
        host({ type: 'rpcEvent', event: { type: 'queue_update' } }),
      ),
    ).toBe(state);
  });

  it('marks history loaded on sessions', () => {
    const next = reducer(
      initialState,
      host({ type: 'sessions', sessions: [] }),
    );
    expect(next.hasLoadedHistory).toBe(true);
  });
});

describe('reducer — history', () => {
  it('keeps only displayable roles, seeds tools, and rebuilds attachments', () => {
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 't1',
            name: 'bash',
            arguments: { command: 'ls' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: 't1',
        toolName: 'bash',
        content: [{ type: 'text', text: 'out' }],
      },
      { role: 'tool', content: [] },
    ] as unknown as AppMessage[];

    const next = reducer(initialState, host({ type: 'history', messages }));

    // user + assistant kept; toolResult + tool filtered from the visible list
    expect(next.messages).toHaveLength(2);
    expect(next.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    // tool seeded from the toolCall then completed by the toolResult
    expect(next.tools['t1'].toolName).toBe('bash');
    expect(next.tools['t1'].status).toBe('done');
    expect(next.tools['t1'].resultText).toBe('out');
  });
  it('carries the runtime’s cost pair off a reloaded session', () => {
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'ok' }],
        usage: {
          input: 39,
          output: 58,
          cacheRead: 24_511,
          cacheWrite: 0,
          totalTokens: 24_608,
        },
        durationMs: 985,
      },
    ] as unknown as AppMessage[];
    const next = reducer(initialState, host({ type: 'history', messages }));
    // pi persists both halves beside the message, so a run’s speed outlives the process that measured it.
    expect(next.messages[1].generated).toEqual({ outputTokens: 58, ms: 985 });
  });

  it('keeps the error of a failed reply from a reloaded session', () => {
    // pi persists the failed reply like any other — `stopReason: 'error'` and the provider's
    // sentence beside an empty content array — so a reloaded session must keep saying it.
    const messages = [
      { role: 'user', content: [{ type: 'text', text: 'test' }] },
      {
        role: 'assistant',
        content: [],
        stopReason: 'error',
        errorMessage:
          '429: {"type":"FreeUsageLimitError","message":"Free usage limit reached."}',
      },
    ] as unknown as AppMessage[];
    const next = reducer(initialState, host({ type: 'history', messages }));
    expect(next.messages[1].error?.message).toContain('FreeUsageLimitError');
    // An aborted reply is the human's own action, not a failure the transcript owes them.
    const aborted = reducer(
      initialState,
      host({
        type: 'history',
        messages: [
          {
            role: 'assistant',
            content: [],
            stopReason: 'aborted',
            errorMessage: 'aborted',
          },
        ] as unknown as AppMessage[],
      }),
    );
    expect(aborted.messages[0].error).toBeUndefined();
  });
});

describe('reducer — streaming lifecycle (rpcEvent)', () => {
  it('toggles streaming and bumps seq on agent_start/agent_end', () => {
    let s = reducer(
      initialState,
      host({ type: 'rpcEvent', event: { type: 'agent_start' } }),
    );
    expect(s.streaming).toBe(true);
    s = reducer(s, host({ type: 'rpcEvent', event: { type: 'agent_end' } }));
    expect(s.streaming).toBe(false);
    expect(s.seq).toBe(1);
  });

  it('appends, updates, and finalizes an assistant message', () => {
    let s = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_start',
          message: { role: 'assistant', content: [] },
        },
      }),
    );
    expect(s.messages).toHaveLength(1);
    expect(s.currentUid).not.toBeNull();
    expect(s.messages[0].streaming).toBe(true);

    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_update',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'hello' }],
          },
        },
      }),
    );
    expect(s.messages[0].content).toEqual([{ type: 'text', text: 'hello' }]);

    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'hello' }],
          },
        },
      }),
    );
    expect(s.messages[0].streaming).toBe(false);
    expect(s.currentUid).toBeNull();
  });

  it('keeps a failed reply’s error instead of an empty bubble', () => {
    // Captured from a live child: a provider 429 answered before the first token, so the whole
    // reply is the failure — content stays empty, and the error must survive `message_end` or
    // the turn renders as nothing at all.
    let s = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_start',
          message: { role: 'assistant', content: [] },
        },
      }),
    );
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [],
            api: 'openai-completions',
            provider: 'opencode-free',
            model: 'deepseek-v4.1-flash-free',
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
            },
            stopReason: 'error',
            errorMessage:
              '429: {"type":"FreeUsageLimitError","message":"Free usage limit reached."}',
            durationMs: 438,
          },
        },
      }),
    );
    expect(s.messages[0].streaming).toBe(false);
    expect(s.messages[0].error).toEqual({
      message:
        '429: {"type":"FreeUsageLimitError","message":"Free usage limit reached."}',
    });

    // A clean reply carries no error — and neither does one the human stopped, which is their
    // own action rather than a failure the transcript owes them. (`message_start` first: the
    // previous `message_end` cleared `currentUid`, so a bare end event would be a no-op.)
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_start',
          message: { role: 'assistant', content: [] },
        },
      }),
    );
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'ok' }],
            stopReason: 'stop',
          },
        },
      }),
    );
    expect(s.messages[1].error).toBeUndefined();

    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_start',
          message: { role: 'assistant', content: [] },
        },
      }),
    );
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [],
            stopReason: 'aborted',
          },
        },
      }),
    );
    expect(s.messages[2].error).toBeUndefined();
  });

  it('stamps arrival times so the throughput readout can measure a rate', () => {
    const usage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
    };
    let s = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_start',
          message: { role: 'assistant', content: [] },
        },
      }),
    );
    const startedAt = s.messages[0].startedAt;
    expect(startedAt).toBeTypeOf('number');
    expect(s.messages[0].firstTokenAt).toBeUndefined();

    // A block boundary carries no output, so it must not count as the first token.
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_update',
          usage,
          assistantMessageEvent: { type: 'text_start', contentIndex: 0 },
        },
      }),
    );
    expect(s.messages[0].firstTokenAt).toBeUndefined();

    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_update',
          usage,
          assistantMessageEvent: {
            type: 'text_delta',
            contentIndex: 0,
            delta: 'hi',
          },
        },
      }),
    );
    const firstTokenAt = s.messages[0].firstTokenAt;
    expect(firstTokenAt).toBeTypeOf('number');

    // The stamp is set once: later deltas keep the original time-to-first-token.
    s = reducer(s, host({ type: 'rpcEvent', event: { type: 'agent_end' } }));
    expect(s.messages[0].firstTokenAt).toBe(firstTokenAt);
    expect(s.messages[0].startedAt).toBe(startedAt);
  });

  it('keeps the runtime’s own cost pair from message_end', () => {
    let s = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_start',
          message: { role: 'assistant', content: [] },
        },
      }),
    );
    // While the response is in flight the runtime has measured nothing yet — this is the pair the throughput
    // readout would rather have than a character estimate.
    expect(s.messages[0].generated).toBeUndefined();

    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_end',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'done' }],
            usage: {
              input: 9_020,
              output: 29,
              cacheRead: 24_607,
              cacheWrite: 0,
              totalTokens: 33_656,
            },
            durationMs: 6_598,
          },
        },
      }),
    );
    // Both halves, from the capture of a real response with a big fresh prompt in front of 29 output tokens.
    expect(s.messages[0].generated).toEqual({ outputTokens: 29, ms: 6_598 });
  });

  it('keeps no cost pair when the report is half', () => {
    const end = (message: Record<string, unknown>) =>
      reducer(
        reducer(
          initialState,
          host({
            type: 'rpcEvent',
            event: {
              type: 'message_start',
              message: { role: 'assistant', content: [] },
            },
          }),
        ),
        host({ type: 'rpcEvent', event: { type: 'message_end', message } }),
      ).messages[0].generated;

    // A duration without output tokens (or tokens without a duration — a deferred response fetched later) is
    // not a rate, and half a measurement on the state is how a readout ends up dividing by nothing.
    expect(
      end({ role: 'assistant', content: [], durationMs: 1_000 }),
    ).toBeUndefined();
    expect(
      end({
        role: 'assistant',
        content: [],
        usage: {
          input: 0,
          output: 12,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 12,
        },
      }),
    ).toBeUndefined();
    // Zero halves are the same case in different clothing.
    expect(
      end({
        role: 'assistant',
        content: [],
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
        },
        durationMs: 900,
      }),
    ).toBeUndefined();
  });

  it('survives message events that arrive without a payload', () => {
    // The runtime does emit these bare. Reading `.content` off the missing
    // message used to throw inside the reducer, which unmounted the whole view
    // and left the panel blank.
    let s = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_start',
          message: { role: 'assistant', content: [] },
        },
      }),
    );
    const uid = s.currentUid;

    expect(() => {
      s = reducer(
        s,
        host({ type: 'rpcEvent', event: { type: 'message_update' } }),
      );
    }).not.toThrow();
    // A payload-less update changes nothing and leaves the turn streaming.
    expect(s.currentUid).toBe(uid);
    expect(s.messages[0].streaming).toBe(true);

    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_update',
          message: {
            role: 'assistant',
            content: [{ type: 'text', text: 'hi' }],
          },
        },
      }),
    );
    expect(s.messages[0].content).toEqual([{ type: 'text', text: 'hi' }]);

    // A payload-less end still has to finalize, keeping the content it had.
    expect(() => {
      s = reducer(
        s,
        host({ type: 'rpcEvent', event: { type: 'message_end' } }),
      );
    }).not.toThrow();
    expect(s.messages[0].streaming).toBe(false);
    expect(s.messages[0].content).toEqual([{ type: 'text', text: 'hi' }]);
    expect(s.currentUid).toBeNull();
  });

  it('ignores a message_start with no payload', () => {
    const s = reducer(
      initialState,
      host({ type: 'rpcEvent', event: { type: 'message_start' } }),
    );
    expect(s.messages).toHaveLength(0);
    expect(s.currentUid).toBeNull();
  });

  it('links pending attachments to a new user message', () => {
    let s = reducer(initialState, {
      type: 'addPendingAttachments',
      attachments: [att('a1')],
    });
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'message_start',
          message: { role: 'user', content: [] },
        },
      }),
    );
    expect(s.pendingAttachments).toHaveLength(0);
    expect(s.userAttachments.get(s.currentUid!)).toEqual([att('a1')]);
  });

  it('tracks a tool execution from start to end', () => {
    let s = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: {
          type: 'tool_execution_start',
          toolCallId: 't1',
          toolName: 'bash',
          args: { command: 'ls' },
        },
      }),
    );
    expect(s.tools['t1'].status).toBe('running');
    // The live elapsed badge needs the start time, and has to survive the events
    // that rebuild the entry while the call runs.
    const startedAt = s.tools['t1'].startedAt!;
    expect(startedAt).toBeTypeOf('number');
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'tool_execution_update',
          toolCallId: 't1',
          toolName: 'bash',
          partialResult: { content: [{ type: 'text', text: 'a' }] },
        },
      }),
    );
    expect(s.tools['t1'].startedAt).toBe(startedAt);
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'tool_execution_end',
          toolCallId: 't1',
          toolName: 'bash',
          result: { content: [{ type: 'text', text: 'done' }] },
          isError: false,
        },
      }),
    );
    expect(s.tools['t1'].status).toBe('done');
    expect(s.tools['t1'].resultText).toBe('done');
    // pi omits `durationMs` for a call it did not run, so the measured span of the
    // live counter is the fallback — the badge must not vanish on completion.
    expect(s.tools['t1'].durationMs).toBeTypeOf('number');
  });

  it('keeps the duration pi reported', () => {
    let s = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: {
          type: 'tool_execution_start',
          toolCallId: 't2',
          toolName: 'bash',
          args: { command: 'pnpm run build' },
        },
      }),
    );
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'tool_execution_end',
          toolCallId: 't2',
          toolName: 'bash',
          result: { content: [{ type: 'text', text: 'built' }] },
          durationMs: 9400,
        },
      }),
    );
    expect(s.tools['t2'].durationMs).toBe(9400);
  });
});

describe('reducer — local UI actions', () => {
  it('adds then dismisses a pending extension-UI request', () => {
    const withUi = reducer(
      initialState,
      host({
        type: 'extensionUiRequest',
        request: { type: 'extension_ui_request', id: 'u1', method: 'confirm' },
      }),
    );
    expect(withUi.pendingUi).toHaveLength(1);
    const cleared = reducer(withUi, { type: 'dismissUi', id: 'u1' });
    expect(cleared.pendingUi).toHaveLength(0);
  });

  it('drops a dialog the host retracted because another surface answered it', () => {
    const withUi = reducer(
      initialState,
      host({
        type: 'extensionUiRequest',
        request: { type: 'extension_ui_request', id: 'h1', method: 'select' },
      }),
    );
    // The native fallback (or the other panel) answered — this copy must vanish without answering twice.
    const cleared = reducer(
      withUi,
      host({ type: 'extensionUiDismiss', id: 'h1' }),
    );
    expect(cleared.pendingUi).toEqual([]);
  });

  it('queues extension-UI requests in arrival order (pi-gate asks follow-ups per stage)', () => {
    let state = reducer(
      initialState,
      host({
        type: 'extensionUiRequest',
        request: { type: 'extension_ui_request', id: 'q1', method: 'select' },
      }),
    );
    state = reducer(
      state,
      host({
        type: 'extensionUiRequest',
        request: { type: 'extension_ui_request', id: 'q2', method: 'input' },
      }),
    );
    // The prompt renders pendingUi[0]; dismissing it must reveal the next question, not drop it.
    expect(state.pendingUi.map((u) => u.id)).toEqual(['q1', 'q2']);
    state = reducer(state, { type: 'dismissUi', id: 'q1' });
    expect(state.pendingUi.map((u) => u.id)).toEqual(['q2']);
  });

  it('drops pending extension-UI dialogs when the runtime goes away', () => {
    const withUi = reducer(
      initialState,
      host({
        type: 'runtimeStatus',
        status: { phase: 'ready' },
      }),
    );
    const open = reducer(
      withUi,
      host({
        type: 'extensionUiRequest',
        request: { type: 'extension_ui_request', id: 'd1', method: 'select' },
      }),
    );
    expect(open.pendingUi).toHaveLength(1);
    // A restart or crash kills the child that asked, so nobody can answer it any more.
    for (const phase of ['starting', 'stopped', 'error'] as const) {
      const next = reducer(
        open,
        host({ type: 'runtimeStatus', status: { phase } }),
      );
      expect(next.pendingUi).toEqual([]);
    }
    // `ready` keeps questions that are still live on the current child.
    const alive = reducer(
      open,
      host({ type: 'runtimeStatus', status: { phase: 'ready' } }),
    );
    expect(alive.pendingUi).toHaveLength(1);
  });

  it('sets, adds, and clears pending attachments', () => {
    const set = reducer(initialState, {
      type: 'setPendingAttachments',
      attachments: [att('a1')],
    });
    expect(set.pendingAttachments).toHaveLength(1);
    const added = reducer(set, {
      type: 'addPendingAttachments',
      attachments: [att('a2')],
    });
    expect(added.pendingAttachments).toHaveLength(2);
    const cleared = reducer(added, { type: 'clearPendingAttachments' });
    expect(cleared.pendingAttachments).toHaveLength(0);
  });
});

describe('reducer — host notice', () => {
  it('appends a settled, standalone system row carrying the text', () => {
    const next = reducer(
      initialState,
      host({ type: 'notice', text: '/system-prompt ran, but sent nothing.' }),
    );
    expect(next.messages).toHaveLength(1);
    const [row] = next.messages;
    expect(row.role).toBe('system');
    expect(row.streaming).toBe(false);
    // `standalone` is what keeps the row out of the turn above it in the transcript.
    expect(row.standalone).toBe(true);
    expect(row.content).toEqual([
      { type: 'text', text: '/system-prompt ran, but sent nothing.' },
    ]);
  });
});

describe('reducer — pi 1.4.0 wire shapes', () => {
  // Recorded from `pi --mode rpc` on a real run (tmp/rpc-probe.mjs). The shapes
  // that a block-array-only reducer used to reject: the system message carries a
  // string body, streaming arrives as deltas, and `message_update` has no
  // `message` snapshot at all.
  const event = (e: unknown) => host({ type: 'rpcEvent', event: e as never });

  it('ignores the leading system message and keeps its content out of the timeline', () => {
    // A string body used to land straight in UiMessage.content, and the timeline
    // then threw `content.forEach is not a function` and blanked the chat view.
    const s = reducer(
      initialState,
      event({
        type: 'message_start',
        message: {
          role: 'system',
          content: '',
          sections: { preamble: 'You are pi.' },
        },
      }),
    );
    expect(s.messages).toHaveLength(0);

    const afterEnd = reducer(s, event({ type: 'agent_start' }));
    expect(afterEnd.streaming).toBe(true);
  });

  it('normalizes a string-bodied user message through start and end', () => {
    let s = reducer(
      initialState,
      event({
        type: 'message_start',
        message: { role: 'user', content: 'hi' },
      }),
    );
    expect(s.messages[0].content).toEqual([{ type: 'text', text: 'hi' }]);

    s = reducer(
      s,
      event({ type: 'message_end', message: { role: 'user', content: 'hi' } }),
    );
    expect(s.messages[0].content).toEqual([{ type: 'text', text: 'hi' }]);
    expect(Array.isArray(s.messages[0].content)).toBe(true);
  });

  it('renders streamed text from assistantMessageEvent deltas', () => {
    let s = reducer(
      initialState,
      event({
        type: 'message_start',
        message: { role: 'assistant', content: [] },
      }),
    );
    s = reducer(
      s,
      event({
        type: 'message_update',
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: {},
        },
        assistantMessageEvent: { type: 'text_start', contentIndex: 0 },
      }),
    );
    s = reducer(
      s,
      event({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'text_delta',
          contentIndex: 0,
          delta: 'Hel',
        },
      }),
    );
    expect(s.messages[0].content).toEqual([{ type: 'text', text: 'Hel' }]);
    expect(s.messages[0].streaming).toBe(true);

    s = reducer(
      s,
      event({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'text_delta',
          contentIndex: 0,
          delta: 'lo',
        },
      }),
    );
    expect(s.messages[0].content).toEqual([{ type: 'text', text: 'Hello' }]);

    s = reducer(
      s,
      event({
        type: 'message_end',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hello' }],
          model: 'm',
        },
      }),
    );
    expect(s.messages[0].streaming).toBe(false);
    expect(s.messages[0].model).toBe('m');
  });

  it('drops system messages with no displayable content from history', () => {
    const s = reducer(
      initialState,
      host({
        type: 'history',
        messages: [
          { role: 'system', content: '' },
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: [{ type: 'text', text: 'yo' }] },
        ] as never,
      }),
    );
    expect(s.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(s.messages[0].content).toEqual([{ type: 'text', text: 'hi' }]);
  });

  it('normalizes a tool result whose content is a plain string', () => {
    let s = reducer(initialState, event({ type: 'agent_start' }));
    s = reducer(
      s,
      event({
        type: 'tool_execution_end',
        toolCallId: 't1',
        toolName: 'bash',
        result: { content: 'output text' },
        isError: false,
      }),
    );
    expect(s.tools.t1.resultBlocks).toEqual([
      { type: 'text', text: 'output text' },
    ]);
    expect(s.tools.t1.resultText).toBe('output text');
  });
});
describe('reducer — a streamed write call', () => {
  // `pi --mode rpc` finalizes a call's arguments at `toolcall_end` and never reports a
  // partial write, so the card's live preview depends entirely on the deltas the reducer
  // folds into the block. Recorded shape, one delta per streamed JSON fragment.
  const event = (e: unknown) => host({ type: 'rpcEvent', event: e as never });
  const fragments = [
    '{"path":"notes/a.md","content":"# Tit',
    'le\\n\\nbody',
    '"}',
  ];
  const finalCall = {
    type: 'toolCall',
    id: 'w1',
    name: 'write',
    arguments: { path: 'notes/a.md', content: '# Title\n\nbody' },
  };

  it('buffers the argument text, then hands the card to the runtime', () => {
    let s = reducer(
      initialState,
      event({
        type: 'message_start',
        message: { role: 'assistant', content: [] },
      }),
    );
    s = reducer(
      s,
      event({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_start',
          contentIndex: 0,
          id: 'w1',
          toolName: 'write',
        },
      }),
    );

    const streamed = s.messages[0].content.map(asToolCall)[0];
    expect(streamed).toMatchObject({ id: 'w1', name: 'write' });
    expect(s.tools).toEqual({});

    let buffer = '';
    for (const delta of fragments) {
      buffer += delta;
      s = reducer(
        s,
        event({
          type: 'message_update',
          assistantMessageEvent: {
            type: 'toolcall_delta',
            contentIndex: 0,
            delta,
          },
        }),
      );
      expect(asToolCall(s.messages[0].content[0])?.partialArgs).toBe(buffer);
    }

    // Mid-stream the call is displayable but not yet valid: the card reads the buffer.
    const partial = asToolCall(s.messages[0].content[0]);
    expect(partial?.arguments).toBeUndefined();
    expect(parseStreamingToolArgs(partial?.partialArgs)).toEqual({
      path: 'notes/a.md',
      content: '# Title\n\nbody',
    });

    s = reducer(
      s,
      event({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_end',
          contentIndex: 0,
          toolCall: finalCall,
        },
      }),
    );
    expect(asToolCall(s.messages[0].content[0])).toEqual(finalCall);

    s = reducer(
      s,
      event({
        type: 'message_end',
        message: { role: 'assistant', content: [finalCall] },
      }),
    );
    s = reducer(
      s,
      event({
        type: 'tool_execution_start',
        toolCallId: 'w1',
        toolName: 'write',
        args: finalCall.arguments,
      }),
    );
    expect(s.tools.w1).toMatchObject({ status: 'running', toolName: 'write' });

    s = reducer(
      s,
      event({
        type: 'tool_execution_end',
        toolCallId: 'w1',
        toolName: 'write',
        durationMs: 4,
        result: {
          content: [{ type: 'text', text: 'Successfully wrote to notes/a.md' }],
        },
      }),
    );
    expect(s.tools.w1).toMatchObject({
      status: 'done',
      resultText: 'Successfully wrote to notes/a.md',
    });
  });
});

describe('reducer — nested (subagent) tool calls', () => {
  // Recorded from `pi --mode rpc` with a real subagent run (scripts/rpc-probe.mjs).
  // A tool that calls `ctx.executeTool()` emits ordinary `tool_execution_*` events
  // for each nested call, tagged with `parentToolCallId` and an id of
  // `<parentToolCallId>/<n>`; the child produces no messages of its own.
  const event = (e: unknown) => host({ type: 'rpcEvent', event: e as never });

  const PARENT = 'call_sub';
  const start = {
    type: 'tool_execution_start',
    toolCallId: PARENT,
    toolName: 'subagent',
    args: {
      role: 'explore',
      task: 'Survey the directory and describe each file.',
    },
  };
  const nestedStart = (n: number, command: string) => ({
    type: 'tool_execution_start',
    toolCallId: `${PARENT}/${n}`,
    toolName: 'bash',
    args: { command },
    parentToolCallId: PARENT,
  });

  it('hangs nested calls off the calling tool, in arrival order', () => {
    let s = reducer(initialState, event(start));
    s = reducer(s, event(nestedStart(1, 'ls -la /tmp/probe-ws')));
    s = reducer(s, event(nestedStart(2, 'find /tmp/probe-ws -maxdepth 3')));

    expect(s.tools[PARENT].childIds).toEqual([`${PARENT}/1`, `${PARENT}/2`]);
    expect(s.tools[`${PARENT}/1`]).toMatchObject({
      toolName: 'bash',
      parentToolCallId: PARENT,
      status: 'running',
      args: { command: 'ls -la /tmp/probe-ws' },
    });
    // A nested event must not disturb the parent's own entry.
    expect(s.tools[PARENT]).toMatchObject({
      toolName: 'subagent',
      status: 'running',
      args: start.args,
    });
  });

  it('settles a nested call with its result and duration, then the parent with its report', () => {
    let s = reducer(initialState, event(start));
    s = reducer(s, event(nestedStart(1, 'ls -la /tmp/probe-ws')));
    s = reducer(
      s,
      event({
        type: 'tool_execution_update',
        toolCallId: `${PARENT}/1`,
        toolName: 'bash',
        parentToolCallId: PARENT,
        partialResult: {
          content: [{ type: 'text', text: 'total 12\nprobe.log' }],
        },
      }),
    );
    s = reducer(
      s,
      event({
        type: 'tool_execution_end',
        toolCallId: `${PARENT}/1`,
        toolName: 'bash',
        parentToolCallId: PARENT,
        result: { content: [{ type: 'text', text: 'total 12\nprobe.log' }] },
        isError: false,
        durationMs: 6,
      }),
    );
    expect(s.tools[`${PARENT}/1`]).toMatchObject({
      status: 'done',
      durationMs: 6,
      resultText: 'total 12\nprobe.log',
    });
    // The parent's live progress heartbeat carries the card metadata.
    s = reducer(
      s,
      event({
        type: 'tool_execution_update',
        toolCallId: PARENT,
        toolName: 'subagent',
        partialResult: {
          content: [{ type: 'text', text: 'subagent running · turn 2' }],
          details: {
            status: 'running',
            role: 'explore',
            displayName: 'Explore',
            turns: 2,
            toolCalls: 3,
            activity: 'bash',
            elapsedMs: 14863,
            pendant: { title: 'Explore', subtitle: 'Survey the directory.' },
          },
        },
      }),
    );
    expect((s.tools[PARENT].details as { elapsedMs?: number })?.elapsedMs).toBe(
      14863,
    );

    s = reducer(
      s,
      event({
        type: 'tool_execution_end',
        toolCallId: PARENT,
        toolName: 'subagent',
        result: {
          content: [
            { type: 'text', text: '[subagent explore · DONE]\n\nTwo files.' },
          ],
          details: { status: 'completed', exit: 'done', report: 'Two files.' },
        },
        isError: false,
        durationMs: 13000,
      }),
    );
    expect(s.tools[PARENT]).toMatchObject({
      status: 'done',
      durationMs: 13000,
      // the list built while it ran survives the end event
      childIds: [`${PARENT}/1`],
    });
    expect((s.tools[PARENT].details as { report?: string })?.report).toBe(
      'Two files.',
    );
  });

  it('carries the live phase, the reasoning trail and the transcript path to the card', () => {
    let s = reducer(initialState, event(start));
    s = reducer(
      s,
      event({
        type: 'tool_execution_update',
        toolCallId: PARENT,
        toolName: 'subagent',
        partialResult: {
          content: [{ type: 'text', text: 'subagent running · turn 2' }],
          details: {
            status: 'running',
            role: 'explore',
            displayName: 'Explore',
            phase: 'thinking',
            childSessionFile: '/home/u/.pi/sessions/--p--/subagent/a.jsonl',
            turnLogFile: '/tmp/pi-subagent/a.jsonl',
            reasoning: { turns: [{ turn: 1, text: 'Start with the tree.' }] },
          },
        },
      }),
    );
    // The card reads all four off one payload: the phase drives the footer state, the trail is the
    // thinking section, and a reported path is the only thing that makes "open the transcript" appear.
    expect(s.tools[PARENT].details).toMatchObject({
      phase: 'thinking',
      childSessionFile: '/home/u/.pi/sessions/--p--/subagent/a.jsonl',
      turnLogFile: '/tmp/pi-subagent/a.jsonl',
      reasoning: { turns: [{ turn: 1, text: 'Start with the tree.' }] },
    });

    // The settled payload is a complete replacement, and the trail it reports is the whole run's.
    s = reducer(
      s,
      event({
        type: 'tool_execution_end',
        toolCallId: PARENT,
        toolName: 'subagent',
        result: {
          content: [
            { type: 'text', text: '[subagent explore · DONE]\n\nTwo files.' },
          ],
          details: {
            status: 'completed',
            exit: 'done',
            report: 'Two files.',
            childSessionFile: '/home/u/.pi/sessions/--p--/subagent/a.jsonl',
            // The spilled report is the settled payload's own field: the store must keep it or the footer
            // link cannot appear on a card that settled before the window opened.
            reportFile: '/home/u/.pi/sessions/--p--/subagent/a.report.md',
            reasoning: {
              turns: [
                { turn: 1, text: 'Start with the tree.' },
                { turn: 2, text: 'Now the manifest.' },
              ],
              truncated: true,
            },
          },
        },
        isError: false,
      }),
    );
    expect(s.tools[PARENT].details).toMatchObject({
      reportFile: '/home/u/.pi/sessions/--p--/subagent/a.report.md',
      reasoning: {
        turns: [
          { turn: 1, text: 'Start with the tree.' },
          { turn: 2, text: 'Now the manifest.' },
        ],
        truncated: true,
      },
    });
  });

  it("carries the child's context window figure to the card, live and settled", () => {
    // `details.contextUsage` is the room a child has left: a child is started with compaction off, so the figure
    // only grows, and a reader who sees it near the end can stop the run while there is still a report to get.
    // Nothing else on this wire says it — the child's token deltas never reach the pipe, and `details.usage` is
    // the bill of a run that re-sends its prompt every turn, which can pass the window many times over.
    let s = reducer(initialState, event(start));
    s = reducer(
      s,
      event({
        type: 'tool_execution_update',
        toolCallId: PARENT,
        toolName: 'subagent',
        partialResult: {
          content: [{ type: 'text', text: 'subagent running · turn 6' }],
          details: {
            status: 'running',
            role: 'explore',
            usage: {
              input: 140_000,
              output: 2_000,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 142_000,
            },
            contextUsage: {
              tokens: 150_000,
              contextWindow: 200_000,
              percent: 75,
            },
          },
        },
      }),
    );
    expect(s.tools[PARENT].details).toMatchObject({
      contextUsage: { tokens: 150_000, contextWindow: 200_000, percent: 75 },
    });

    // The settled payload replaces the live one, so the figure has to be re-reported for the card that stays on
    // screen: how close a run came is what tells a thin report from a cut-off one.
    s = reducer(
      s,
      event({
        type: 'tool_execution_end',
        toolCallId: PARENT,
        toolName: 'subagent',
        result: {
          content: [
            { type: 'text', text: '[subagent explore · DONE]\n\nTwo files.' },
          ],
          details: {
            status: 'completed',
            exit: 'done',
            report: 'Two files.',
            contextUsage: {
              tokens: 184_000,
              contextWindow: 200_000,
              percent: 92,
            },
          },
        },
        isError: false,
      }),
    );
    expect(s.tools[PARENT].details).toMatchObject({
      contextUsage: { tokens: 184_000, contextWindow: 200_000, percent: 92 },
    });
    // What the card makes of it: tokens used, tokens available, and the tier the footer prints it in.
    const card = resolveSubagentCard('subagent', s.tools[PARENT].details, {});
    expect(card && subagentContextText(card)).toBe('ctx 184.0k/200.0k (92%)');
    expect(card && subagentContextTone(card)).toBe('full');
  });

  it('carries the generation counters to the card, live and settled', () => {
    // Both payloads are the real thing, captured from `pi --mode rpc` with the local pi-subagent loaded
    // (tmp/subagent-rate-events.jsonl): the counters are the only speed a child can be measured by, since its
    // token stream never reaches this wire.
    let s = reducer(initialState, event(start));
    s = reducer(
      s,
      event({
        type: 'tool_execution_update',
        toolCallId: PARENT,
        toolName: 'subagent',
        partialResult: {
          content: [
            { type: 'text', text: 'subagent running · turn 1 · 1 calls' },
          ],
          details: {
            status: 'running',
            role: 'explore',
            displayName: 'Explore',
            turns: 1,
            toolCalls: 0,
            elapsedMs: 1668,
            phase: 'thinking',
            generated: { outputTokens: 71, ms: 1654 },
          },
        },
      }),
    );
    expect(s.tools[PARENT].details).toMatchObject({
      generated: { outputTokens: 71, ms: 1654 },
    });
    // A heartbeat that reports nothing new keeps the counters: `details` is replaced only by a payload.
    s = reducer(
      s,
      event({
        type: 'tool_execution_update',
        toolCallId: PARENT,
        toolName: 'subagent',
        partialResult: {
          content: [{ type: 'text', text: 'subagent running · turn 1' }],
        },
      }),
    );
    expect(s.tools[PARENT].details).toMatchObject({
      generated: { outputTokens: 71, ms: 1654 },
    });
    // The settled payload carries the run's totals, which is what a card opened after the run divides.
    s = reducer(
      s,
      event({
        type: 'tool_execution_end',
        toolCallId: PARENT,
        toolName: 'subagent',
        result: {
          content: [
            {
              type: 'text',
              text: '[subagent explore · DONE]\n\nIt reads JSONL.',
            },
          ],
          details: {
            status: 'completed',
            exit: 'done',
            turns: 1,
            tokens: '2.7k token',
            generated: { outputTokens: 279, ms: 5940 },
          },
        },
        isError: false,
        durationMs: 5961,
      }),
    );
    expect(s.tools[PARENT].details).toMatchObject({
      generated: { outputTokens: 279, ms: 5940 },
    });
  });

  it('records a truncated nested-call list from the settled tool result', () => {
    let s = reducer(initialState, event(start));
    s = reducer(s, event(nestedStart(1, 'ls')));
    s = reducer(
      s,
      event({
        type: 'message_start',
        message: {
          role: 'toolResult',
          toolCallId: PARENT,
          toolName: 'subagent',
          content: [{ type: 'text', text: 'Two files.' }],
          nestedCalls: {
            calls: [{ id: `${PARENT}/1`, name: 'bash', status: 'ok' }],
            complete: false,
          },
        },
      }),
    );
    expect(s.tools[PARENT].nestedComplete).toBe(false);
    // A tool result with no nested record leaves the map alone.
    const untouched = reducer(
      s,
      event({
        type: 'message_start',
        message: { role: 'toolResult', toolCallId: 'other', content: 'x' },
      }),
    );
    expect(untouched.tools).toBe(s.tools);
  });

  it('records the same flag from the trimmed settled pair the host forwards', () => {
    // The host strips the settled tool-result pair to what this reducer reads
    // (`trimWirePayloads` in `shared/blocks.ts`); the harvest must not notice.
    let s = reducer(initialState, event(start));
    s = reducer(s, event(nestedStart(1, 'ls')));
    const settled = {
      type: 'message_start',
      message: {
        role: 'toolResult',
        toolCallId: PARENT,
        toolName: 'subagent',
        content: [{ type: 'text', text: 'Two files.' }],
        details: { report: 'Two files.' },
        nestedCalls: {
          calls: [{ id: `${PARENT}/1`, name: 'bash', status: 'ok' }],
          complete: false,
        },
      },
    };
    s = reducer(s, event(trimWirePayloads(settled as never)));
    expect(s.tools[PARENT].nestedComplete).toBe(false);
  });

  it('rebuilds the nested list, details and omitted arguments from history', () => {
    const messages = [
      {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: PARENT,
            name: 'subagent',
            arguments: { task: 'Survey' },
          },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: PARENT,
        toolName: 'subagent',
        content: [{ type: 'text', text: 'Two files.' }],
        durationMs: 13000,
        details: { status: 'completed', report: 'Two files.' },
        nestedCalls: {
          calls: [
            {
              id: `${PARENT}/1`,
              name: 'bash',
              status: 'ok',
              arguments: { command: 'ls -la' },
              durationMs: 6,
            },
            {
              id: `${PARENT}/2`,
              name: 'read',
              status: 'error',
              argumentsBytes: 40000,
              error: 'EISDIR',
            },
            { id: `${PARENT}/3`, name: 'bash', status: 'unfinished' },
          ],
          complete: false,
        },
      },
    ] as unknown as AppMessage[];

    const s = reducer(initialState, host({ type: 'history', messages }));

    expect(s.tools[PARENT]).toMatchObject({
      status: 'done',
      durationMs: 13000,
      childIds: [`${PARENT}/1`, `${PARENT}/2`, `${PARENT}/3`],
      nestedComplete: false,
    });
    expect(s.tools[`${PARENT}/1`]).toMatchObject({
      status: 'done',
      durationMs: 6,
      args: { command: 'ls -la' },
    });
    expect(s.tools[`${PARENT}/2`]).toMatchObject({
      status: 'error',
      argsOmittedBytes: 40000,
      // pi's record keeps the error text of a failed nested call, and that is the one
      // output a reloaded row can expand to.
      resultText: 'EISDIR',
    });
    expect(s.tools[`${PARENT}/1`].resultText).toBeUndefined();
    // Marks the list as record-built, which is what tells the card its rows have no
    // outputs to show.
    expect(s.tools[PARENT].nestedFromRecord).toBe(true);
    expect(s.tools[`${PARENT}/3`]?.status).toBe('running');
    // The report comes off the persisted `details`, so it survives a reload.
    expect((s.tools[PARENT].details as { report?: string })?.report).toBe(
      'Two files.',
    );
  });
});

/** The result pi sends back for `read` of an image, already payload-stripped by the host. */
const imageResult = () => ({
  type: 'tool_execution_end',
  toolCallId: 'r1',
  toolName: 'read',
  durationMs: 12,
  result: {
    content: [
      { type: 'text', text: 'Read image file [image/png]' },
      { type: 'image', mimeType: 'image/png', bytes: 4096 },
    ],
  },
});

describe('reducer — tool images', () => {
  const withImage = () => {
    const s = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: {
          type: 'tool_execution_start',
          toolCallId: 'r1',
          toolName: 'read',
          args: { path: 'tmp/shot.png' },
        } as never,
      }),
    );
    return reducer(
      s,
      host({ type: 'rpcEvent', event: imageResult() as never }),
    );
  };

  /** A settled `read` of one image, the reference only — the shape every retention test starts from. */
  const openImageCard = (s: ChatState, id: string): ChatState => {
    const path = `tmp/${id}.png`;
    s = reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: 'read',
          args: { path },
        } as never,
      }),
    );
    return reducer(
      s,
      host({
        type: 'rpcEvent',
        event: {
          type: 'tool_execution_end',
          toolCallId: id,
          toolName: 'read',
          result: {
            content: [{ type: 'image', mimeType: 'image/png', bytes: 10 }],
          },
        } as never,
      }),
    );
  };

  /** The host's answer to a card's request — the pixels that make it a held image. */
  const deliver = (s: ChatState, id: string, dataUrl: string): ChatState =>
    reducer(
      s,
      host({
        type: 'toolImage',
        toolCallId: id,
        index: 0,
        path: `tmp/${id}.png`,
        dataUrl,
        size: 3,
      }),
    );

  /** What the tile of an open card states: these bytes are on the screen. */
  const show = (s: ChatState, id: string): ChatState =>
    reducer(s, { type: 'showImage', toolCallId: id, index: 0 });

  const hide = (s: ChatState, id: string): ChatState =>
    reducer(s, { type: 'hideImage', toolCallId: id, index: 0 });

  /** A settled read, its card open, and its pixels delivered: one image on screen. */
  const loadOpenImageCard = (
    s: ChatState,
    id: string,
    dataUrl: string,
  ): ChatState => deliver(show(openImageCard(s, id), id), id, dataUrl);

  const heldImages = (s: ChatState) =>
    Object.values(s.tools).flatMap((tool) =>
      (tool.images ?? []).filter((image) => image.dataUrl),
    );

  it('keeps an image result as a reference, with the call path attached', () => {
    const s = withImage();
    expect(s.tools.r1).toMatchObject({
      status: 'done',
      resultText: 'Read image file [image/png]',
    });
    // No bytes in state: the card has to ask for them, and only when it is open.
    expect(s.tools.r1.images).toEqual([
      { path: 'tmp/shot.png', mimeType: 'image/png', bytes: 4096 },
    ]);
  });

  it('attaches delivered pixels to the reference that asked for them', () => {
    let s = withImage();
    s = reducer(
      s,
      host({
        type: 'toolImage',
        toolCallId: 'r1',
        index: 0,
        path: 'tmp/shot.png',
        mimeType: 'image/webp',
        dataUrl: 'data:image/png;base64,QUJD',
        size: 3,
      }),
    );
    expect(s.tools.r1.images?.[0]).toMatchObject({
      path: 'tmp/shot.png',
      // What the host read wins over what the runtime claimed for a payload it dropped.
      mimeType: 'image/webp',
      bytes: 4096,
      dataUrl: 'data:image/png;base64,QUJD',
      size: 3,
    });
    // Stamped for the retention budget, which retires the oldest pixels first.
    expect(typeof s.tools.r1.images?.[0].loadedAt).toBe('number');
  });

  it('records why an image could not be read', () => {
    let s = withImage();
    s = reducer(
      s,
      host({
        type: 'toolImage',
        toolCallId: 'r1',
        index: 0,
        path: 'tmp/shot.png',
        error: 'no file at tmp/shot.png',
      }),
    );
    expect(s.tools.r1.images?.[0].error).toBe('no file at tmp/shot.png');
    expect(s.tools.r1.images?.[0].dataUrl).toBeUndefined();
  });

  it('ignores an answer for a call or a path that never asked', () => {
    const s = withImage();
    const stray = reducer(
      s,
      host({
        type: 'toolImage',
        toolCallId: 'gone',
        index: 0,
        path: 'tmp/shot.png',
        dataUrl: 'data:image/png;base64,QUJD',
      }),
    );
    expect(stray).toBe(s);
    const wrongPath = reducer(
      s,
      host({
        type: 'toolImage',
        toolCallId: 'r1',
        index: 0,
        path: 'tmp/other.png',
        dataUrl: 'data:image/png;base64,QUJD',
      }),
    );
    expect(wrongPath).toBe(s);
  });

  it('rebuilds the reference from a reloaded history', () => {
    const s = reducer(
      initialState,
      host({
        type: 'history',
        messages: [
          {
            role: 'assistant',
            content: [
              {
                type: 'toolCall',
                id: 'r1',
                name: 'read',
                arguments: { path: 'tmp/shot.png' },
              },
            ],
          },
          {
            role: 'toolResult',
            toolCallId: 'r1',
            toolName: 'read',
            content: [{ type: 'image', mimeType: 'image/png', bytes: 4096 }],
          },
        ] as never,
      }),
    );
    expect(s.tools.r1.images).toEqual([
      { path: 'tmp/shot.png', mimeType: 'image/png', bytes: 4096 },
    ]);
  });

  it('keeps delivered pixels through the event that repeats the result', () => {
    let s = withImage();
    s = reducer(
      s,
      host({
        type: 'toolImage',
        toolCallId: 'r1',
        index: 0,
        path: 'tmp/shot.png',
        dataUrl: 'data:image/png;base64,QUJD',
        size: 3,
      }),
    );
    // pi reports the same result again (a heartbeat, or the end event after the pixels
    // landed early): rebuilding the refs from scratch would blank a loaded tile.
    s = reducer(s, host({ type: 'rpcEvent', event: imageResult() as never }));
    expect(s.tools.r1.images?.[0].dataUrl).toBe('data:image/png;base64,QUJD');
  });

  it('answers the position that asked, not the first reference with the same path', () => {
    const twoImages = {
      type: 'tool_execution_end',
      toolCallId: 'r2',
      toolName: 'read',
      result: {
        content: [
          { type: 'image', mimeType: 'image/png', bytes: 10 },
          { type: 'image', mimeType: 'image/png', bytes: 10 },
        ],
      },
    };
    let s = reducer(
      initialState,
      host({
        type: 'rpcEvent',
        event: {
          type: 'tool_execution_start',
          toolCallId: 'r2',
          toolName: 'read',
          args: { path: 'tmp/both.png' },
        } as never,
      }),
    );
    s = reducer(s, host({ type: 'rpcEvent', event: twoImages as never }));
    expect(s.tools.r2.images).toHaveLength(2);
    s = reducer(
      s,
      host({
        type: 'toolImage',
        toolCallId: 'r2',
        index: 1,
        path: 'tmp/both.png',
        dataUrl: 'data:image/png;base64,QUJD',
        size: 3,
      }),
    );
    expect(s.tools.r2.images?.[0].dataUrl).toBeUndefined();
    expect(s.tools.r2.images?.[1].dataUrl).toBe('data:image/png;base64,QUJD');

    // Both tiles of one result are readable, and one retirement counts as two images.
    s = reducer(
      s,
      host({
        type: 'toolImage',
        toolCallId: 'r2',
        index: 0,
        path: 'tmp/both.png',
        dataUrl: 'data:image/png;base64,AAEC',
        size: 3,
      }),
    );
    expect(s.tools.r2.images?.map((image) => image.dataUrl)).toEqual([
      'data:image/png;base64,AAEC',
      'data:image/png;base64,QUJD',
    ]);
  });

  it('retires the oldest delivered pixels once too many are held', () => {
    const pixels = 'data:image/png;base64,' + 'A'.repeat(2048);
    let s = initialState;
    for (let i = 0; i < 10; i++) {
      const id = `r${i}`;
      // Nothing is registered as shown here: a reader who has moved on is what the budget
      // is allowed to forget.
      s = deliver(openImageCard(s, id), id, pixels);
    }
    // Eight retained images, the newest eight: a session opened card by card keeps its
    // memory flat instead of accumulating every screenshot the reader ever clicked.
    expect(heldImages(s)).toHaveLength(8);
    expect(s.tools.r0.images?.[0].dataUrl).toBeUndefined();
    expect(s.tools.r9.images?.[0].dataUrl).toBe(pixels);
    // A retired reference stays readable — the card re-reads it when it is opened again.
    expect(s.tools.r0.images?.[0].path).toBe('tmp/r0.png');
  });

  it('counts the bytes it holds, not only the images', () => {
    // Two oversized screenshots are already past the budget, whatever their count.
    const huge = 'data:image/png;base64,' + 'A'.repeat(13 * 1024 * 1024);
    let s = initialState;
    for (const id of ['big1', 'big2']) {
      s = reducer(
        s,
        host({
          type: 'rpcEvent',
          event: {
            type: 'tool_execution_start',
            toolCallId: id,
            toolName: 'read',
            args: { path: `${id}.png` },
          } as never,
        }),
      );
      s = reducer(
        s,
        host({
          type: 'rpcEvent',
          event: {
            type: 'tool_execution_end',
            toolCallId: id,
            toolName: 'read',
            result: {
              content: [{ type: 'image', mimeType: 'image/png', bytes: 10 }],
            },
          } as never,
        }),
      );
      s = reducer(
        s,
        host({
          type: 'toolImage',
          toolCallId: id,
          index: 0,
          path: `${id}.png`,
          dataUrl: huge,
          size: 3,
        }),
      );
    }
    expect(s.tools.big1.images?.[0].dataUrl).toBeUndefined();
    expect(s.tools.big2.images?.[0].dataUrl).toBe(huge);
  });

  it('never retires the pixels of a card the reader has open', () => {
    // The budget exists to stop a session accumulating every screenshot ever clicked. It must
    // not do that by taking the picture back out of the card that is showing it: the tile
    // asks whenever it is open and has no bytes, so the answer would re-arm the request, the
    // request would re-fill the budget, and the walk around the open cards never ends.
    const pixels = 'data:image/png;base64,' + 'A'.repeat(2048);
    let s = initialState;
    for (let i = 0; i < 10; i++) {
      s = loadOpenImageCard(s, `r${i}`, pixels);
    }
    // Ten open cards, ten pictures on screen: over the budget, and staying that way. The
    // reader closes a card to hand the memory back — see the next test.
    expect(heldImages(s)).toHaveLength(10);
    // …and nothing left to ask for: the loop the old retirement started cannot be armed.
    for (let i = 0; i < 10; i++) {
      expect(s.tools[`r${i}`].images?.[0].dataUrl).toBe(pixels);
    }
    // The resting state is a fixed point: re-delivering what a tile already has answers with
    // the same state object, so no render, no retirement, no new request.
    expect(deliver(s, 'r0', pixels)).toBe(s);
  });

  it('hands an image back to the budget when its card closes', () => {
    const pixels = 'data:image/png;base64,' + 'A'.repeat(2048);
    let s = initialState;
    for (let i = 0; i < 10; i++) {
      s = loadOpenImageCard(s, `r${i}`, pixels);
    }
    // A key nobody registered is not a state change…
    expect(hide(s, 'nope')).toBe(s);
    // …and closing one card is the moment its bytes stop being worth their space, so the
    // budget is balanced then rather than at the next delivery: oldest first, unwatched only.
    s = hide(s, 'r0');
    expect(heldImages(s)).toHaveLength(9);
    expect(s.tools.r0.images?.[0].dataUrl).toBeUndefined();
    expect(s.tools.r0.images?.[0].path).toBe('tmp/r0.png');
    expect(s.tools.r1.images?.[0].dataUrl).toBe(pixels);
  });

  it('retires the oldest unwatched tile, never the open one', () => {
    // Deliveries inside one millisecond all carry the same `loadedAt`, so "oldest first" is
    // decided by insertion order and can name any tile — including the open one. This is the
    // single card the reader left open, and the flash this whole rule used to start.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    try {
      const pixels = 'data:image/png;base64,' + 'A'.repeat(2048);
      let s = initialState;
      for (let i = 0; i < 9; i++) {
        s = openImageCard(s, `r${i}`);
      }
      // r0 is the oldest reference in the session and the newest delivery.
      for (let i = 1; i < 9; i++) {
        s = deliver(s, `r${i}`, pixels);
      }
      s = deliver(show(s, 'r0'), 'r0', pixels);
      expect(s.tools.r0.images?.[0].dataUrl).toBe(pixels);
      expect(s.tools.r1.images?.[0].dataUrl).toBeUndefined();
      expect(heldImages(s)).toHaveLength(8);
    } finally {
      vi.useRealTimers();
    }
  });
  it('never drops the pixels that just landed', () => {
    // The other half of the same trap, for a card that is not open: "oldest first" is decided
    // by insertion order when the deliveries tie, and an answer dropped on arrival is a file
    // read and a base64 payload that were paid for and thrown away.
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    try {
      const pixels = 'data:image/png;base64,' + 'A'.repeat(2048);
      let s = initialState;
      for (let i = 0; i < 9; i++) {
        s = openImageCard(s, `r${i}`);
      }
      for (let i = 1; i < 9; i++) {
        s = deliver(s, `r${i}`, pixels);
      }
      // r0 is the first reference in the session, so it sorts oldest: it must still be the one
      // that keeps its bytes, and r1 — the oldest of the rest — is what the budget takes.
      s = deliver(s, 'r0', pixels);
      expect(s.tools.r0.images?.[0].dataUrl).toBe(pixels);
      expect(s.tools.r1.images?.[0].dataUrl).toBeUndefined();
      expect(heldImages(s)).toHaveLength(8);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('reducer — compaction', () => {
  const event = (e: Record<string, unknown>) =>
    host({ type: 'rpcEvent', event: e as never });

  const start = (reason?: string) =>
    reducer(
      initialState,
      event({ type: 'compaction_start', ...(reason ? { reason } : {}) }),
    );

  it('opens a run on compaction_start, then clears it and appends the boundary card', () => {
    const running = start('manual');
    expect(running.compaction?.reason).toBe('manual');
    expect(running.compaction?.retry).toBeUndefined();

    const done = reducer(
      running,
      event({
        type: 'compaction_end',
        reason: 'manual',
        aborted: false,
        willRetry: false,
        result: {
          summary: 'Built the thing.\n\n---\n\n**Read files:**\n- a.ts',
          firstKeptEntryId: 'e9',
          tokensBefore: 150_000,
          estimatedTokensAfter: 32_000,
          usage: { input: 120_000, output: 2_000 },
          details: { readFiles: ['a.ts'], modifiedFiles: ['b.ts'] },
        },
      }),
    );

    expect(done.compaction).toBeNull();
    const card = done.messages.at(-1);
    expect(card?.role).toBe('compaction');
    expect(card?.content).toEqual([]);
    expect(card?.compaction).toMatchObject({
      outcome: 'done',
      reason: 'manual',
      tokensBefore: 150_000,
      tokensAfter: 32_000,
      readFiles: ['a.ts'],
      modifiedFiles: ['b.ts'],
    });
  });

  it('measures the run off its own clock, since the wire stamps nothing', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      const running = start('threshold');
      vi.advanceTimersByTime(95_000);
      const done = reducer(
        running,
        event({ type: 'compaction_end', result: {} }),
      );
      expect(done.messages.at(-1)?.compaction).toMatchObject({
        reason: 'threshold',
        durationMs: 95_000,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a cancelled compaction as a card, not as a lost event', () => {
    // pi omits both `result` and `errorMessage` when the human aborted the run.
    const done = reducer(
      start(),
      event({ type: 'compaction_end', aborted: true }),
    );
    expect(done.compaction).toBeNull();
    expect(done.messages.at(-1)?.compaction).toMatchObject({
      outcome: 'aborted',
      summary: undefined,
      error: undefined,
    });
  });

  it('handles an end event with no start behind it', () => {
    // pi emits exactly that for an exhausted overflow-retry budget.
    const done = reducer(
      initialState,
      event({
        type: 'compaction_end',
        reason: 'overflow',
        aborted: false,
        willRetry: false,
        errorMessage: 'Context overflow recovery failed after one attempt',
      }),
    );
    expect(done.messages.at(-1)?.compaction).toMatchObject({
      outcome: 'failed',
      reason: 'overflow',
      durationMs: undefined,
      error: 'Context overflow recovery failed after one attempt',
    });
  });

  it('replays the bytes pi 1.5.0 sends for a compaction with nothing to do', () => {
    // Verbatim from `tmp/rpc-events-compaction.jsonl` (`scripts/rpc-probe.mjs`): `compaction_end`
    // precedes the failing response and carries what pi prefixed onto the same message — it is
    // the only report the non-dispatching surfaces ever get.
    let s = reducer(
      initialState,
      event({ type: 'compaction_start', reason: 'manual' }),
    );
    s = reducer(
      s,
      event({
        type: 'compaction_end',
        reason: 'manual',
        aborted: false,
        willRetry: false,
        errorMessage:
          'Compaction failed: Nothing to compact (session too small)',
      }),
    );
    expect(s.compaction).toBeNull();
    expect(s.messages.at(-1)?.compaction).toMatchObject({
      outcome: 'failed',
      reason: 'manual',
      error: 'Compaction failed: Nothing to compact (session too small)',
    });
  });

  it('tracks the summariser retry only while a compaction is running', () => {
    const retry = event({
      type: 'summarization_retry_scheduled',
      attempt: 2,
      maxAttempts: 3,
      delayMs: 4000,
      errorMessage: '529 overloaded',
    });
    expect(reducer(initialState, retry)).toBe(initialState);

    const running = reducer(start(), retry);
    expect(running.compaction?.retry).toEqual({
      attempt: 2,
      maxAttempts: 3,
      errorMessage: '529 overloaded',
    });
    expect(
      reducer(running, event({ type: 'summarization_retry_finished' }))
        .compaction?.retry,
    ).toBeUndefined();
  });

  it("leaves pi's persisted compactionSummary line out of the transcript", () => {
    // A boundary is not a chat message, and the projection answers with at most one of many —
    // so nothing lands in the transcript, whose card list is owned by the live run. The compact-
    // history list reads them all off the session file, on demand.
    const next = reducer(
      initialState,
      host({
        type: 'history',
        messages: [
          { role: 'user', content: 'earlier' },
          {
            role: 'compactionSummary',
            summary: 'Everything before this was summarized.',
            tokensBefore: 148_000,
            timestamp: 1_700_000_000_000,
          },
          {
            role: 'compactionSummary',
            summary: 'And again.',
            tokensBefore: 190_000,
            timestamp: 1_700_000_600_000,
          },
          { role: 'user', content: 'after' },
        ] as never,
      }),
    );

    expect(next.messages.map((m) => m.role)).toEqual(['user', 'user']);
    expect(next.messages.every((m) => m.compaction === undefined)).toBe(true);
    // What survives are the two chat lines, payloads intact.
    expect(next.messages.map((m) => m.content[0])).toMatchObject([
      { type: 'text', text: 'earlier' },
      { type: 'text', text: 'after' },
    ]);
  });
});

describe('reducer — context surgery', () => {
  /** One context edit, as the host's `contextEdits` list reports it. */
  const edit = (
    toolCallId: string | undefined,
    kind: ContextEditView['kind'],
    extra: Partial<ContextEditView> = {},
  ): ContextEditView => ({
    entryId: extra.entryId ?? `entry-${toolCallId ?? 'no-card'}`,
    toolCallId,
    kind,
    originalText: extra.originalText ?? 'the real output',
    ...extra,
  });

  const edits = (...views: ContextEditView[]) =>
    host({ type: 'contextEdits', edits: views });

  const event = (e: Record<string, unknown>) =>
    host({ type: 'rpcEvent', event: e as never });

  /** A reloaded session holding one finished `bash` card — the thing a badge sticks to. */
  const HISTORY = [
    {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 't1',
          name: 'bash',
          arguments: { command: 'ls' },
        },
      ],
    },
    {
      role: 'toolResult',
      toolCallId: 't1',
      toolName: 'bash',
      content: [{ type: 'text', text: 'the real output' }],
    },
  ] as never;

  const history = () => host({ type: 'history', messages: HISTORY });

  const oneCard = () => reducer(initialState, history());

  it('carries ctxEdit across every event that rebuilds the card', () => {
    let s = reducer(oneCard(), edits(edit('t1', 'omitted')));
    expect(s.tools.t1.ctxEdit).toMatchObject({ kind: 'omitted' });

    // A re-execution, a progress heartbeat and the end event each build a whole new `ToolExec`,
    // so each of them is a chance to silently drop a flag no wire event ever reports.
    s = reducer(
      s,
      event({
        type: 'tool_execution_start',
        toolCallId: 't1',
        toolName: 'bash',
        args: { command: 'ls' },
      }),
    );
    expect(s.tools.t1.ctxEdit?.kind).toBe('omitted');

    s = reducer(
      s,
      event({
        type: 'tool_execution_update',
        toolCallId: 't1',
        toolName: 'bash',
        partialResult: { content: [{ type: 'text', text: '…' }] },
      }),
    );
    expect(s.tools.t1.ctxEdit?.kind).toBe('omitted');

    s = reducer(
      s,
      event({
        type: 'tool_execution_end',
        toolCallId: 't1',
        toolName: 'bash',
        isError: false,
        result: { content: [{ type: 'text', text: 'the real output' }] },
      }),
    );
    expect(s.tools.t1.status).toBe('done');
    expect(s.tools.t1.ctxEdit).toMatchObject({ kind: 'omitted' });
    // And the badge is only a badge: the card keeps the real output, which is what the user asked for.
    expect(s.tools.t1.resultText).toBe('the real output');
  });

  it('ignores an edit no card can show, and changes nothing for a list it already had', () => {
    // An edit of a user message carries no `toolCallId` at all, and one for an id the transcript
    // never showed has no card to badge: both are stored and address nothing.
    const base = reducer(oneCard(), edits(edit('t1', 'omitted')));
    const withUnknown = reducer(
      base,
      edits(edit('t1', 'omitted'), edit('gone', 'omitted')),
    );
    expect(withUnknown.ctxEdits).toHaveLength(2);
    expect(Object.keys(withUnknown.tools)).toEqual(['t1']);
    // No card changed, so no card moved: unrelated cards keep their identity for the memo comparator.
    expect(withUnknown).not.toBe(base);
    expect(withUnknown.tools).toBe(base.tools);

    const noCard = reducer(
      oneCard(),
      edits(edit('t1', 'omitted'), edit(undefined, 'omitted')),
    );
    expect(noCard.tools.t1.ctxEdit).toMatchObject({ kind: 'omitted' });

    // The same list pushed again — a fresh array of equal content, which is exactly what a re-push
    // of the same session file is — must not move the state at all.
    expect(
      reducer(noCard, edits(edit('t1', 'omitted'), edit(undefined, 'omitted'))),
    ).toBe(noCard);
  });

  it('keeps a failed edit distinguishable from an omission', () => {
    // The two read as different sentences, so they may not collapse into one badge.
    const failed = reducer(
      oneCard(),
      edits(edit('t1', 'failed', { error: 'already compacted away' })),
    );
    expect(failed.tools.t1.ctxEdit?.kind).toBe('failed');
    expect(failed.tools.t1.ctxEdit?.error).toBe('already compacted away');
    expect(failed.ctxEdits[0].kind).toBe('failed');

    const omitted = reducer(failed, edits(edit('t1', 'omitted')));
    expect(omitted.tools.t1.ctxEdit?.kind).toBe('omitted');
    expect(omitted.tools.t1.ctxEdit?.error).toBeUndefined();
  });

  it('takes the badge away when the new list no longer mentions the call', () => {
    const replaced = reducer(
      oneCard(),
      edits(
        edit('t1', 'replaced', { replacementText: 'what the model reads now' }),
      ),
    );
    expect(replaced.tools.t1.ctxEdit).toMatchObject({
      kind: 'replaced',
      replacementText: 'what the model reads now',
    });

    const restored = reducer(replaced, edits());
    expect(restored.tools.t1.ctxEdit).toBeUndefined();
    // The key is deleted, not set to undefined: a card the list never touched must not look different.
    expect('ctxEdit' in restored.tools.t1).toBe(false);
    // …and restoring changes nothing about the output the card shows.
    expect(restored.tools.t1.resultText).toBe('the real output');
  });

  it('re-applies the badges from a history push, without waiting for a second contextEdits', () => {
    // After a reconnect the two pushes can land in either order, and a badge that flashes away
    // while the cards are rebuilt reads as a broken card.
    const edited = reducer(oneCard(), edits(edit('t1', 'omitted')));
    const reloaded = reducer(edited, history());
    expect(reloaded.tools.t1.ctxEdit).toMatchObject({ kind: 'omitted' });
    expect(reloaded.ctxEdits).toEqual(edited.ctxEdits);

    // The inverse: a list that cleared the edit must not be re-applied by the next snapshot.
    const cleared = reducer(edited, edits());
    expect(reducer(cleared, history()).tools.t1.ctxEdit).toBeUndefined();
  });

  it('exports the badge patch as a helper over the tool table alone', () => {
    const badged = {
      t1: {
        toolCallId: 't1',
        toolName: 'bash',
        status: 'done' as const,
        ctxEdit: { kind: 'omitted' as const },
      },
    };
    // Same content: the very same map back, so an unrelated caller sees no change.
    expect(applyContextEdits(badged, [edit('t1', 'omitted')])).toBe(badged);
    // A card the list dropped: a new map, without the key.
    const cleared = applyContextEdits(badged, []);
    expect(cleared).not.toBe(badged);
    expect('ctxEdit' in cleared.t1).toBe(false);
    // An edit for an id with no card is dropped rather than inventing one.
    const clean = {
      t2: { toolCallId: 't2', toolName: 'read', status: 'done' as const },
    };
    expect(applyContextEdits(clean, [edit('gone', 'omitted')])).toBe(clean);
  });

  it('tracks the bridge capabilities and drops a push that says the same thing', () => {
    const capabilities = {
      contextEdit: true,
      navigateTree: true,
      piVersion: '1.5.0',
    };
    const on = reducer(
      initialState,
      host({ type: 'bridgeStatus', available: true, capabilities }),
    );
    expect(on.bridge.available).toBe(true);
    expect(on.bridge.capabilities).toEqual(capabilities);
    // `get_commands` re-pushes the status on every snapshot: fresh objects, same content.
    expect(
      reducer(
        on,
        host({
          type: 'bridgeStatus',
          available: true,
          capabilities: { ...capabilities },
        }),
      ),
    ).toBe(on);

    // A bridge that goes away (a restart without `-e`) is a capability change and nothing else.
    const off = reducer(on, host({ type: 'bridgeStatus', available: false }));
    expect(off.bridge.available).toBe(false);
    expect(off.bridge.capabilities).toBeUndefined();
    expect(off.messages).toBe(on.messages);
    expect(off.tools).toBe(on.tools);
    // …and the initial state has never heard from a bridge at all.
    expect(initialState.bridge).toEqual({ available: false });
  });

  it('holds a revert result until a run starts, without touching the transcript', () => {
    const result: RevertResult = {
      ok: true,
      revertedFrom: 'e9',
      abandonedCount: 3,
      message: 'Reverted to that message: 3 entries are out.',
    };
    const done = reducer(initialState, host({ type: 'revertResult', result }));
    expect(done.lastRevert).toEqual(result);
    // The row itself is the `notice` the host posts beside it — never a second one from here.
    expect(done.messages).toEqual([]);
    expect(
      reducer(done, host({ type: 'revertResult', result: { ...result } })),
    ).toBe(done);

    const failed = reducer(
      initialState,
      host({
        type: 'revertResult',
        result: {
          ok: false,
          revertedFrom: '',
          abandonedCount: 0,
          message: 'no',
        },
      }),
    );
    expect(failed.lastRevert?.ok).toBe(false);

    // A new run ends the undo window, and so does a snapshot: it is another session or a restarted
    // runtime, where this surface's abandoned leaf is not the one the host would return to.
    expect(reducer(done, event({ type: 'agent_start' })).lastRevert).toBeNull();
    expect(reducer(done, history()).lastRevert).toBeNull();
  });
});
