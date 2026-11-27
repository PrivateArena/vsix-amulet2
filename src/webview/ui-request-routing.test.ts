import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MODAL_UI_METHODS,
  type ExtensionUiRequest,
  type ExtensionUiResponse,
} from '../../shared/protocol';
import {
  ackUiRequest,
  answerUiRequest,
  armUiRequest,
  beginUiRequest,
  isModalUiMethod,
  isTrackingUiRequest,
  isUserVisibleUiMethod,
  pendingUiRequestCount,
  queueUiRequest,
  releaseUiRequest,
  UI_DIALOG_ACK_TIMEOUT_MS,
  UI_DIALOG_QUEUE_TIMEOUT_MS,
  type DialogDeps,
} from './ui-request-routing';

/** The queue a dialog belongs to, when the test does not care which one. */
const ONE_RUNTIME = '/repo';

/** Isolated assertion: the shared map is module state, so ids are torn down explicitly. */
const neverAnswered: DialogDeps = {
  queueKey: ONE_RUNTIME,
  fallbackToNative: async () => null as ExtensionUiResponse | null,
  respond: () => {},
  dismiss: () => {},
  log: () => {},
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Map cap in `ui-request-routing.ts`; the eviction test needs it too. */
const MAX_PENDING = 64;

const request = (id: string): ExtensionUiRequest => ({
  type: 'extension_ui_request',
  id,
  method: 'select',
  title: 'gate',
});

const response = (id: string): ExtensionUiResponse => ({
  type: 'extension_ui_response',
  id,
  value: 'allow',
});

/** A dialog whose native fallback resolves immediately, plus the call log. */
function harness(id: string) {
  const answered: ExtensionUiResponse[] = [];
  const dismissed: string[] = [];
  const logs: string[] = [];
  const deps = {
    queueKey: ONE_RUNTIME,
    // The real native fallback only *returns* the answer; responding is the caller's job, and that split
    // is what the assertions below count on.
    fallbackToNative: vi.fn(async (req: ExtensionUiRequest) => {
      const answer = {
        type: 'extension_ui_response' as const,
        id: req.id,
        value: 'native',
      };
      return answer;
    }),
    respond: (r: ExtensionUiResponse) => answered.push(r),
    dismiss: (dismissedId: string) => dismissed.push(dismissedId),
    log: (text: string) => logs.push(text),
  };
  beginUiRequest(request(id), deps);
  return {
    deps,
    answered,
    dismissed,
    logs,
    async settle() {
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

describe('isModalUiMethod', () => {
  it('matches exactly the methods that await an answer', () => {
    for (const method of MODAL_UI_METHODS) {
      expect(isModalUiMethod(method)).toBe(true);
    }
    for (const method of ['notify', 'setStatus', 'setTitle', 'setWidget']) {
      expect(isModalUiMethod(method)).toBe(false);
    }
  });
});

describe('isUserVisibleUiMethod', () => {
  it('counts a dialog or a toast as output the human sees', () => {
    for (const method of [...MODAL_UI_METHODS, 'notify']) {
      expect(isUserVisibleUiMethod(method)).toBe(true);
    }
  });

  it('does not count chrome the transcript never shows', () => {
    for (const method of [
      'setStatus',
      'setTitle',
      'setWidget',
      'set_editor_text',
      'setWorkingMessage',
    ]) {
      expect(isUserVisibleUiMethod(method)).toBe(false);
    }
  });
});

describe('beginUiRequest', () => {
  it('lets the first bridge own a request and rejects the rest', () => {
    const h = harness('dup-1');
    expect(beginUiRequest(request('dup-1'), h.deps)).toBe(false);
    expect(beginUiRequest(request('dup-1b'), h.deps)).toBe(true);
    releaseUiRequest('dup-1');
    releaseUiRequest('dup-1b');
  });

  it('frees the id once the answer went back to the runtime', () => {
    const h = harness('dup-2');
    expect(answerUiRequest('dup-2', response('dup-2'))).toBe(true);
    expect(h.answered).toHaveLength(1);
    // A fresh request with a recycled id is claimable again.
    expect(beginUiRequest(request('dup-2'), h.deps)).toBe(true);
    releaseUiRequest('dup-2');
  });

  it('tracks distinct request ids independently', () => {
    expect(beginUiRequest(request('a-1'), neverAnswered)).toBe(true);
    expect(beginUiRequest(request('b-1'), neverAnswered)).toBe(true);
    expect(beginUiRequest(request('a-1'), neverAnswered)).toBe(false);
    releaseUiRequest('a-1');
    releaseUiRequest('b-1');
  });
});

describe('answerUiRequest', () => {
  it('answers pi once, however many surfaces rendered the dialog', () => {
    const h = harness('race-1');
    armUiRequest('race-1', 2);
    expect(answerUiRequest('race-1', response('race-1'))).toBe(true);
    // The second surface that also showed it is dismissed, not double-answered.
    expect(answerUiRequest('race-1', response('race-1'))).toBe(false);
    expect(h.answered).toHaveLength(1);
    expect(h.dismissed).toEqual(['race-1']);
  });

  it('cancels the native fallback timer once a surface has answered', async () => {
    const h = harness('race-2');
    armUiRequest('race-2', 1);
    answerUiRequest('race-2', response('race-2'));
    vi.advanceTimersByTime(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).not.toHaveBeenCalled();
    expect(h.answered).toHaveLength(1);
  });

  it('ignores answers for requests it never owned', () => {
    const h = harness('unknown');
    releaseUiRequest('unknown');
    expect(answerUiRequest('unknown', response('unknown'))).toBe(false);
    expect(h.answered).toHaveLength(0);
  });
});

describe('ackUiRequest', () => {
  it('a visible surface painting the dialog cancels the native fallback', async () => {
    const h = harness('ack-visible');
    armUiRequest('ack-visible', 1);
    expect(ackUiRequest('ack-visible', true)).toBe(true);
    vi.advanceTimersByTime(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).not.toHaveBeenCalled();
    // A tracked dialog outlives its test in a module-level map, and the queue rules read that map's order:
    // leaking one here would silently become the front of every later queue.
    releaseUiRequest('ack-visible');
  });

  it('a hidden surface is not proof: the native dialog still takes over', async () => {
    const h = harness('ack-hidden');
    armUiRequest('ack-hidden', 1);
    ackUiRequest('ack-hidden', false);
    vi.advanceTimersByTime(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    expect(h.dismissed).toEqual(['ack-hidden']);
    expect(h.answered.map((r) => r.value)).toEqual(['native']);
  });

  it('drops acks for answered or unknown requests', () => {
    const h = harness('ack-gone');
    armUiRequest('ack-gone', 1);
    expect(answerUiRequest('ack-gone', response('ack-gone'))).toBe(true);
    expect(ackUiRequest('ack-gone', true)).toBe(false);
    expect(ackUiRequest('never-asked', true)).toBe(false);
    expect(h.dismissed).toEqual(['ack-gone']);
  });
});

/**
 * Two dialogs of one runtime: the front one is painted and proved, the second was accepted by a surface
 * that is still showing the first, so all it can prove is its place in the queue.
 */
function queueHarness(
  head = 'q-head',
  tail = 'q-tail',
  queueKey = ONE_RUNTIME,
) {
  const h = harness(head);
  beginUiRequest(request(tail), { ...h.deps, queueKey });
  armUiRequest(head, 1);
  ackUiRequest(head, true);
  armUiRequest(tail, 1);
  expect(queueUiRequest(tail)).toBe(true);
  return h;
}

describe('queueUiRequest', () => {
  it('keeps a queued dialog out of VS Code while the one in front is unanswered', async () => {
    const h = queueHarness();
    // Everything but the queue ceiling: the human is allowed as long as that to answer the first question.
    await vi.advanceTimersByTimeAsync(UI_DIALOG_QUEUE_TIMEOUT_MS - 1);
    await h.settle();
    expect(h.deps.fallbackToNative).not.toHaveBeenCalled();
    releaseUiRequest('q-head');
    releaseUiRequest('q-tail');
  });

  it('asks VS Code anyway when a queue never advances', async () => {
    const h = queueHarness();
    // The surface that claimed it is queueing it can lose the ability to honour that (its view was hidden,
    // its runtime swapped), and nothing else will ever promote the dialog. A backstop, not a race.
    await vi.advanceTimersByTimeAsync(UI_DIALOG_QUEUE_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    expect(h.logs.join(' ')).toContain('still waiting behind another dialog');
    releaseUiRequest('q-head');
  });

  it('restarts the watchdog for the queued dialog when the front one is answered', async () => {
    const h = queueHarness();
    expect(answerUiRequest('q-head', response('q-head'))).toBe(true);
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    expect(h.logs.join(' ')).toContain(
      'after the dialog in front of it was answered',
    );
    expect(h.dismissed).toEqual(['q-head', 'q-tail']);
    // The head's own answer went out first, and only the tail was taken over natively.
    expect(h.answered.map((r) => r.value)).toEqual(['allow', 'native']);
  });

  it('promotes the queue when the front dialog goes native instead of being answered', async () => {
    const h = harness('q-nat-head');
    beginUiRequest(request('q-nat-tail'), h.deps);
    // A head no surface proved goes to VS Code, and its retirement is what starts the tail's clock.
    armUiRequest('q-nat-head', 1);
    armUiRequest('q-nat-tail', 1);
    expect(queueUiRequest('q-nat-tail')).toBe(true);
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    // The tail's grace period started when the front dialog retired, so it needs one of its own.
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(2);
    expect(h.logs.join(' ')).toContain('still not painted');
    releaseUiRequest('q-nat-tail');
  });

  it('never takes over a queued dialog that paints as soon as its turn comes', async () => {
    const h = queueHarness();
    answerUiRequest('q-head', response('q-head'));
    // The surface that was holding the tail renders it the moment the head is gone, and proves it.
    expect(ackUiRequest('q-tail', true)).toBe(true);
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).not.toHaveBeenCalled();
    expect(h.dismissed).toEqual(['q-head']);
    releaseUiRequest('q-tail');
  });

  it('promotes only the next dialog of the queue, never the whole tail', async () => {
    const h = harness('t-head');
    beginUiRequest(request('t-second'), h.deps);
    beginUiRequest(request('t-third'), h.deps);
    for (const id of ['t-head', 't-second', 't-third']) armUiRequest(id, 1);
    ackUiRequest('t-head', true);
    expect(queueUiRequest('t-second')).toBe(true);
    expect(queueUiRequest('t-third')).toBe(true);
    // The head is answered, so the second is due on the screen and proves it …
    expect(answerUiRequest('t-head', response('t-head'))).toBe(true);
    expect(ackUiRequest('t-second', true)).toBe(true);
    // … and the third, still behind a painted dialog, must not have been handed a paint watchdog by the
    // head's retirement — that clock belongs to the dialog a surface can actually be rendering.
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).not.toHaveBeenCalled();
    // Answer the second, and only now does the third's own grace period start.
    expect(answerUiRequest('t-second', response('t-second'))).toBe(true);
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    expect(h.logs.join(' ')).toContain(
      'after the dialog in front of it was answered',
    );
    expect(h.dismissed).toEqual(['t-head', 't-second', 't-third']);
  });

  it("restarts only the queue of the runtime that answered, not another folder's", async () => {
    const h = harness('k-head-a');
    beginUiRequest(request('k-tail-a'), h.deps);
    beginUiRequest(request('k-head-b'), { ...h.deps, queueKey: '/other' });
    beginUiRequest(request('k-tail-b'), { ...h.deps, queueKey: '/other' });
    for (const id of ['k-head-a', 'k-tail-a', 'k-head-b', 'k-tail-b']) {
      armUiRequest(id, 1);
    }
    ackUiRequest('k-head-a', true);
    ackUiRequest('k-head-b', true);
    expect(queueUiRequest('k-tail-a')).toBe(true);
    expect(queueUiRequest('k-tail-b')).toBe(true);
    answerUiRequest('k-head-a', response('k-head-a'));
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    // Only the folder that answered promotes its own waiting question …
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    expect(h.answered.map((r) => r.value)).toEqual(['allow', 'native']);
    // … and the other one is still holding its question back, unprompted.
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS * 4);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    expect(isTrackingUiRequest('k-tail-b')).toBe(true);
    for (const id of ['k-head-a', 'k-tail-a', 'k-head-b', 'k-tail-b']) {
      releaseUiRequest(id);
    }
  });

  it('a late queue report cannot take a promoted dialog off the paint watchdog', async () => {
    const h = queueHarness();
    // The front dialog is answered, so the tail is due on the screen and owns the short clock now.
    expect(answerUiRequest('q-head', response('q-head'))).toBe(true);
    // A webview that has not re-rendered yet still believes it is queueing that very dialog.
    expect(queueUiRequest('q-tail')).toBe(false);
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    // It is asked of VS Code on the paint clock, not five minutes later.
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
  });

  it('a repeated queue report does not push the ceiling back', async () => {
    const h = queueHarness();
    // Surfaces re-announce their queue every time it changes; the deadline stays where the first report put
    // it, or a busy transcript would keep a forgotten question postponed forever.
    await vi.advanceTimersByTimeAsync(UI_DIALOG_QUEUE_TIMEOUT_MS - 10);
    expect(queueUiRequest('q-tail')).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    releaseUiRequest('q-head');
  });

  it('never promotes past a dialog a surface has put on screen', async () => {
    const answered: ExtensionUiResponse[] = [];
    const dismissed: string[] = [];
    let resolveNative!: (r: ExtensionUiResponse | null) => void;
    const deps: DialogDeps = {
      queueKey: ONE_RUNTIME,
      // VS Code's dialog stays open until the test answers it: a surface is dismissed from the head
      // *before* the head retires, which is the window the promotion rule has to survive.
      fallbackToNative: () => new Promise((r) => (resolveNative = r)),
      respond: (r) => answered.push(r),
      dismiss: (id) => dismissed.push(id),
      log: () => {},
    };
    for (const id of ['p-head', 'p-second', 'p-third']) {
      beginUiRequest(request(id), deps);
    }
    for (const id of ['p-head', 'p-second', 'p-third']) armUiRequest(id, 1);
    expect(queueUiRequest('p-second')).toBe(true);
    expect(queueUiRequest('p-third')).toBe(true);
    // Nobody paints the head, so VS Code takes it …
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    expect(dismissed).toEqual(['p-head']);
    // … which is exactly when the surface moves the second dialog on screen and proves it.
    expect(ackUiRequest('p-second', true)).toBe(true);
    // The human answers VS Code's dialog, and the head retires *after* that paint proof.
    resolveNative(response('p-head'));
    await Promise.resolve();
    await Promise.resolve();
    expect(answered).toHaveLength(1);
    // The third is behind a dialog that is on screen, so nothing may start its clock yet.
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS * 4);
    expect(dismissed).toEqual(['p-head']);
    // Answer the one on screen, and now the third gets its turn.
    expect(answerUiRequest('p-second', response('p-second'))).toBe(true);
    expect(dismissed).toEqual(['p-head', 'p-second']);
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    expect(dismissed).toEqual(['p-head', 'p-second', 'p-third']);
    releaseUiRequest('p-third');
  });

  it('refuses to call a painted dialog queued, or an unknown one', () => {
    harness('q-painted');
    armUiRequest('q-painted', 1);
    ackUiRequest('q-painted', true);
    expect(queueUiRequest('q-painted')).toBe(false);
    expect(queueUiRequest('q-never-asked')).toBe(false);
    releaseUiRequest('q-painted');
  });

  it('does not push the rest of the queue for a dialog answered behind the scenes', async () => {
    const h = queueHarness('q-mid-head', 'q-mid-first');
    beginUiRequest(request('q-mid-second'), h.deps);
    armUiRequest('q-mid-second', 1);
    expect(queueUiRequest('q-mid-second')).toBe(true);
    // A surface closing answers the dialog waiting in the middle of the queue. The front one is still on
    // screen, so nobody's turn has come up and the third question must stay held back.
    expect(answerUiRequest('q-mid-first', response('q-mid-first'))).toBe(true);
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS * 3);
    await h.settle();
    expect(h.deps.fallbackToNative).not.toHaveBeenCalled();
    expect(isTrackingUiRequest('q-mid-second')).toBe(true);
    releaseUiRequest('q-mid-head');
    releaseUiRequest('q-mid-second');
  });
});

describe('native fallback', () => {
  it('hands the question to VS Code straight away when no surface accepts it', async () => {
    const h = harness('zero-surfaces');
    armUiRequest('zero-surfaces', 0);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    expect(h.answered.map((r) => r.value)).toEqual(['native']);
  });

  it('takes over when a webview never proves it painted the dialog', async () => {
    const h = harness('dropped-post');
    armUiRequest('dropped-post', 1);
    vi.advanceTimersByTime(UI_DIALOG_ACK_TIMEOUT_MS + 10);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    expect(h.logs.some((l) => l.includes('nobody painted it'))).toBe(true);
  });

  it('a webview answer arriving during the native dialog is dropped', async () => {
    let resolveNative!: (r: ExtensionUiResponse | null) => void;
    const answered: ExtensionUiResponse[] = [];
    const deps = {
      queueKey: ONE_RUNTIME,
      fallbackToNative: () =>
        new Promise<ExtensionUiResponse | null>((r) => (resolveNative = r)),
      respond: (r: ExtensionUiResponse) => answered.push(r),
      dismiss: () => {},
      log: () => {},
    };
    const r = request('late');
    beginUiRequest(r, deps);
    armUiRequest('late', 0);
    resolveNative({
      type: 'extension_ui_response',
      id: 'late',
      value: 'native',
    });
    await Promise.resolve();
    expect(answerUiRequest('late', response('late'))).toBe(false);
    expect(answered).toHaveLength(1);
  });

  it('cancels the question when the native dialog itself fails', async () => {
    const answered: ExtensionUiResponse[] = [];
    const deps = {
      queueKey: ONE_RUNTIME,
      fallbackToNative: async () => {
        throw new Error('no window');
      },
      respond: (r: ExtensionUiResponse) => answered.push(r),
      dismiss: () => {},
      log: () => {},
    };
    beginUiRequest(request('boom'), deps);
    armUiRequest('boom', 0);
    await Promise.resolve();
    await Promise.resolve();
    expect(answered).toEqual([
      { type: 'extension_ui_response', id: 'boom', cancelled: true },
    ]);
  });
});

describe('housekeeping', () => {
  it('evicts the oldest request past the cap, answering it so pi is not left parked', async () => {
    // One short of the cap, because the harness already holds one entry: the 65th claim is what evicts.
    const ids = Array.from({ length: MAX_PENDING - 1 }, (_, i) => `cap-${i}`);
    const h = harness('cap-first');
    for (const id of ids) beginUiRequest(request(id), h.deps);
    expect(pendingUiRequestCount()).toBe(MAX_PENDING);
    // The 65th claim evicts `cap-first` and hands it to the native dialog instead of hanging.
    expect(beginUiRequest(request('cap-new'), h.deps)).toBe(true);
    await h.settle();
    expect(h.deps.fallbackToNative).toHaveBeenCalledTimes(1);
    expect(h.dismissed).toEqual(['cap-first']);
    expect(h.answered).toHaveLength(1);
    expect(beginUiRequest(request('cap-new'), h.deps)).toBe(false);
    expect(isTrackingUiRequest('cap-new')).toBe(true);
    expect(isTrackingUiRequest('cap-first')).toBe(false);
    // The evicted id is free again, so a recycled request id stays trackable.
    expect(beginUiRequest(request('cap-first'), h.deps)).toBe(true);
    for (const id of [...ids, 'cap-new', 'cap-first']) releaseUiRequest(id);
    expect(pendingUiRequestCount()).toBe(0);
  });

  it('evicts a dialog nobody painted before one a surface is showing', async () => {
    const h = harness('ev-head');
    armUiRequest('ev-head', 1);
    // On screen: forgetting this id would lose the human's answer for good, because the request would no
    // longer be tracked when the click arrives.
    ackUiRequest('ev-head', true);
    const ids = ['ev-head', 'ev-waiting'];
    beginUiRequest(request('ev-waiting'), h.deps);
    while (pendingUiRequestCount() < MAX_PENDING) {
      const id = `ev-fill-${ids.length}`;
      ids.push(id);
      beginUiRequest(request(id), h.deps);
    }
    expect(beginUiRequest(request('ev-new'), h.deps)).toBe(true);
    await h.settle();
    // The queue's own backstop makes this cap reachable, so the victim is the oldest dialog nobody painted
    // rather than the oldest request in the map.
    expect(h.dismissed).toEqual(['ev-waiting']);
    expect(isTrackingUiRequest('ev-head')).toBe(true);
    for (const id of [...ids, 'ev-new']) releaseUiRequest(id);
    expect(pendingUiRequestCount()).toBe(0);
  });
});

describe('attention hooks', () => {
  /** A claim with the callback `src/notify` hangs off the end of a dialog's life. */
  function attentionHarness(
    native: () => Promise<ExtensionUiResponse | null> = async () => null,
  ) {
    const settled: string[] = [];
    const deps: DialogDeps = {
      queueKey: ONE_RUNTIME,
      fallbackToNative: native,
      respond: () => {},
      dismiss: () => {},
      log: () => {},
      onSettled: (req) => settled.push(req.id),
    };
    return { deps, settled };
  }

  it('does not retire an alert for a claim that was still being routed', () => {
    const h = attentionHarness();
    expect(beginUiRequest(request('at-claim'), h.deps)).toBe(true);
    // A losing bridge cannot settle the winner's alert by trying to claim the same id.
    expect(beginUiRequest(request('at-claim'), h.deps)).toBe(false);
    expect(h.settled).toEqual([]);
    releaseUiRequest('at-claim');
  });

  it('retires the alert with the answer, never twice', () => {
    const h = attentionHarness();
    beginUiRequest(request('at-answer'), h.deps);
    expect(answerUiRequest('at-answer', response('at-answer'))).toBe(true);
    expect(answerUiRequest('at-answer', response('at-answer'))).toBe(false);
    expect(h.settled).toEqual(['at-answer']);
  });

  it('retires the alert when VS Code answered the dialog natively', async () => {
    const h = attentionHarness(async () => response('at-native'));
    beginUiRequest(request('at-native'), h.deps);
    // No surface painted it, so the question goes straight to the native dialog.
    armUiRequest('at-native', 0);
    await Promise.resolve();
    await Promise.resolve();
    expect(h.settled).toEqual(['at-native']);
  });

  it('retires the alert when the watchdog hands a never-painted dialog to VS Code', async () => {
    vi.useFakeTimers();
    const h = attentionHarness(async () => response('at-watchdog'));
    beginUiRequest(request('at-watchdog'), h.deps);
    // A surface accepted the request but never proved it painted the dialog.
    armUiRequest('at-watchdog', 1);
    await vi.advanceTimersByTimeAsync(UI_DIALOG_ACK_TIMEOUT_MS + 1);
    expect(h.settled).toEqual(['at-watchdog']);
  });

  it('retires the alert for an evicted dialog nobody had painted yet', async () => {
    const h = attentionHarness(async () => response('at-evicted'));
    const ids: string[] = [];
    for (let i = 0; i < MAX_PENDING; i++) {
      const id = `at-queue-${i}`;
      ids.push(id);
      beginUiRequest(request(id), h.deps);
    }
    // The oldest question was never painted, so eviction hands it to the native dialog and it settles there.
    expect(beginUiRequest(request('at-cap'), h.deps)).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(h.settled).toEqual(['at-queue-0']);
    for (const id of [...ids.slice(1), 'at-cap']) releaseUiRequest(id);
  });

  it('retires the alert when the native dialog itself failed', async () => {
    const h = attentionHarness(async () => {
      throw new Error('no window to ask');
    });
    beginUiRequest(request('at-throw'), h.deps);
    armUiRequest('at-throw', 0);
    await Promise.resolve();
    await Promise.resolve();
    expect(h.settled).toEqual(['at-throw']);
  });

  it('retires the alert even when a surface cannot be told about the answer', () => {
    // A webview that is already gone throws on `postMessage`; pi still got its answer, and the alert that
    // is no longer true still has to come down.
    const settled: string[] = [];
    const logs: string[] = [];
    const deps: DialogDeps = {
      queueKey: ONE_RUNTIME,
      fallbackToNative: async () => null,
      respond: () => {},
      dismiss: () => {
        throw new Error('webview is gone');
      },
      log: (text) => logs.push(text),
      onSettled: (req) => settled.push(req.id),
    };
    beginUiRequest(request('at-broken'), deps);
    expect(answerUiRequest('at-broken', response('at-broken'))).toBe(true);
    expect(settled).toEqual(['at-broken']);
    expect(logs.join(' ')).toContain('dismiss failed');
  });

  it('does not let a broken alert hook answer pi twice', () => {
    const responses: ExtensionUiResponse[] = [];
    const logs: string[] = [];
    const deps: DialogDeps = {
      queueKey: ONE_RUNTIME,
      fallbackToNative: async () => null,
      respond: (r) => responses.push(r),
      dismiss: () => {},
      log: (text) => logs.push(text),
      onSettled: () => {
        throw new Error('notify is broken');
      },
    };
    beginUiRequest(request('at-hook'), deps);
    expect(answerUiRequest('at-hook', response('at-hook'))).toBe(true);
    expect(responses).toHaveLength(1);
    expect(logs.join(' ')).toContain('settle hook failed');
  });

  it('leaves the alert up for an evicted dialog a surface had already painted', () => {
    const h = attentionHarness();
    const ids: string[] = [];
    for (let i = 0; i < MAX_PENDING; i++) {
      const id = `at-evict-${i}`;
      ids.push(id);
      beginUiRequest(request(id), h.deps);
      armUiRequest(id, 1);
      // Painted, so eviction has to leave it (and its alert) alone.
      ackUiRequest(id, true);
    }
    // Evicting a dialog a surface already painted leaves it on screen, so its alert stays up too.
    expect(beginUiRequest(request('at-cap'), h.deps)).toBe(true);
    expect(h.settled).toEqual([]);
    for (const id of [...ids, 'at-cap']) releaseUiRequest(id);
    expect(pendingUiRequestCount()).toBe(0);
  });
});
