import { memo, type ReactNode } from 'react';
import { useStickToBottom } from '../../../hooks/use-stick-to-bottom';
import { useRedact } from '../../../stores/privacy-store';
import { buildStreamTail } from '../stream-tail';

export interface StreamWindowProps {
  /**
   * The text as far as it has arrived, in the author's own bytes: Privacy mode is applied here, before the cut, so a
   * caller that censored first would have the rule run twice. Its length, not its censored form, is what the follow
   * counts — a rule that changes the width of a line must not read as new output.
   */
  text: string;
  /** The scrolling box. Its own stylesheet owns the height, and the height is what `maxLines` must match. */
  className: string;
  /** One row of the window. */
  rowClassName: string;
  /** Rows kept in the window. Default: {@link buildStreamTail}'s own, for a box nobody sized. */
  maxLines?: number;
  /** In front of every row — a `write`'s `+ `. */
  rowPrefix?: string;
  /** In front of the first row, and only while that row is still on screen — a command's `$ `. */
  firstRowPrefix?: string;
  /**
   * True while more characters can still arrive. Two things hang on it, and they are the reason it is a parameter
   * rather than a detail: a grip on text that cannot grow parks the reader at the last line of a body that arrived
   * complete, and a cursor on it claims work that has already stopped.
   */
  growing: boolean;
  /**
   * What to show when the text has no rows yet. Each surface knows what an empty body of its own means — a `write`
   * that has typed nothing is not the same news as a command with no characters — so the window does not guess.
   */
  emptyRow?: ReactNode;
}

/**
 * A window over text that is arriving: the newest rows, followed as it grows, folded when the head leaves.
 *
 * Two surfaces need this and were each carrying their own copy of it — a `write`'s body as its arguments stream
 * in, and a `bash` command while the model types it — so the rules worth keeping in one place are the ones a reader
 * cannot see: the window slides rows off the *top*, so rows are keyed by their place in the window and not by their
 * line number in the text; the grip follows characters, not rows, so a long line wrapping below the fold still pulls
 * the newest row into view; and censoring runs on the whole text before it is cut, because a rule that ran on one row
 * could not match what the cut removed.
 *
 * A subagent card does **not** use this: its live text is one line of the newest characters (`subagentTailLine`),
 * because a page of arriving prose inside a card that is itself inside a conversation is harder to follow than the
 * line the model is still writing.
 *
 * The box, its typeface and any prefix stay with the caller: a write's rows are diff rows, a command's are terminal
 * rows, and a card must not make all three look the same just because they arrived the same way.
 */
export const StreamWindow = memo(function StreamWindow({
  text,
  className,
  rowClassName,
  maxLines,
  rowPrefix,
  firstRowPrefix,
  growing,
  emptyRow,
}: StreamWindowProps) {
  const redact = useRedact();
  const view = buildStreamTail(redact(text), maxLines);
  const stick = useStickToBottom<HTMLDivElement>(text.length, growing);
  const rows = view.lines;
  // An empty body is still one row — prefixed and caret-bearing like any other — unless the caller says what its own
  // "nothing yet" looks like.
  const shown = rows.length ? rows : [''];
  const placeholder = rows.length === 0 ? emptyRow : undefined;
  const lastIndex = shown.length - 1;
  return (
    <div className={className} ref={stick.ref} onScroll={stick.onScroll}>
      {view.skipped > 0 && (
        <div className="exec-stream-fold">
          {`… ${view.skipped} earlier ${view.skipped === 1 ? 'line' : 'lines'} …`}
        </div>
      )}
      {placeholder ?? null}
      {placeholder
        ? null
        : shown.map((line, i) => (
            /*
             * Keyed by the visible row, not by the line's number in the text: the window slides rows off the top as
             * others arrive below, and numbering the rows then re-keys every one of them — a whole window torn down and
             * rebuilt to move a cursor, along with the box's horizontal position where the reader left the long lines.
             */
            <div key={i} className={rowClassName}>
              {i === 0 && view.skipped === 0
                ? (firstRowPrefix ?? rowPrefix)
                : rowPrefix}
              {line}
              {growing && i === lastIndex && (
                <span className="exec-stream-caret" aria-hidden />
              )}
            </div>
          ))}
    </div>
  );
});
