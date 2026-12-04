import './running-badge.scss';

export interface RunningBadgeProps {
  /** The wait state, in the card's own words: `Typing…`, `Running…`, `Reading…`. */
  text: string;
  /**
   * True when the badge is the only proof that the call is alive — a body that has produced no
   * row yet has nothing else blinking. A badge under a streaming body needs none: the body's own
   * caret is already moving.
   */
  caret?: boolean;
}

/**
 * What a card says while it has nothing to show.
 *
 * A chip, not a line of prose: these placeholders land underneath a block of code, and bare text
 * there reads as output the tool printed rather than as the card waiting for bytes. One component
 * so the four wait states of a tool card — and a `write`'s empty body — cannot drift apart.
 */
export function RunningBadge({ text, caret }: RunningBadgeProps) {
  return (
    <div className="exec-running">
      {text}
      {caret && <span className="exec-stream-caret" aria-hidden />}
    </div>
  );
}
