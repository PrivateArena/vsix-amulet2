import { memo } from 'react';
import { StreamWindow } from '../stream-window';
import './command-stream.scss';

/**
 * Rows in the window: twelve lines of the card's code line-height is about what the box the card
 * gives a streaming body holds, so the window is the view rather than something scrolled inside
 * it — the fold then appears exactly when the head really has left the screen.
 */
const COMMAND_TAIL_LINES = 12;

export interface CommandStreamProps {
  /** The command as far as the model has typed it. */
  command: string;
}

/**
 * The command of a `bash` card while the model is still typing it.
 *
 * A terminal call is where a heredoc goes, so this argument is often a whole file — hundreds of
 * lines, arriving a few characters at a time, and the interesting part of it is the end. The card
 * therefore shows what a streaming `write` shows: a sliding window over the tail of the text,
 * followed as it grows, and rendered as rows rather than as one growing block of text so that the
 * work per frame stays the size of the window instead of the size of the file.
 *
 * The `$` prompt marks the first line while that line is still on screen; once the window has cut
 * it, the fold says so and the rows are just the body. When the command is typed the card goes
 * back to reading from its head, and what moves is the output — followed by the card itself.
 *
 * Memoized: the transcript re-renders on every streamed token, and cutting a fresh window out of
 * the command is work for the text, not for the card.
 */
export const CommandStream = memo(function CommandStream({
  command,
}: CommandStreamProps) {
  // The command is still being typed, which is the only time this surface is mounted — so the cursor and the grip are
  // both earned, and the whole text has arrived is a state the card renders as a finished command instead.
  return (
    <StreamWindow
      text={command}
      maxLines={COMMAND_TAIL_LINES}
      growing
      className="exec-cmd-stream"
      rowClassName="exec-cmd-line"
      firstRowPrefix="$ "
    />
  );
});
