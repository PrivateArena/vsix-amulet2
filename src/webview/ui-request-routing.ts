/**
 * The lifecycle of one `extension_ui_request` that needs an answer.
 *
 * Every live {@link ChatBridge} subscribes to the same runtime, so pi's dialog reaches every surface and
 * pi resolves the pending question on the *first* response. Three invariants follow, and all live here so
 * no bridge can get them wrong on its own:
 *
 * 1. **Exactly one answer per id.** `beginUiRequest` elects the orchestrator for a request, and
 *    `answerUiRequest` only lets one response through — from a webview, from a second surface that also
 *    rendered it, from a surface that closed mid-dialog, or from the native fallback. A double answer would
 *    resolve a *later* pi question with the first dialog's id.
 * 2. **The human always sees something.** The requesting surface shows the dialog on all surfaces, then
 *    waits for one of them to prove (by measuring its own layout — `extensionUiShown`) that it really
 *    painted it. Nothing proving that within {@link UI_DIALOG_ACK_TIMEOUT_MS} — no surface at all, only
 *    hidden ones, or a webview whose messages are being dropped — hands the question to VS Code's native
 *    dialog instead of parking the tool call forever.
 * 3. **A dialog behind another one is waiting, not missing.** A surface renders one dialog at a time, so the
 *    second question of a busy run can never prove a paint while the first is still up — and taking it over
 *    natively at that moment would pop VS Code's palette-style dialog over Amulet's own. A surface therefore
 *    proves the *queue* too ({@link queueUiRequest}), which trades its short watchdog for the long
 *    {@link UI_DIALOG_QUEUE_TIMEOUT_MS} ceiling; when the dialog in front retires, only the next one in line
 *    gets a fresh grace period to paint ({@link promoteFrontDialog}).
 */

import {
  MODAL_UI_METHODS,
  type ExtensionUiRequest,
  type ExtensionUiResponse,
} from '../../shared/protocol';

const MODAL_METHOD_SET: ReadonlySet<string> = new Set(MODAL_UI_METHODS);

/** Grace period for a surface to report that it painted the dialog. */
export const UI_DIALOG_ACK_TIMEOUT_MS = 1_500;

/**
 * How long a dialog may wait in a surface's queue before VS Code is asked anyway.
 *
 * A dialog behind another one is *not* lost — the human simply cannot answer it yet — so the short paint
 * watchdog would be wrong. But "behind another one" is a claim a surface makes about itself, and a surface
 * can stop being able to honour it: its view gets hidden (the webview content is thrown away, the host is
 * never told), its runtime is swapped, its front dialog is the one an extension times out on its own. That
 * must not turn into a question nobody is ever asked again, so the suspension has a ceiling, and the ceiling
 * is deliberately an order of magnitude above the human-scale delay of answering the dialog in front — long
 * enough that a normal answer never reaches it, short enough that a lost queue still surfaces.
 */
export const UI_DIALOG_QUEUE_TIMEOUT_MS = 5 * 60_000;

/** Bound on tracked requests, so an abandoned id can't grow the map. */
const MAX_PENDING = 64;

/** What the owning bridge provides so this module stays free of `vscode` and runtime types. */
export interface DialogDeps {
  /**
   * What identifies the queue this request belongs to — the runtime that asked (`cwd`). A webview renders
   * one dialog at a time, so a second request is *behind* the first: the key is what keeps one runtime's
   * answered dialog from restarting the watchdog of another runtime's queued one.
   */
  queueKey: string;
  /** Ask VS Code (QuickPick / modal message) — the fallback when no webview showed the dialog. */
  fallbackToNative(
    request: ExtensionUiRequest,
  ): Promise<ExtensionUiResponse | null>;
  /** Hand the answer back to the child process that asked. */
  respond(response: ExtensionUiResponse): void;
  /** Tell all surfaces to drop this dialog (another surface or VS Code answered it). */
  dismiss(id: string): void;
  log(text: string): void;
  /**
   * The request stopped being pending: answered here, or handed to the native dialog and answered there.
   * Optional, called at most once per request — the same guarantee {@link answerUiRequest} gives pi — and
   * never allowed to throw, because an alert that fails to retire itself must not cost pi its answer.
   */
  onSettled?(request: ExtensionUiRequest): void;
}

interface PendingDialog {
  request: ExtensionUiRequest;
  deps: DialogDeps;
  /** Surfaces the request was posted to, for the fallback log line. */
  surfaces: number;
  /** A surface proved it painted the dialog on screen — no native dialog needed. */
  acked: boolean;
  /** The single answer slot is taken, so any later answer is dropped. */
  answered: boolean;
  /**
   * A surface proved it holds this dialog behind the one it is painting, so its watchdog is suspended — see
   * {@link queueUiRequest}. Cleared when the dialog in front retires and the grace period starts again.
   */
  queued: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, PendingDialog>();

/** True when `method` blocks the tool call until it is answered. */
export function isModalUiMethod(method: string): boolean {
  return MODAL_METHOD_SET.has(method);
}

/** The one fire-and-forget method that puts text in front of the human. */
const TOAST_UI_METHODS: ReadonlySet<string> = new Set(['notify']);

/**
 * True when this method shows the human something: a dialog in the chat, or a toast.
 *
 * `setStatus` / `setWidget` / `setTitle` / `set_editor_text` are chrome — a footer line or a
 * widget Amulet does not render — so a command whose only output is one of those has still left
 * the transcript silent, which is what {@link isUserVisibleUiMethod} is asked to tell apart.
 */
export function isUserVisibleUiMethod(method: string): boolean {
  return isModalUiMethod(method) || TOAST_UI_METHODS.has(method);
}

/** True while this module is still tracking `id` (diagnostics and tests). */
export function isTrackingUiRequest(id: string): boolean {
  return pending.has(id);
}

/** Claim `id` as its orchestrator; false when another bridge already owns it. */
export function beginUiRequest(
  request: ExtensionUiRequest,
  deps: DialogDeps,
): boolean {
  if (pending.has(request.id)) return false;
  while (pending.size >= MAX_PENDING) evictOldest();
  pending.set(request.id, {
    request,
    deps,
    surfaces: 0,
    acked: false,
    answered: false,
    queued: false,
  });
  return true;
}

/**
 * Start watching a claimed request. `shown` is how many surfaces accepted it; zero means there is nobody
 * to ask, so VS Code answers straight away. A request some surface already proved it is queueing keeps its
 * suspension — {@link queueUiRequest} owns that clock until the dialog in front retires.
 */
export function armUiRequest(id: string, shown: number): void {
  const entry = pending.get(id);
  if (!entry || entry.answered) return;
  entry.surfaces = shown;
  if (shown === 0) {
    start(runNativeFallback(id, 'no live surface'));
    return;
  }
  // A dialog some surface proved it is queueing is not up for the paint watchdog: its clock belongs to
  // {@link watchQueue} until the dialog in front of it retires.
  if (entry.queued) return;
  watchPaint(id, entry, `nobody painted it in ${UI_DIALOG_ACK_TIMEOUT_MS}ms`);
}

/** Give `entry` one grace period to prove it painted the dialog, then hand the question to VS Code. */
function watchPaint(id: string, entry: PendingDialog, reason: string): void {
  clearWatchdog(entry);
  entry.timer = setTimeout(
    () => start(runNativeFallback(id, reason)),
    UI_DIALOG_ACK_TIMEOUT_MS,
  );
}

/**
 * Give `entry` the long ceiling a queued dialog is allowed, then hand the question to VS Code anyway.
 *
 * This is the backstop for the case the queue rule cannot see: the surface that promised to show the dialog
 * later loses the ability to, so nothing ever promotes it again. Waiting behind a real question is fine;
 * waiting behind a ghost is not.
 */
function watchQueue(id: string, entry: PendingDialog): void {
  clearWatchdog(entry);
  entry.timer = setTimeout(
    () =>
      start(
        runNativeFallback(
          id,
          `still waiting behind another dialog after ${UI_DIALOG_QUEUE_TIMEOUT_MS}ms`,
        ),
      ),
    UI_DIALOG_QUEUE_TIMEOUT_MS,
  );
}

/**
 * Record one surface's proof that it painted the dialog. Only a `visible` ack (non-zero layout, document
 * not hidden) settles the decision — a hidden webview still runs its scripts and would otherwise suppress
 * the native dialog while nobody is looking at it.
 */
export function ackUiRequest(id: string, visible: boolean): boolean {
  const entry = pending.get(id);
  if (!entry || entry.answered) return false;
  if (!visible) return true;
  entry.acked = true;
  // A dialog that is on screen is not a dialog waiting for its turn, whatever a surface said a moment
  // earlier: the queue claim is superseded by the stronger proof, and letting it stand would make a later
  // retirement promote the wrong dialog.
  entry.queued = false;
  clearWatchdog(entry);
  return true;
}

/**
 * Record one surface's proof that it holds this dialog in its queue, behind the dialog it is painting.
 *
 * A webview shows one question at a time, so a queued dialog cannot paint and would time out into VS Code's
 * native dialog while the human is still answering the one in front — the inconsistency this removes. It gets
 * the long ceiling instead: {@link promoteFrontDialog} hands it the real paint watchdog the moment the
 * dialog in front of it retires, and a queue that never advances at all (a hidden view, a swapped runtime) is
 * still asked of VS Code once {@link UI_DIALOG_QUEUE_TIMEOUT_MS} is up.
 *
 * False when the request is unknown, already answered, or already proved a paint (the proof of paint is the
 * stronger signal) — and when it is the **front** of its runtime's queue. That last refusal is what makes the
 * ceiling mean something: the front dialog is the one a surface is about to show, so its clock is the paint
 * watchdog, and a late report from a webview that has not re-rendered yet must not hand it five more minutes.
 *
 * A repeat report for an already-queued dialog changes nothing and re-arms nothing: surfaces re-announce their
 * queue whenever it changes, and the ceiling has to be a deadline rather than a rolling promise.
 */
export function queueUiRequest(id: string): boolean {
  const entry = pending.get(id);
  if (!entry || entry.answered || entry.acked) return false;
  if (entry.queued) return true;
  if (frontDialogOf(entry.deps.queueKey) === id) return false;
  entry.queued = true;
  watchQueue(id, entry);
  return true;
}

/**
 * Deliver the one answer pi gets for `id`. False when the slot was already taken (another surface won the
 * race, or VS Code answered it natively).
 */
export function answerUiRequest(
  id: string,
  response: ExtensionUiResponse,
): boolean {
  const entry = pending.get(id);
  if (!entry || entry.answered) return false;
  entry.answered = true;
  clearWatchdog(entry);
  pending.delete(id);
  deliverAnswer(
    entry,
    () => entry.deps.respond(response),
    () => entry.deps.dismiss(id),
  );
  return true;
}

/** Stop tracking an id that is finished with (diagnostics and tests). */
export function releaseUiRequest(id: string): void {
  const entry = pending.get(id);
  if (entry?.timer) clearTimeout(entry.timer);
  pending.delete(id);
}

/** Requests still awaiting an answer (diagnostics and tests). */
export function pendingUiRequestCount(): number {
  return pending.size;
}

/**
 * Make room for a new request. The evicted one is still unanswered, so it goes to the native dialog rather
 * than being dropped — pi would otherwise stay parked behind a question this module forgot about.
 */
function evictOldest(): void {
  // Prefer a victim this module can still hand to VS Code. Dropping the id of a dialog a surface is showing
  // loses the human's answer for good, because `answerUiRequest` no longer knows the request — and now that a
  // queued dialog lives for minutes rather than one watchdog window, this cap is reachable instead of absurd.
  // Only when *everything* left has been painted does the oldest get forgotten the way it always was.
  const id = firstUnpainted() ?? pending.keys().next().value;
  if (id === undefined) return;
  const entry = pending.get(id);
  pending.delete(id);
  if (!entry || entry.acked || entry.answered) return;
  start(takeOverNatively(id, entry, 'evicted'));
}

/** The oldest request no surface has proved a paint for — a queue's front, or anything waiting behind it. */
function firstUnpainted(): string | undefined {
  for (const [id, entry] of pending) {
    if (!entry.acked && !entry.answered) return id;
  }
  return undefined;
}

/**
 * Nothing here is awaited — the watchdog fires and the eviction runs on their own — so a dependency that
 * throws has to be swallowed somewhere, and it is not going to be the caller's problem.
 */
function start(takeover: Promise<void>): void {
  void takeover.catch(() => undefined);
}

/** Take over natively, unless a visible surface already showed the dialog or it has been answered. */
async function runNativeFallback(id: string, reason: string): Promise<void> {
  const entry = pending.get(id);
  if (!entry || entry.acked || entry.answered) return;
  pending.delete(id);
  await takeOverNatively(id, entry, reason);
}

async function takeOverNatively(
  id: string,
  entry: PendingDialog,
  reason: string,
): Promise<void> {
  // Take the answer slot before awaiting: a webview click that lands while the native dialog is open
  // must not answer pi twice.
  entry.answered = true;
  clearWatchdog(entry);
  // Did the native dialog's answer reach pi? Only if this stays false may the failure path send another.
  let answered = false;
  try {
    entry.deps.log(
      `[ui] ${entry.request.method} ${id}: ${reason} ` +
        `(posted to ${entry.surfaces} surface(s)) → native dialog`,
    );
    entry.deps.dismiss(id);
    const response = await entry.deps.fallbackToNative(entry.request);
    if (response) {
      answered = true;
      entry.deps.respond(response);
    }
  } catch (err) {
    // A failed native dialog must not leave the tool call parked: no answer is a deny for pi-gate anyway,
    // but sending one frees the runtime and makes the failure visible in the log.
    const text = err instanceof Error ? err.message : String(err);
    entry.deps.log(`[ui] ${id}: native dialog failed: ${text}`);
    if (!answered) {
      answered = true;
      entry.deps.respond({
        type: 'extension_ui_response',
        id,
        cancelled: true,
      });
    }
  } finally {
    retire(entry, id);
  }
}

/**
 * Hand pi its answer, then retire the request. Each step is fenced: an answer that failed to go out is
 * already lost either way, and it must not also cost the human the *alert* retirement that the dialog
 * still on screen depends on.
 */
function deliverAnswer(
  entry: PendingDialog,
  respond: () => void,
  dismiss: () => void,
): void {
  try {
    respond();
  } catch (err) {
    entry.deps.log(
      `[ui] ${entry.request.id}: respond failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  try {
    dismiss();
  } catch (err) {
    entry.deps.log(`[ui] ${entry.request.id}: dismiss failed`);
  }
  retire(entry, entry.request.id);
}

/** Last step of a finished request — the hook the alert lives by. Must never throw. */
function retire(entry: PendingDialog, id: string): void {
  try {
    entry.deps.onSettled?.(entry.request);
  } catch (err) {
    entry.deps.log(
      `[ui] ${id}: settle hook failed: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
  // One request left the map, so the front of this runtime's queue may have changed.
  promoteFrontDialog(entry.deps.queueKey);
}

/** Stop a pending takeover, if one was armed. */
function clearWatchdog(entry: PendingDialog): void {
  if (!entry.timer) return;
  clearTimeout(entry.timer);
  entry.timer = undefined;
}

/**
 * The request that retired may have been the front of its runtime's queue, so ask who is at the head now: if
 * that dialog is one a surface reported as waiting, its turn has come and it gets the paint watchdog.
 *
 * Everything further back keeps its queue ceiling and waits for the dialog in front of *it* to retire —
 * promoting the whole tail would arm a clock on a dialog that is still legitimately third in line, where the
 * only thing holding VS Code off would be a webview round trip racing the watchdog on the busiest frame of the
 * run. A queue whose surfaces went away still unwinds, one native question at a time, because each retirement
 * hands the next one its turn.
 *
 * Scoped by `queueKey` deliberately — the dialogs of one runtime are one queue, but another workspace
 * folder's parked question is nobody's business here, and promoting it would pop VS Code's dialog over a
 * folder whose human is still looking at its own.
 */
function promoteFrontDialog(queueKey: string): void {
  const id = frontDialogOf(queueKey);
  if (id === undefined) return;
  const entry = pending.get(id);
  if (!entry?.queued) return;
  entry.queued = false;
  watchPaint(
    id,
    entry,
    `still not painted ${UI_DIALOG_ACK_TIMEOUT_MS}ms after the dialog in front of it was answered`,
  );
}

/**
 * The oldest still-tracked request of `queueKey`, which is the one that runtime's surfaces are rendering: a
 * request is claimed and fanned out inside one synchronous step, so the map's insertion order *is* every
 * surface's queue order.
 */
function frontDialogOf(queueKey: string): string | undefined {
  for (const [id, entry] of pending) {
    if (entry.deps.queueKey === queueKey) return id;
  }
  return undefined;
}
