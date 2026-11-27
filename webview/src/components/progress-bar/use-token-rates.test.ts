import { describe, expect, it } from 'vitest';
import { soleRunningSubagent } from './use-token-rates';
import type { ToolExec } from '../../store';

/** What the reducer would hold for a top-level call. */
const tool = (over: Partial<ToolExec>): ToolExec =>
  ({
    toolCallId: over.toolCallId ?? 'P',
    toolName: 'subagent',
    status: 'running',
    ...over,
  }) as ToolExec;

describe('soleRunningSubagent', () => {
  it('is null while nothing subagent-shaped runs', () => {
    expect(soleRunningSubagent({})).toBeNull();
    expect(soleRunningSubagent({ A: tool({ status: 'done' }) })).toBeNull();
    expect(soleRunningSubagent({ A: tool({ toolName: 'bash' }) })).toBeNull();
    expect(
      soleRunningSubagent({
        A: tool({ toolName: 'subagent', status: 'error' }),
      }),
    ).toBeNull();
  });

  it('names the one running child', () => {
    const only = tool({ toolCallId: 'P' });
    expect(
      soleRunningSubagent({
        P: only,
        B: tool({ toolName: 'bash', status: 'done' }),
      }),
    ).toBe(only);
  });

  it('refuses to speak for one of two children', () => {
    // A rate on the bar carries no label, and a figure averaged across two models' clocks would
    // belong to neither.
    expect(
      soleRunningSubagent({
        P: tool({ toolCallId: 'P' }),
        Q: tool({ toolCallId: 'Q' }),
      }),
    ).toBeNull();
  });

  it('ignores a nested call: only the timeline has a bar to read', () => {
    expect(
      soleRunningSubagent({
        'P/1': tool({ toolCallId: 'P/1', parentToolCallId: 'P' }),
      }),
    ).toBeNull();
  });
});
