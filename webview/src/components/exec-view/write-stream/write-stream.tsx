import { memo } from 'react';
import { StreamWindow } from '../stream-window';
import { RunningBadge } from '../running-badge';
import './write-stream.scss';

/** Rows in the window: what the card's body box holds at the card's code line-height. */
const WRITE_WINDOW_LINES = 16;

export interface WriteStreamProps {
  /** The file body as far as it has streamed. */
  content: string;
  /** True while the model is still producing the call, i.e. the body can still grow. */
  streaming: boolean;
}

/**
 * The body of a `write` card while the call is in flight.
 *
 * pi does not stream a write's *execution* — the tool reports nothing until the file is on
 * disk — so everything a card can show live comes from the call's streamed arguments. This
 * surface renders those arguments as the additions-only diff the finished card will show, so
 * the file reads as one continuous write from the first token to the last.
 *
 * Memoized: the transcript re-renders on every streamed token, and cutting a fresh preview
 * out of the whole body is work for the content, not for the card.
 */
export const WriteStream = memo(function WriteStream({
  content,
  streaming,
}: WriteStreamProps) {
  // Every row is an addition, and the newest one carries the cursor: `streaming` is what the card's own grip rule uses
  // too, so a call reloaded from history — running-looking, body already complete — opens at the head of the file.
  return (
    <StreamWindow
      text={content}
      maxLines={WRITE_WINDOW_LINES}
      growing={streaming}
      className="exec-write-stream exec-write-highlight"
      rowClassName="patch-line patch-line-add exec-write-line"
      rowPrefix={'+ '}
      emptyRow={
        streaming ? (
          /* Nothing has arrived yet, so the caret inside the chip is the only proof of life. */
          <RunningBadge text="Writing content…" caret />
        ) : (
          <div className="exec-write-empty">Empty file</div>
        )
      }
    />
  );
});
