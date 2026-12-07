/**
 * Who owns an Escape pressed while a run is streaming — wherever the caret happens to be, since a
 * keystroke aimed at a draft does not require the field to still hold focus.
 *
 * Two parties want that one key: the run, which likes to be aborted, and the human who is
 * mid-sentence and likes their draft. They cannot both have it, and "the run, because the tooltip
 * says so" is the wrong answer — a second prompt typed *during* a turn is the exact text a stray
 * Escape must not destroy, and losing it together with the turn it was written for is what makes
 * the shortcut read as a bug rather than as a control.
 *
 * So a draft outranks the run, and an empty composer keeps the documented behaviour: with nothing
 * written there is nothing to lose, and that is the case the placeholder's "(Esc to stop)" promises.
 * A completion menu is not this rule's business — it dismisses itself in its own key handler
 * (`hooks/use-slash-commands.ts`) and claims the key while it is up.
 */
export type EscapeOwner = 'draft' | 'run';

export function escapeOwnerOf(state: {
  streaming: boolean;
  draft: string;
}): EscapeOwner {
  // With no run there is nothing for a draft to be protected from — the caller's binding is not even
  // armed — so the answer only has to be honest about the case where it is.
  if (!state.streaming) return 'draft';
  return state.draft.trim().length === 0 ? 'run' : 'draft';
}
