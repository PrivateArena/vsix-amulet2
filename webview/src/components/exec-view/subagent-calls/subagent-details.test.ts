import { describe, expect, it } from 'vitest';
import { oneLine } from '../tool-display';
import {
  cleanReport,
  isSubagentTool,
  readSubagentDetails,
  resolveSubagentCard,
  subagentArtifacts,
  subagentContextText,
  subagentContextTone,
  subagentMetaLine,
  subagentPrompt,
  subagentSchedulingText,
  subagentStatusOf,
  subagentTailLine,
  subagentTokensText,
} from './subagent-details';

describe('readSubagentDetails', () => {
  it('returns null for payloads that are not a subagent report', () => {
    expect(readSubagentDetails(undefined)).toBeNull();
    expect(readSubagentDetails({})).toBeNull();
    expect(readSubagentDetails({ output: 'hi' })).toBeNull();
    expect(readSubagentDetails('running')).toBeNull();
  });

  it('reads the progress heartbeat payload', () => {
    const view = readSubagentDetails({
      status: 'running',
      role: 'explore',
      displayName: 'Explore',
      turns: 2,
      toolCalls: 3,
      activity: 'bash',
      elapsedMs: 14863,
      task: 'Survey the directory',
      model: 'local/qwen (inherited)',
      pendant: { title: 'Explore', subtitle: 'Survey the directory' },
    });
    expect(view).toMatchObject({
      title: 'Explore',
      subtitle: 'Survey the directory',
      status: 'running',
      activity: 'bash',
      elapsedMs: 14863,
    });
  });

  it('reads the production counters, and refuses half of a measurement', () => {
    const view = readSubagentDetails({
      status: 'running',
      displayName: 'Explore',
      role: 'explore',
      generated: { outputTokens: 812, ms: 24_500 },
    });
    expect(view?.generated).toEqual({ outputTokens: 812, ms: 24_500 });
    // Tokens with no time (or the reverse) cannot be divided, and a card must not supply the missing half.
    expect(
      readSubagentDetails({
        displayName: 'Explore',
        role: 'explore',
        generated: { outputTokens: 812 },
      })?.generated,
    ).toBeUndefined();
    expect(
      readSubagentDetails({
        displayName: 'Explore',
        role: 'explore',
        generated: { outputTokens: '812', ms: 1 },
      })?.generated,
    ).toBeUndefined();
    // Absent on a runtime that predates the field — which is a card with no speed, never a zero.
    expect(
      readSubagentDetails({ displayName: 'Explore', role: 'explore' })
        ?.generated,
    ).toBeUndefined();
  });

  it('reads the response in flight', () => {
    const view = readSubagentDetails({
      status: 'running',
      displayName: 'Explore',
      role: 'explore',
      stream: {
        turn: 3,
        ms: 4_200,
        decodeMs: 2_600,
        chars: 980,
        outputTokens: 210,
        estimated: true,
        channel: 'toolCall',
        tool: 'bash',
        tail: '…"command": "grep -rn',
      },
    });
    expect(view?.stream).toEqual({
      turn: 3,
      ms: 4_200,
      decodeMs: 2_600,
      chars: 980,
      outputTokens: 210,
      estimated: true,
      channel: 'toolCall',
      tool: 'bash',
      tail: '…"command": "grep -rn',
    });
  });

  it('refuses a stream it cannot read the clock or the count of', () => {
    const base = {
      displayName: 'Explore',
      role: 'explore',
      stream: {
        turn: 1,
        ms: 2_000,
        chars: 100,
        outputTokens: 25,
        estimated: false,
      },
    };
    expect(readSubagentDetails(base)?.stream).toMatchObject({ turn: 1 });
    // No clock, no count, no classification of the count: each is a half the card would have to invent.
    expect(
      readSubagentDetails({
        ...base,
        stream: { ...base.stream, ms: undefined },
      })?.stream,
    ).toBeUndefined();
    expect(
      readSubagentDetails({
        ...base,
        stream: { ...base.stream, outputTokens: '25' },
      })?.stream,
    ).toBeUndefined();
    expect(
      readSubagentDetails({
        ...base,
        stream: { ...base.stream, estimated: undefined },
      })?.stream,
    ).toBeUndefined();
    // A count that is neither the provider's nor marked as an estimate is not one the card may print
    // with (or without) a `~`.
    expect(
      readSubagentDetails({
        ...base,
        stream: { ...base.stream, estimated: 'yes' },
      })?.stream,
    ).toBeUndefined();
    // Absent is normal: between responses, and always on a settled card.
    expect(
      readSubagentDetails({ displayName: 'Explore', role: 'explore' })?.stream,
    ).toBeUndefined();
  });

  it('degrades a stream field it does not know to absent, not to a guess', () => {
    const view = readSubagentDetails({
      report: 'ok',
      stream: {
        turn: 2,
        ms: 3_000,
        chars: 40,
        outputTokens: 10,
        estimated: false,
        channel: 'singing',
        tail: '   ',
      },
    });
    // The rate halves survive; the channel the card would route the tail by does not, and an
    // all-blank tail is no text to print.
    expect(view?.stream).toEqual({
      turn: 2,
      ms: 3_000,
      chars: 40,
      outputTokens: 10,
      estimated: false,
    });
  });

  it('reads the running bill, and refuses half of it', () => {
    const view = readSubagentDetails({
      status: 'running',
      displayName: 'Explore',
      role: 'explore',
      usage: {
        input: 1_000,
        output: 200,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 1_200,
      },
    });
    expect(view?.usage).toEqual({
      input: 1_000,
      output: 200,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 1_200,
    });
    // A `Usage` missing one of the halves the bill is stated in is not a bill.
    expect(
      readSubagentDetails({
        report: 'ok',
        usage: { input: 1, output: 2, cacheRead: 0 },
      })?.usage,
    ).toBeUndefined();
    // `cost` is kept only when it is complete.
    const costly = readSubagentDetails({
      report: 'ok',
      usage: {
        input: 1,
        output: 2,
        cacheRead: 3,
        cacheWrite: 4,
        totalTokens: 10,
        cost: {
          input: 0.1,
          output: 0.2,
          cacheRead: 0,
          cacheWrite: 0,
          total: 0.3,
        },
      },
    });
    expect(costly?.usage?.cost?.total).toBe(0.3);
    const halfCost = readSubagentDetails({
      report: 'ok',
      usage: {
        input: 1,
        output: 2,
        cacheRead: 3,
        cacheWrite: 4,
        totalTokens: 10,
        cost: { total: 0.3 },
      },
    });
    expect(halfCost?.usage?.cost).toBeUndefined();
    expect(halfCost?.usage?.totalTokens).toBe(10);
  });

  it('reads the settled payload, including the report', () => {
    const view = readSubagentDetails({
      status: 'completed',
      exit: 'done',
      report: 'Two files.',
      tokens: '4.2k token',
      turns: 5,
      toolCalls: 6,
      childSessionId: '01a175a1',
      childSessionFile: '/tmp/child.jsonl',
      reportFile: '/tmp/child.report.md',
    });
    expect(view).toMatchObject({
      exit: 'done',
      report: 'Two files.',
      tokens: '4.2k token',
      childSessionFile: '/tmp/child.jsonl',
      // The whitelist keeps the spilled report's path, or the footer could never link to it.
      reportFile: '/tmp/child.report.md',
    });
  });

  it('reads the live phase, the reasoning trail and both file paths', () => {
    const view = readSubagentDetails({
      status: 'running',
      role: 'explore',
      displayName: 'Explore',
      phase: 'finalReport',
      childSessionFile: '/home/u/.pi/agent/sessions/--p--/subagent/a.jsonl',
      turnLogFile: '/tmp/pi-subagent/a.jsonl',
      reasoning: {
        turns: [
          { turn: 1, text: 'First, look at the tree.' },
          { turn: 2, text: 'Now read the manifest.' },
        ],
        truncated: true,
      },
    });
    expect(view).toMatchObject({
      phase: 'finalReport',
      turnLogFile: '/tmp/pi-subagent/a.jsonl',
      reasoningTruncated: true,
    });
    expect(view?.reasoning).toEqual([
      { turn: 1, text: 'First, look at the tree.' },
      { turn: 2, text: 'Now read the manifest.' },
    ]);
  });

  it('drops a reasoning entry with no text, and a phase it does not know', () => {
    const view = readSubagentDetails({
      report: 'ok',
      phase: 'sleeping',
      reasoning: {
        turns: [
          { turn: 3, text: '  ' },
          { turn: 4, text: 'real' },
        ],
      },
    });
    expect(view?.phase).toBeUndefined();
    expect(view?.reasoning).toEqual([{ turn: 4, text: 'real' }]);
    // No trail at all is an absent field, not an empty list the card would have to explain.
    expect(readSubagentDetails({ report: 'ok' })?.reasoning).toBeUndefined();
  });

  it('ignores fields of the wrong type', () => {
    const view = readSubagentDetails({ report: 'ok', turns: '5', tokens: 12 });
    expect(view).toMatchObject({
      report: 'ok',
      turns: undefined,
      tokens: undefined,
    });
  });
});

describe('subagentTokensText', () => {
  it("prefers the runtime's own pre-formatted string", () => {
    expect(
      subagentTokensText({
        tokens: '4.2k token',
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 9_999,
        },
      }),
    ).toBe('4.2k token');
  });

  it('states the running bill from usage when the string is missing', () => {
    // Same sentence as the producer's `formatTokens`, so one figure cannot be printed two ways.
    const usage = (totalTokens: number) => ({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens,
    });
    expect(subagentTokensText({ usage: usage(666) })).toBe('666 token');
    expect(subagentTokensText({ usage: usage(1_234) })).toBe('1.2k token');
    expect(subagentTokensText({ usage: usage(5_400_000) })).toBe('5.4M token');
    // Nothing reported is nothing shown — never `0 token`.
    expect(subagentTokensText({})).toBe('');
    expect(subagentTokensText({ usage: usage(0) })).toBe('');
  });
});

describe('subagentTailLine', () => {
  it('collapses the tail to one line', () => {
    expect(subagentTailLine('so the bug\n  is in the reducer')).toBe(
      'so the bug is in the reducer',
    );
  });

  it('clips from the front, because the newest characters are the point', () => {
    const tail = `${'old '.repeat(60)}newest`;
    const line = subagentTailLine(tail, 40);
    expect(line.startsWith('…')).toBe(true);
    expect(line.endsWith('newest')).toBe(true);
    expect(line.length).toBe(41); // ellipsis + the last 40 characters
  });
});

describe('resolveSubagentCard', () => {
  it('falls back to the tool name while the arguments are still streaming', () => {
    const view = resolveSubagentCard('subagent', undefined, {
      role: 'explore',
      task: 'Read a\nthen b',
    });
    expect(view).toEqual({ subtitle: 'Read a then b' });
    expect(isSubagentTool('subagent')).toBe(true);
    expect(isSubagentTool('bash')).toBe(false);
  });

  it('is null for an ordinary tool with unrelated details', () => {
    expect(
      resolveSubagentCard('bash', { output: 'x' }, { command: 'ls' }),
    ).toBeNull();
  });
});

describe('subagentMetaLine', () => {
  it('counts turns and elapsed time while the child runs', () => {
    // What the child is *doing* is the status line's job; the meta line only counts.
    expect(
      subagentMetaLine({ title: 'Explore', turns: 2, activity: 'bash' }, true),
    ).toBe('Explore · 2 turns');
    expect(
      subagentMetaLine({ title: 'Explore', turns: 2, elapsedMs: 75_000 }, true),
    ).toBe('Explore · 2 turns · 1m 15s');
  });

  it('shows usage and model once it settles', () => {
    expect(
      subagentMetaLine(
        {
          title: 'Explore',
          exit: 'timeout',
          turns: 55,
          toolCalls: 92,
          tokens: '666k token',
          model: 'local/qwen',
        },
        false,
      ),
    ).toBe('Explore · 55 turns · 92 tool uses · 666k token · local/qwen');
  });

  it('puts the speed beside the time it was measured over', () => {
    // The rate belongs with the run's own clock, not after the model name: the footer reads as
    // "what it is doing · role · turns · elapsed · speed · cost · model".
    expect(
      subagentMetaLine(
        { title: 'Review', turns: 7, elapsedMs: 32_000, model: 'local/qwen' },
        true,
        '8.4 t/s',
      ),
    ).toBe('Review · 7 turns · 32s · 8.4 t/s · local/qwen');
    // No measurement, no part: a card never shows "0 t/s" for a child it cannot time.
    expect(
      subagentMetaLine(
        { title: 'Review', turns: 7, elapsedMs: 32_000, model: 'local/qwen' },
        true,
      ),
    ).toBe('Review · 7 turns · 32s · local/qwen');
    expect(
      subagentMetaLine(
        { title: 'Review', turns: 7, tokens: '4.2k token' },
        false,
        '120 t/s',
      ),
    ).toBe('Review · 7 turns · 120 t/s · 4.2k token');
  });

  it('says a human stopped it, which is not the same as a child that failed', () => {
    // The note itself is in the model-facing header, and `cleanReport` strips that out of the card's report —
    // so without this part a stopped run and a crashed one render identically.
    const stopped = {
      title: 'Explore',
      exit: 'aborted',
      turns: 6,
      toolCalls: 11,
      stoppedBy: 'Stopped by user with note: the build is already green',
    };
    expect(subagentMetaLine(stopped, false)).toBe(
      'Explore · stopped by you · 6 turns · 11 tool uses',
    );
    // While it runs there is nothing to have said: a stop has not landed until the run settled.
    expect(subagentMetaLine({ ...stopped, stoppedBy: undefined }, true)).toBe(
      'Explore · 6 turns',
    );
  });

  it('reads the stop reason off the details payload', () => {
    const details = readSubagentDetails({
      displayName: 'Explore',
      role: 'explore',
      status: 'stopped',
      exit: 'aborted',
      report: 'partial findings',
      stoppedBy:
        'Stopped by user: the subagent was stopped before it reported.',
    });
    expect(details?.stoppedBy).toContain('was stopped before it reported');
  });
});

describe('the context window figure', () => {
  const usage = {
    tokens: 172_000,
    contextWindow: 200_000,
    percent: 86,
  };

  it('reads the three names the runtime reports', () => {
    const view = readSubagentDetails({ report: 'ok', contextUsage: usage });
    expect(view?.contextUsage).toEqual(usage);
  });

  it('divides what it was given, but never invents a window', () => {
    // A count with no percent is one division away (`contextUsageOf` does the same for the parent's meter), so the
    // card does the arithmetic the runtime would have done rather than printing a bare number.
    expect(
      readSubagentDetails({
        report: 'ok',
        contextUsage: { tokens: 20_000, contextWindow: 200_000 },
      })?.contextUsage,
    ).toEqual({ tokens: 20_000, contextWindow: 200_000, percent: 10 });
    // No denominator, nothing to compare the count against: the reading is refused outright.
    expect(
      readSubagentDetails({ report: 'ok', contextUsage: { tokens: 20_000 } })
        ?.contextUsage,
    ).toBeUndefined();
    expect(
      readSubagentDetails({
        report: 'ok',
        contextUsage: { tokens: 1, contextWindow: 0, percent: 0 },
      })?.contextUsage,
    ).toBeUndefined();
    expect(
      readSubagentDetails({ report: 'ok', contextUsage: 'yes' })?.contextUsage,
    ).toBeUndefined();
    expect(readSubagentDetails({ report: 'ok' })?.contextUsage).toBeUndefined();
  });

  it('keeps a window the runtime cannot fill in', () => {
    // pi reports `tokens: null` between a compaction and the next response; the child has the same gap before its
    // first reply, and a card prints nothing rather than an empty context.
    expect(
      readSubagentDetails({
        report: 'ok',
        contextUsage: { tokens: null, contextWindow: 200_000, percent: null },
      })?.contextUsage,
    ).toEqual({ tokens: null, contextWindow: 200_000, percent: null });
  });

  it('says tokens used, tokens available, and the share between them', () => {
    // The denominator is repeated rather than left as a percent so a reader can compare a child to its own session.
    expect(subagentContextText({ contextUsage: usage })).toBe(
      'ctx 172.0k/200.0k (86%)',
    );
    expect(
      subagentContextText({
        contextUsage: { tokens: 61_000, contextWindow: 1_000_000, percent: 6 },
      }),
    ).toBe('ctx 61.0k/1.0M (6%)');
    expect(
      subagentContextText({
        contextUsage: { tokens: 0, contextWindow: 200_000, percent: 0 },
      }),
    ).toBe('ctx 0/200.0k (0%)');
    // Nothing reported, nothing printed — and never a zero standing in for a missing reading.
    expect(subagentContextText({})).toBe('');
    expect(
      subagentContextText({
        contextUsage: { tokens: null, contextWindow: 200_000, percent: null },
      }),
    ).toBe('');
  });

  it('warns at the tiers the composer meter warns at', () => {
    expect(subagentContextTone({})).toBeNull();
    expect(
      subagentContextTone({ contextUsage: { ...usage, percent: 12 } }),
    ).toBeNull();
    expect(
      subagentContextTone({ contextUsage: { ...usage, percent: 69 } }),
    ).toBeNull();
    expect(
      subagentContextTone({ contextUsage: { ...usage, percent: 70 } }),
    ).toBe('near');
    expect(
      subagentContextTone({ contextUsage: { ...usage, percent: 90 } }),
    ).toBe('full');
    // Past the window is the state the warning exists for, and it does not get clamped away.
    expect(
      subagentContextTone({ contextUsage: { ...usage, percent: 104 } }),
    ).toBe('full');
    expect(
      subagentContextTone({
        contextUsage: { tokens: null, contextWindow: 200_000, percent: null },
      }),
    ).toBeNull();
  });
});

describe('subagentStatusOf', () => {
  it('names the phase a running child is in', () => {
    expect(subagentStatusOf({ phase: 'thinking' }, true)).toEqual({
      text: 'Thinking…',
      tone: 'working',
    });
    expect(
      subagentStatusOf({ phase: 'calling', activity: 'bash' }, true),
    ).toEqual({ text: 'Calling bash…', tone: 'working' });
    expect(subagentStatusOf({ phase: 'writing' }, true)).toEqual({
      text: 'Writing…',
      tone: 'report',
    });
    expect(subagentStatusOf({ phase: 'finalReport' }, true)).toEqual({
      text: 'Writing the final report…',
      tone: 'report',
    });
  });

  it('falls back to the last reported tool on a runtime that sends no phase', () => {
    expect(subagentStatusOf({ activity: 'read' }, true)).toEqual({
      text: 'Calling read…',
      tone: 'working',
    });
    // `activity: 'thinking'` is what pi-subagent sends when no tool is in flight — never a tool name.
    expect(subagentStatusOf({ activity: 'thinking' }, true)).toEqual({
      text: 'Working…',
      tone: 'working',
    });
  });

  it('states a settled run in words, not in exit codes', () => {
    expect(subagentStatusOf({ exit: 'done' }, false)).toEqual({
      text: 'Done',
      tone: 'done',
    });
    expect(subagentStatusOf({ exit: 'maxTurns' }, false)).toEqual({
      text: 'Out of turns',
      tone: 'stopped',
    });
    expect(subagentStatusOf({ exit: 'error' }, false)).toEqual({
      text: 'Failed',
      tone: 'failed',
    });
    expect(subagentStatusOf({ status: 'completed' }, false)).toEqual({
      text: 'Done',
      tone: 'done',
    });
  });

  it('says nothing when the payload reports no state', () => {
    expect(subagentStatusOf({}, false)).toBeNull();
    expect(subagentStatusOf({ status: 'running' }, false)).toBeNull();
  });
});

describe('the scheduling badge', () => {
  it('reads the mode and the roster the runtime reported', () => {
    const view = readSubagentDetails({
      status: 'running',
      displayName: 'Explore',
      role: 'explore',
      executionMode: 'parallel',
      maxConcurrent: 3,
      activeRuns: 2,
    });
    expect(view).toMatchObject({
      executionMode: 'parallel',
      maxConcurrent: 3,
      activeRuns: 2,
    });
    const sequential = readSubagentDetails({
      status: 'running',
      displayName: 'Explore',
      role: 'explore',
      executionMode: 'sequential',
    });
    expect(sequential?.executionMode).toBe('sequential');
    // A runtime that predates the field reports nothing — and the card invents no mode.
    expect(
      readSubagentDetails({ displayName: 'Explore', role: 'explore' })
        ?.executionMode,
    ).toBeUndefined();
  });

  it('refuses a mode or a count it cannot read', () => {
    // An unknown mode string is not a mode.
    expect(
      readSubagentDetails({ report: 'ok', executionMode: 'batched' })
        ?.executionMode,
    ).toBeUndefined();
    // The roster only travels with parallel: counts beside another mode are not read.
    const withSequential = readSubagentDetails({
      report: 'ok',
      executionMode: 'sequential',
      maxConcurrent: 3,
      activeRuns: 2,
    });
    expect(withSequential?.executionMode).toBe('sequential');
    expect(withSequential?.maxConcurrent).toBeUndefined();
    expect(withSequential?.activeRuns).toBeUndefined();
    // …and neither are counts that arrived with no mode at all.
    const noMode = readSubagentDetails({
      report: 'ok',
      maxConcurrent: 3,
      activeRuns: 2,
    });
    expect(noMode?.executionMode).toBeUndefined();
    expect(noMode?.maxConcurrent).toBeUndefined();
    expect(noMode?.activeRuns).toBeUndefined();
    // A half-count is not a count: a string is no number, and zero is no roster.
    const half = readSubagentDetails({
      report: 'ok',
      executionMode: 'parallel',
      maxConcurrent: '3',
      activeRuns: 0,
    });
    expect(half?.executionMode).toBe('parallel');
    expect(half?.maxConcurrent).toBeUndefined();
    expect(half?.activeRuns).toBeUndefined();
  });

  it('badges the mode, with the roster when both halves arrived', () => {
    expect(
      subagentSchedulingText({
        executionMode: 'parallel',
        maxConcurrent: 3,
        activeRuns: 2,
      }),
    ).toBe('parallel 2/3');
    // One half missing: the mode alone, never a guessed denominator.
    expect(subagentSchedulingText({ executionMode: 'parallel' })).toBe(
      'parallel',
    );
    expect(
      subagentSchedulingText({ executionMode: 'parallel', maxConcurrent: 3 }),
    ).toBe('parallel');
    expect(
      subagentSchedulingText({ executionMode: 'parallel', activeRuns: 2 }),
    ).toBe('parallel');
    expect(subagentSchedulingText({ executionMode: 'sequential' })).toBe(
      'sequential',
    );
    // No mode, no badge — the silence an older runtime gets.
    expect(subagentSchedulingText({})).toBe('');
  });

  it('carries the mode through the card view, and stays silent on the name fallback', () => {
    // The live payload a running card folds, and the settled one it keeps.
    const live = resolveSubagentCard(
      'subagent',
      {
        status: 'running',
        displayName: 'Explore',
        role: 'explore',
        executionMode: 'parallel',
        maxConcurrent: 3,
        activeRuns: 2,
      },
      { task: 'find the gate' },
    );
    expect(live ? subagentSchedulingText(live) : '').toBe('parallel 2/3');
    const settled = resolveSubagentCard(
      'subagent',
      {
        status: 'completed',
        exit: 'done',
        displayName: 'Explore',
        role: 'explore',
        executionMode: 'sequential',
      },
      { task: 'find the gate' },
    );
    expect(settled ? subagentSchedulingText(settled) : '').toBe('sequential');
    // The arguments-streaming fallback has no details yet, so it wears no badge.
    const streaming = resolveSubagentCard('subagent', undefined, {
      task: 'find the gate',
    });
    expect(
      streaming ? subagentSchedulingText(streaming) : '',
    ).toBe('');
  });
});

describe('subagentArtifacts', () => {
  it('names only the files this run reported, in footer order', () => {
    expect(subagentArtifacts({ childSessionFile: '/tmp/a.jsonl' })).toEqual([
      'transcript',
    ]);
    expect(subagentArtifacts({ turnLogFile: '/tmp/b.jsonl' })).toEqual([
      'runLog',
    ]);
    expect(subagentArtifacts({ reportFile: '/tmp/a.report.md' })).toEqual([
      'report',
    ]);
    expect(
      subagentArtifacts({
        childSessionFile: '/tmp/a.jsonl',
        turnLogFile: '/tmp/b.jsonl',
        reportFile: '/tmp/a.report.md',
      }),
    ).toEqual(['transcript', 'runLog', 'report']);
    // A runtime that names nothing gets no links, and the card invents none.
    expect(subagentArtifacts({})).toEqual([]);
  });

  it('offers no report to a running card, because progressDetails reports none', () => {
    // `reportFile` is written by pi-subagent's `composeResult`, i.e. only on the settled payload.
    expect(
      subagentArtifacts({
        childSessionFile: '/tmp/a.jsonl',
        turnLogFile: '/tmp/b.jsonl',
      }),
    ).not.toContain('report');
  });

  it('asks for a link per kind the payload named, and no path travels with the answer', () => {
    const view = readSubagentDetails({
      status: 'completed',
      exit: 'done',
      report: 'Two files.',
      childSessionFile: '/tmp/a.jsonl',
      turnLogFile: '/tmp/b.jsonl',
      reportFile: '/tmp/a.report.md',
    });
    expect(view ? subagentArtifacts(view) : []).toEqual([
      'transcript',
      'runLog',
      'report',
    ]);
  });
});

describe('cleanReport', () => {
  it('strips the model-facing header block the subagent tool prepends', () => {
    const raw = [
      '[subagent explore · INCOMPLETE (timeout) · 55 turns · 92 tool calls · 666.4s]',
      'model: local/qwen (inherited)',
      'transcript: /tmp/child.jsonl',
      '',
      '## Findings',
      '',
      '- two files',
    ].join('\n');
    expect(cleanReport(raw)).toBe('## Findings\n\n- two files');
    expect(cleanReport('Plain report.')).toBe('Plain report.');
    expect(cleanReport('')).toBe('');
  });
});

describe('subagentPrompt', () => {
  it('returns the whole task, newlines and all, where the header fits one line', () => {
    const task =
      'Survey the directory.\n\nRead each file and report the sizes.';
    expect(subagentPrompt({ role: 'explore', task })).toBe(task);
    expect(oneLine(subagentPrompt({ role: 'explore', task }))).toBe(
      'Survey the directory. Read each file and report the sizes.',
    );
  });

  it('accepts the argument names a forked subagent tool uses', () => {
    expect(subagentPrompt({ prompt: 'do x' })).toBe('do x');
    expect(subagentPrompt({ message: 'do y' })).toBe('do y');
  });

  it('falls back to the runtime subtitle when the arguments are gone', () => {
    expect(subagentPrompt({}, { subtitle: 'Survey the directory' })).toBe(
      'Survey the directory',
    );
    expect(subagentPrompt(undefined, undefined)).toBe('');
    expect(subagentPrompt({ role: 'explore' })).toBe('');
  });
});
