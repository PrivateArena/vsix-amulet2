import { create } from 'zustand';
import {
  type EnhanceEvent,
  type EnhanceLevel,
  type EnhanceResult,
} from '../../../shared/enhance';
import type { HostMessage } from '../../../shared/protocol';
import { actions } from '../apis/actions';
import { composer, useComposerStore } from './composer-store';

/** One tool call the enhancer child made, as the dialog shows it. */
export interface EnhanceToolRow {
  callId: string;
  name: string;
  target: string;
  state: 'running' | 'done' | 'error';
  /** Only on a settled row; the dialog says "3 s" and nothing while it runs. */
  durationMs?: number;
}

/** One chronological line of the dialog's activity: a call, or a message being written. */
export type EnhanceItem =
  | { kind: 'text'; text: string; done: boolean }
  | { kind: 'tool'; call: EnhanceToolRow };

export type EnhanceStatus = 'running' | 'done' | 'error';

/** One enhancement request this surface owns, from the click to the answer. */
export interface EnhanceRun {
  requestId: number;
  level: EnhanceLevel;
  startedAt: number;
  status: EnhanceStatus;
  /** True once Stop was pressed and the kill is on its way. */
  stopping: boolean;
  items: EnhanceItem[];
  result: EnhanceResult | null;
}

interface EnhanceStoreState {
  run: EnhanceRun | null;
  /** Kick off one level on the current draft; a no-op with an empty draft or a run already going. */
  start: (level: EnhanceLevel) => void;
  acceptProgress: (
    message: Extract<HostMessage, { type: 'enhanceProgress' }>,
  ) => void;
  acceptResult: (
    message: Extract<HostMessage, { type: 'enhanceResult' }>,
  ) => void;
  /** The dialog's Stop: kill the child; the answer closes the dialog as good as any other. */
  stop: () => void;
  /** Closing mid-run stops the child — a rewrite nobody will read must not keep costing tokens. */
  close: () => void;
  /** Replace the draft with the rewrite. The only thing this dialog writes back. */
  insert: () => void;
}

/** Ids only ever compare to themselves, so a monotonic counter is enough (prompt-dialog's rule). */
let requestSeq = 0;

/** Fold one condensed event into the activity list; never reorders, always returns a new list. */
function foldItem(items: EnhanceItem[], event: EnhanceEvent): EnhanceItem[] {
  switch (event.kind) {
    case 'text-start':
      return [...items, { kind: 'text', text: '', done: false }];
    case 'text-delta': {
      const last = items[items.length - 1];
      if (last && last.kind === 'text' && !last.done) {
        const next = [...items];
        next[next.length - 1] = { ...last, text: last.text + event.delta };
        return next;
      }
      // A delta with no open row (a runtime that skipped `text_start`): open one here.
      return [...items, { kind: 'text', text: event.delta, done: false }];
    }
    case 'text-end': {
      const last = items[items.length - 1];
      if (!last || last.kind !== 'text' || last.done) return items;
      const next = [...items];
      next[next.length - 1] = { ...last, done: true };
      return next;
    }
    case 'tool': {
      const index = items.findIndex(
        (it) => it.kind === 'tool' && it.call.callId === event.callId,
      );
      if (index === -1) {
        return [
          ...items,
          {
            kind: 'tool',
            call: {
              callId: event.callId,
              name: event.name,
              target: event.target,
              state: event.state,
              durationMs: event.durationMs,
            },
          },
        ];
      }
      const prev = (items[index] as Extract<EnhanceItem, { kind: 'tool' }>)
        .call;
      const next = [...items];
      next[index] = {
        kind: 'tool',
        call: {
          ...prev,
          // The settled event carries no target; keep the one the start event named.
          target: event.target || prev.target,
          state: event.state,
          durationMs: event.durationMs ?? prev.durationMs,
        },
      };
      return next;
    }
    default:
      return items;
  }
}

export const useEnhanceStore = create<EnhanceStoreState>((set, get) => ({
  run: null,

  start: (level) => {
    // One rewrite at a time per surface: the dialog is the only place the answer can land, and
    // two children answering into one dialog is the commit feature's stacked-subjects bug again.
    if (get().run?.status === 'running') return;
    const draft = composer.draft();
    if (!draft.trim()) return;
    const requestId = ++requestSeq;
    set({
      run: {
        requestId,
        level,
        startedAt: Date.now(),
        status: 'running',
        stopping: false,
        items: [],
        result: null,
      },
    });
    actions.enhancePrompt(requestId, level, draft);
  },

  acceptProgress: (message) => {
    const { run } = get();
    // An answer to a run this dialog no longer waits for belongs to a closed dialog: drop it.
    if (!run || run.requestId !== message.requestId || run.status !== 'running')
      return;
    set({ run: { ...run, items: foldItem(run.items, message.event) } });
  },

  acceptResult: (message) => {
    const { run } = get();
    if (!run || run.requestId !== message.requestId) return;
    const result = message.result;
    if (result.ok) {
      set({ run: { ...run, status: 'done', result, stopping: false } });
      return;
    }
    if (result.reason === 'cancelled') {
      // Stop did its job: the dialog closes rather than showing an outcome nobody asked to see.
      set({ run: null });
      return;
    }
    set({ run: { ...run, status: 'error', result, stopping: false } });
  },

  stop: () => {
    const { run } = get();
    if (!run || run.status !== 'running' || run.stopping) return;
    actions.stopEnhance(run.requestId);
    set({ run: { ...run, stopping: true } });
  },

  close: () => {
    const { run } = get();
    if (run?.status === 'running') actions.stopEnhance(run.requestId);
    set({ run: null });
  },

  insert: () => {
    const { run } = get();
    if (!run || run.status !== 'done' || !run.result?.ok) return;
    if (useComposerStore.getState().api === null) {
      // The draft is gone (a restart, a crash recovery): closing here would silently eat the
      // rewrite, so the dialog stays and the human retries once the composer is back.
      return;
    }
    composer.setText(run.result.text);
    composer.focus();
    set({ run: null });
  },
}));

/** Module-level facade, so the toolbar select acts without subscribing to the store. */
export const enhance = {
  start: (level: EnhanceLevel): void => useEnhanceStore.getState().start(level),
};
