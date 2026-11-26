import { useEffect, useState, type MouseEvent } from 'react';
import { LuArrowDown, LuArrowUp } from 'react-icons/lu';
import { usePointerProximity } from '../../../hooks/use-pointer-proximity';
import { useComposerReserveStore } from '../../../stores/composer-reserve-store';
import { useTranscriptJumpStore } from '../../../stores/transcript-jump-store';
import { transcript } from '../../../stores/turn-nav-store';
import { IconButton } from '../../ui/button';
import './jump-controls.scss';

export interface JumpControlsViewProps {
  /** Fade the pair in: the pointer is close enough to want it. */
  revealed: boolean;
  /** There is a prompt above the view to jump back to. */
  showUp: boolean;
  /** There is transcript below the view to reveal. */
  showDown: boolean;
  /** Receives the element the composer's measured height is written on. */
  attachBox?: (el: HTMLDivElement | null) => void;
  onPreviousPrompt: () => void;
  onTop: () => void;
  onBottom: () => void;
}

/**
 * The two buttons, with no opinion about where they sit or when they appear — which is what
 * makes them testable, and what keeps the proximity listener out of the render.
 */
export function JumpControlsView({
  revealed,
  showUp,
  showDown,
  attachBox,
  onPreviousPrompt,
  onTop,
  onBottom,
}: JumpControlsViewProps) {
  const toTop = (event: MouseEvent) => {
    // The pair sits outside #chat-log, so the transcript's own menu never sees this event —
    // and a right-click here is an action, not a request for a menu.
    event.preventDefault();
    onTop();
  };

  return (
    <div
      ref={attachBox}
      className={`jump-controls${revealed ? ' is-revealed' : ''}`}>
      {showUp && (
        <IconButton
          variant="secondary"
          size="md"
          icon={LuArrowUp}
          id="jump-to-previous-prompt"
          label="Jump to previous prompt"
          tooltip="Jump to previous prompt · right-click for the top"
          tooltipAlign="end"
          onClick={onPreviousPrompt}
          onContextMenu={toTop}
        />
      )}
      {showDown && (
        <IconButton
          variant="secondary"
          size="md"
          icon={LuArrowDown}
          id="jump-to-bottom"
          label="Jump to bottom"
          tooltipAlign="end"
          onClick={onBottom}
        />
      )}
    </div>
  );
}

/**
 * The floating jump controls of `#chat-log`.
 *
 * **Up** walks back one prompt per click — and from the middle of a long reply the first click
 * lands on the prompt that started *that* reply, the question the reader is working through.
 * Right-click goes to the head of the transcript instead, because a reader two hundred messages
 * deep who wants the first thing they ever typed should not have to click a hundred and forty
 * times.
 *
 * **Down** reveals the newest row and nothing else — which is where a streaming reply is, so it
 * also hands the tail back to the follow (the log's `stickToBottom`).
 *
 * Each button exists only while it has somewhere to go, the pair fades in only when the pointer
 * comes near the corner (`usePointerProximity`), and while it is faded out it takes no pointer
 * events: the text underneath stays selectable, which is the whole reason it hides.
 */
export function JumpControls() {
  const hasPrevious = useTranscriptJumpStore((s) => s.hasPrevious);
  const atBottom = useTranscriptJumpStore((s) => s.atBottom);
  /** The control's own element, held as a value so the proximity listener can watch it. */
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const revealed = usePointerProximity(box);

  // The composer floats over the same corner, so the pair's offset is the composer's measured
  // height — handed over here rather than measured again. The element is mounted even when it
  // holds no button, so this registers once per surface.
  useEffect(
    () => useComposerReserveStore.getState().registerJumpSlot(box),
    [box],
  );

  return (
    <JumpControlsView
      attachBox={setBox}
      revealed={revealed}
      showUp={hasPrevious}
      showDown={!atBottom}
      onPreviousPrompt={transcript.scrollToPreviousPrompt}
      onTop={transcript.scrollToTop}
      onBottom={transcript.scrollToBottom}
    />
  );
}
