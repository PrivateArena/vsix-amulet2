import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage } from '../../../shared/protocol';

const sent: Array<[string, unknown]> = [];

vi.mock('../apis/actions', () => ({
  actions: {
    enhancePrompt: (requestId: number, level: number, text: string) =>
      sent.push(['enhancePrompt', { requestId, level, text }]),
    stopEnhance: (requestId: number) => sent.push(['stopEnhance', requestId]),
    copyText: (text: string) => sent.push(['copyText', text]),
  },
}));

/** The composer as a mounted draft the test controls; `api: null` models the unmounted one. */
const composerState: {
  draft: string;
  api: { setText: (t: string) => void; focus: () => void } | null;
} = { draft: 'fix the flaky test', api: null };
const setText = vi.fn();

vi.mock('./composer-store', () => ({
  composer: {
    draft: () => composerState.draft,
    setText: (t: string) => {
      composerState.api?.setText(t);
    },
    focus: () => {},
  },
  useComposerStore: { getState: () => ({ api: composerState.api }) },
}));

import { useEnhanceStore as useStore } from './enhance-store';

const progress = (
  requestId: number,
  event: { kind: string; [k: string]: unknown },
): Extract<HostMessage, { type: 'enhanceProgress' }> =>
  ({ type: 'enhanceProgress', requestId, event }) as Extract<
    HostMessage,
    { type: 'enhanceProgress' }
  >;

const resultMessage = (
  requestId: number,
  result: { ok: boolean; [k: string]: unknown },
): Extract<HostMessage, { type: 'enhanceResult' }> =>
  ({ type: 'enhanceResult', requestId, result }) as Extract<
    HostMessage,
    { type: 'enhanceResult' }
  >;

/** The id of the request the store last asked for, or fail. */
function lastRequestId(): number {
  const call = [...sent].reverse().find(([t]) => t === 'enhancePrompt');
  if (!call) throw new Error('no enhancePrompt was posted');
  return (call[1] as { requestId: number }).requestId;
}

describe('enhance store', () => {
  beforeEach(() => {
    useStore.setState({ run: null });
    sent.length = 0;
    composerState.draft = 'fix the flaky test';
    composerState.api = { setText, focus: () => {} };
    setText.mockClear();
  });

  it('a click starts one level and posts the draft that was there at the click', () => {
    useStore.getState().start(2);
    expect(sent).toEqual([
      ['enhancePrompt', { requestId: 1, level: 2, text: 'fix the flaky test' }],
    ]);
    const run = useStore.getState().run;
    expect(run).toMatchObject({ requestId: 1, level: 2, status: 'running' });
  });

  it('an empty draft never costs a model call', () => {
    composerState.draft = '   \n';
    useStore.getState().start(1);
    expect(sent).toEqual([]);
    expect(useStore.getState().run).toBeNull();
  });

  it('one dialog cannot hold two runs', () => {
    useStore.getState().start(1);
    useStore.getState().start(2);
    expect(sent.filter(([t]) => t === 'enhancePrompt')).toHaveLength(1);
  });

  it('folds activity in order: text rows open and close, tool rows upsert', () => {
    useStore.getState().start(2);
    const id = lastRequestId();
    useStore.getState().acceptProgress(progress(id, { kind: 'text-start' }));
    useStore
      .getState()
      .acceptProgress(progress(id, { kind: 'text-delta', delta: 'Let me' }));
    useStore
      .getState()
      .acceptProgress(progress(id, { kind: 'text-delta', delta: ' look' }));
    useStore.getState().acceptProgress(progress(id, { kind: 'text-end' }));
    useStore.getState().acceptProgress(
      progress(id, {
        kind: 'tool',
        callId: 'c1',
        name: 'read',
        target: 'src/a.ts',
        state: 'running',
      }),
    );
    useStore.getState().acceptProgress(
      progress(id, {
        kind: 'tool',
        callId: 'c1',
        name: 'read',
        target: '',
        state: 'done',
        durationMs: 12,
      }),
    );
    const items = useStore.getState().run?.items ?? [];
    expect(items).toHaveLength(2);
    expect(items[0]).toEqual({ kind: 'text', text: 'Let me look', done: true });
    expect(items[1]).toMatchObject({
      kind: 'tool',
      call: { callId: 'c1', target: 'src/a.ts', state: 'done', durationMs: 12 },
    });
  });

  it('drops answers for a request it no longer waits for', () => {
    useStore.getState().start(1);
    const id = lastRequestId();
    useStore
      .getState()
      .acceptProgress(progress(id + 7, { kind: 'text-delta', delta: 'stale' }));
    useStore
      .getState()
      .acceptResult(resultMessage(id + 7, { ok: true, text: 'stale' }));
    const run = useStore.getState().run;
    expect(run?.status).toBe('running');
    expect(run?.items).toHaveLength(0);
  });

  it('a settled answer keeps the raw text and flips the dialog to review', () => {
    useStore.getState().start(1);
    const id = lastRequestId();
    useStore
      .getState()
      .acceptResult(resultMessage(id, { ok: true, text: 'the rewrite' }));
    expect(useStore.getState().run).toMatchObject({
      status: 'done',
      result: { ok: true, text: 'the rewrite' },
    });
  });

  it('a cancelled run leaves nothing open', () => {
    useStore.getState().start(1);
    const id = lastRequestId();
    useStore.getState().stop();
    expect(sent).toContainEqual(['stopEnhance', id]);
    // A second Stop while the kill is on its way posts nothing more.
    useStore.getState().stop();
    expect(sent.filter(([t]) => t === 'stopEnhance')).toHaveLength(1);
    useStore
      .getState()
      .acceptResult(resultMessage(id, { ok: false, reason: 'cancelled' }));
    expect(useStore.getState().run).toBeNull();
  });

  it('a failure stays on screen as a sentence', () => {
    useStore.getState().start(1);
    const id = lastRequestId();
    useStore.getState().acceptResult(
      resultMessage(id, {
        ok: false,
        reason: 'exit',
        detail: 'provider exploded',
      }),
    );
    expect(useStore.getState().run).toMatchObject({ status: 'error' });
  });

  it('closing mid-run stops the child — a rewrite nobody will read must not keep costing tokens', () => {
    useStore.getState().start(1);
    const id = lastRequestId();
    useStore.getState().close();
    expect(sent).toContainEqual(['stopEnhance', id]);
    expect(useStore.getState().run).toBeNull();
  });

  it('Insert replaces the draft with the untouched text and lets go of the run', () => {
    useStore.getState().start(1);
    const id = lastRequestId();
    useStore
      .getState()
      .acceptResult(resultMessage(id, { ok: true, text: 'the rewrite' }));
    useStore.getState().insert();
    expect(setText).toHaveBeenCalledWith('the rewrite');
    expect(useStore.getState().run).toBeNull();
  });

  it('Insert into an unmounted composer keeps the dialog open instead of eating the rewrite', () => {
    useStore.getState().start(1);
    const id = lastRequestId();
    useStore
      .getState()
      .acceptResult(resultMessage(id, { ok: true, text: 'the rewrite' }));
    composerState.api = null;
    useStore.getState().insert();
    expect(useStore.getState().run?.status).toBe('done');
  });
});
