import { describe, expect, it } from 'vitest';
import type { EnhanceEvent, EnhanceResult } from '../../shared/enhance';
import {
  ENHANCE_L2_TOOLS,
  buildEnhanceArgs,
  condenseToolTarget,
  runEnhance,
  type EnhanceRunRequest,
} from './enhance-runner';

/**
 * The argv of an enhancer child, and the behaviour of a real child asked to behave like one.
 *
 * Like `pi-oneshot.test.ts`, the runner is exercised against real `node` children: what has to be
 * true is that a hang becomes a timeout, a Stop becomes a dead child, a stray stdout line is not
 * an event, and the final answer is the *last* assistant message's text — none of which a mock
 * would prove. The children print session-shaped JSON lines captured from a real `pi --mode json`
 * run (message_* wrapping `assistantMessageEvent`, `tool_execution_*` carrying `toolCallId`).
 */

/** One line of session JSON, shaped like pi's. */
const l = (o: Record<string, unknown>): string => `L(${JSON.stringify(o)});`;

const SCRIPT_RUN = [
  'const L=(o)=>console.log(JSON.stringify(o));',
  "let s='';process.stdin.on('data',(c)=>s+=c);process.stdin.on('end',()=>{",
  "console.log('pi: a stray non-JSON log line');",
  l({ type: 'message_start', message: { role: 'user', content: 'x' } }),
  l({ type: 'message_start', message: { role: 'assistant', content: [] } }),
  l({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'text_delta',
      contentIndex: 0,
      delta: 'Let me look.',
    },
  }),
  l({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'Let me look.' }],
    },
  }),
  l({
    type: 'tool_execution_start',
    toolCallId: 'c1',
    toolName: 'read',
    args: { path: 'src/a.ts' },
  }),
  l({
    type: 'tool_execution_end',
    toolCallId: 'c1',
    toolName: 'read',
    durationMs: 7,
    isError: false,
    result: {
      content: [{ type: 'text', text: 'whole file body that must not cross' }],
    },
  }),
  l({ type: 'message_start', message: { role: 'assistant', content: [] } }),
  l({
    type: 'message_update',
    assistantMessageEvent: {
      type: 'text_delta',
      contentIndex: 0,
      delta: 'THE REWRITE',
    },
  }),
  l({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'text', text: 'THE REWRITE' }],
    },
  }),
  '});',
].join('');

// A child that never finishes: stdin is kept in flowing mode *and* an interval pins the loop,
// because a plain `stdin.resume()` lets an EOF'd stdin release the event loop and exit cleanly.
const SCRIPT_HANG = 'process.stdin.resume();setInterval(()=>{},1000);';

const SCRIPT_FAIL =
  "process.stdin.resume();process.stdin.on('end',()=>{process.stderr.write('provider exploded');process.exit(3);});";

const SCRIPT_SILENT = "process.stdin.resume();process.stdin.on('end',()=>{});";

const SCRIPT_FENCE_ERROR = [
  'const L=(o)=>console.log(JSON.stringify(o));',
  "process.stdin.resume();process.stdin.on('end',()=>{",
  l({
    type: 'tool_execution_start',
    toolCallId: 'c9',
    toolName: 'grep',
    args: { pattern: 'foo', path: 'src' },
  }),
  l({
    type: 'tool_execution_end',
    toolCallId: 'c9',
    toolName: 'grep',
    isError: true,
    result: { content: [] },
  }),
  '});',
].join('');

const base = (over: Partial<EnhanceRunRequest> = {}): EnhanceRunRequest => ({
  command: process.execPath,
  args: ['-e', SCRIPT_RUN],
  cwd: process.cwd(),
  prompt: 'the draft',
  level: 2,
  onEvent: () => {},
  ...over,
});

const collect = (
  request: EnhanceRunRequest,
): { events: EnhanceEvent[]; result: Promise<EnhanceResult> } => {
  const events: EnhanceEvent[] = [];
  const result = runEnhance({
    ...request,
    onEvent: (e) => events.push(e),
  });
  return { events, result };
};

describe('buildEnhanceArgs', () => {
  it('runs the one-shot json child with no session and no extensions', () => {
    const args = buildEnhanceArgs({ systemPrompt: 'rules', level: 1 });
    expect(args.slice(0, 3)).toEqual(['--mode', 'json', '--no-session']);
    expect(args).toContain('--no-extensions');
    expect(args).toContain('--no-tools');
    expect(args).toContain('--no-context-files');
  });

  it('cuts MCP at the source on both levels — an allowlist alone would keep MCP tools', () => {
    for (const level of [1, 2] as const) {
      expect(buildEnhanceArgs({ systemPrompt: 's', level })).toContain(
        '--no-mcp',
      );
    }
  });

  it('trades no-tools for the read-only fileset on Level 2', () => {
    const args = buildEnhanceArgs({ systemPrompt: 's', level: 2 });
    expect(args).not.toContain('--no-tools');
    const i = args.indexOf('--tools');
    expect(args[i + 1]).toBe(ENHANCE_L2_TOOLS);
    expect(ENHANCE_L2_TOOLS).not.toContain('bash');
    expect(ENHANCE_L2_TOOLS).not.toContain('edit');
    expect(ENHANCE_L2_TOOLS).not.toContain('write');
  });

  it('names a live runtime model as provider/id, and passes a pattern through', () => {
    const exact = buildEnhanceArgs({
      systemPrompt: 's',
      level: 1,
      model: { provider: 'kilo', id: 'meta/muse-ember-1.1:free' },
    });
    expect(exact).toEqual(
      expect.arrayContaining([
        '--provider',
        'kilo',
        '--model',
        'meta/muse-ember-1.1:free',
      ]),
    );
    const pattern = buildEnhanceArgs({
      systemPrompt: 's',
      level: 1,
      modelPattern: 'openai/gpt-mini',
    });
    expect(pattern).toEqual(
      expect.arrayContaining(['--model', 'openai/gpt-mini']),
    );
    expect(pattern).not.toContain('--provider');
  });

  it('sets thinking and the system prompt; keeps packages only when asked', () => {
    const args = buildEnhanceArgs({
      systemPrompt: 'the rules',
      level: 1,
      thinking: 'low',
    });
    expect(args).toContain('--thinking');
    expect(args[args.indexOf('--thinking') + 1]).toBe('low');
    expect(args[args.indexOf('--system-prompt') + 1]).toBe('the rules');
    expect(
      buildEnhanceArgs({ systemPrompt: 's', level: 1, loadExtensions: true }),
    ).not.toContain('--no-extensions');
  });
});

describe('condenseToolTarget', () => {
  it('names a grep by pattern and path, and a read by path', () => {
    expect(condenseToolTarget({ pattern: 'foo', path: 'src' })).toBe(
      'foo in src',
    );
    expect(condenseToolTarget({ path: 'src/a.ts' })).toBe('src/a.ts');
  });

  it('falls back to the first string value and clips a long line', () => {
    expect(condenseToolTarget({ command: 'ls -la' })).toBe('ls -la');
    const long = condenseToolTarget({ path: 'x'.repeat(300) });
    expect(long.length).toBeLessThanOrEqual(120);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('runEnhance', () => {
  it('folds a real child into dialog events and takes the LAST assistant text as the answer', async () => {
    const { events, result } = collect(base());
    const outcome = await result;
    expect(outcome).toEqual({ ok: true, text: 'THE REWRITE' });
    // Chronology: an interim message, the read call opening and settling, then the rewrite.
    expect(events.map((e) => e.kind)).toEqual([
      'text-start',
      'text-delta',
      'text-end',
      'tool',
      'tool',
      'text-start',
      'text-delta',
      'text-end',
    ]);
    const start = events[3] as Extract<EnhanceEvent, { kind: 'tool' }>;
    expect(start).toMatchObject({
      callId: 'c1',
      name: 'read',
      target: 'src/a.ts',
      state: 'running',
    });
    const end = events[4] as Extract<EnhanceEvent, { kind: 'tool' }>;
    expect(end).toMatchObject({ callId: 'c1', state: 'done', durationMs: 7 });
    // A full tool result is the host's business only — no file body reaches an event.
    expect(JSON.stringify(events)).not.toContain('whole file body');
    // The stray non-JSON line produced nothing, and a `user` message produced no text row.
    expect(events.filter((e) => e.kind === 'text-start')).toHaveLength(2);
  });

  it('upserts a failed tool call onto the row its start event opened', async () => {
    const { events, result } = collect(
      base({ args: ['-e', SCRIPT_FENCE_ERROR] }),
    );
    const outcome = await result;
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('empty');
    const tools = events.filter(
      (e): e is Extract<EnhanceEvent, { kind: 'tool' }> => e.kind === 'tool',
    );
    expect(tools.map((t) => t.state)).toEqual(['running', 'error']);
    expect(tools[1].target).toBe('');
  });

  it('turns a wedged child into a timeout and kills it', async () => {
    const started = Date.now();
    const outcome = await runEnhance(
      base({ args: ['-e', SCRIPT_HANG], timeoutMs: 250 }),
    );
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('timeout');
    expect(Date.now() - started).toBeGreaterThanOrEqual(240);
  });

  it('turns a Stop into a dead child and a cancelled answer', async () => {
    const controller = new AbortController();
    const run = runEnhance(
      base({ args: ['-e', SCRIPT_HANG], signal: controller.signal }),
    );
    controller.abort();
    const outcome = await run;
    expect(outcome).toEqual({
      ok: false,
      reason: 'cancelled',
      detail: 'Cancelled.',
    });
  });

  it('names a provider failure with the child\u2019s stderr, not a silence', async () => {
    const outcome = await runEnhance(base({ args: ['-e', SCRIPT_FAIL] }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('exit');
    expect(outcome.detail).toContain('provider exploded');
  });

  it('answers `empty` when the child finishes with nothing written', async () => {
    const outcome = await runEnhance(base({ args: ['-e', SCRIPT_SILENT] }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('empty');
  });

  it('never spawns for an already-cancelled request', async () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = await runEnhance(base({ signal: controller.signal }));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.reason).toBe('cancelled');
  });
});
