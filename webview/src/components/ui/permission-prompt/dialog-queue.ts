import type { ExtensionUiRequest } from '../../../../../shared/protocol';

/**
 * The dialogs this surface is holding **behind** the one it paints.
 *
 * One dialog is rendered at a time, so a second question — a pi-gate approval with a subagent budget dialog
 * waiting after it — can never prove that it was painted. The host reads that silence as "nobody showed it"
 * and answers the question through VS Code's own dialog, which is the inconsistency this rule exists to
 * prevent: reporting these ids says "held, and about to be shown", and the host postpones its native
 * fallback until the dialog in front is answered.
 *
 * The head is deliberately excluded: it is the one dialog that proves itself by measuring its own layout
 * (`extensionUiShown`), and a painted dialog must never be reported as merely queued.
 */
export function queuedDialogs(
  pendingUi: readonly ExtensionUiRequest[],
): string[] {
  return pendingUi.slice(1).map((request) => request.id);
}
