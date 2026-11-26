import { useCallback, useEffect, useRef } from 'react';
import { useChatState } from '../../contexts/chat-context';
import { useComposerReserveStore } from '../../stores/composer-reserve-store';
import { transcriptJump } from '../../stores/transcript-jump-store';
import { useTurnNavStore } from '../../stores/turn-nav-store';
import { AgentTimeline, EntryView } from '../entry-view';
import { ChatFind, scrollRangesIntoView } from '../chat-find';
import { LogoIcon } from '../logo-icon';
import { LogoText } from '../logo-text';
import { ProgressBar } from '../progress-bar';
import { CompactionCard, CompactionProgress } from './compaction-card';
import {
  headScrollTop,
  isAboveTheView,
  isAnchoredAtTheView,
  previousPromptTop,
} from './jump-controls/jump-targets';
import { useTranscriptMenu } from './transcript-menu';
import type { UiMessage } from '../../store';
import './message-list.scss';

/** Extension version injected into the page shell as `data-ext-version`. */
const APP_VERSION = document.body.dataset.extVersion ?? '';

/** One renderable block of the transcript. */
type TranscriptBlock =
  | { kind: 'turn'; key: string; items: UiMessage[] }
  | { kind: 'compaction'; key: string; info: UiMessage['compaction'] };

/**
 * Group the flat message stream into turns: each user message starts a turn that
 * owns the assistant/tool/system messages that follow it. Wrapping each turn keeps
 * a prompt and its reply together as one scrollable block — and gives the topbar
 * navigator a stable jump target per turn (`data-turn`). Messages before the first
 * user turn form a leading, header-less group. A compaction closes the turn it lands
 * in and renders on its own: it is a context boundary, not part of anybody's reply. A
 * host `notice` (`standalone`) starts a group for the same reason.
 */
function groupTranscript(messages: UiMessage[]): TranscriptBlock[] {
  const blocks: TranscriptBlock[] = [];
  for (const m of messages) {
    if (m.role === 'compaction') {
      blocks.push({ kind: 'compaction', key: m.uid, info: m.compaction });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (
      m.role === 'user' ||
      m.standalone ||
      !last ||
      last.kind === 'compaction'
    ) {
      blocks.push({ kind: 'turn', key: m.uid, items: [m] });
    } else {
      last.items.push(m);
    }
  }
  return blocks;
}

export function EntryList({
  onScrollAtBottomChange,
}: {
  onScrollAtBottomChange?: (atBottom: boolean) => void;
}) {
  const { messages, tools, status, streaming, compaction } = useChatState();
  const ready = status.phase === 'ready';

  const listRef = useRef<HTMLDivElement | null>(null);
  // The log element is registered through the ref, not an effect: an effect with `[]`
  // deps would keep publishing the space of a detached element if this div were ever
  // re-created, and the composer has no way to notice.
  const unregisterLog = useRef<(() => void) | null>(null);
  const stickToBottom = useRef(true);
  /**
   * The bottom state as it was last *reported* — to the composer's scrim and to the corner
   * controls. Kept apart from `stickToBottom` on purpose, because the two are different facts
   * that a jump separates: a jump says "stop following" while the position it left is still the
   * bottom, and a scroll event that read the follow ref would arm it again mid-hop — which, with
   * a reply streaming, is the follow yanking the view back before the jump has landed. The other
   * direction is the same bug in reverse: an instant jump to the bottom pre-sets the follow, so
   * its own scroll event would report nothing and the scrim would stay stuck on.
   */
  const reportedAtBottom = useRef(true);
  const setActiveUid = useTurnNavStore((s) => s.setActiveUid);
  // Our own menu over the transcript: VS Code's has nothing to say about markdown.
  const menu = useTranscriptMenu(listRef);
  const blocks = groupTranscript(messages);
  /** Identity of the anchor list the topbar navigator walks (`data-turn` per turn). */
  const anchors = blocks.map((block) => block.key).join(' ');

  /**
   * The head of every user turn, in the log's own document space — a head at `scrollTop` is
   * sitting on the first visible line. Only the jump path pays for the whole scan; the anchor
   * sync below reads the boxes itself and stops at the edge.
   */
  const turnHeadTops = useCallback((): number[] => {
    const log = listRef.current;
    if (!log) return [];
    const scrollTop = log.scrollTop;
    const logTop = log.getBoundingClientRect().top;
    return Array.from(
      log.querySelectorAll<HTMLElement>('[data-turn]'),
      (turn) => turn.getBoundingClientRect().top - logTop + scrollTop,
    );
  }, []);

  /**
   * Tell the topbar navigator which turn is currently anchored at the top, and the corner
   * jump controls whether there is a prompt above the view to go back to.
   */
  const syncActiveTurn = useCallback(() => {
    const log = listRef.current;
    if (!log) return;
    const turns = Array.from(log.querySelectorAll<HTMLElement>('[data-turn]'));
    if (turns.length === 0) {
      setActiveUid(null);
      transcriptJump.publish({ hasPrevious: false });
      return;
    }
    const scrollTop = log.scrollTop;
    const logTop = log.getBoundingClientRect().top;
    let activeUid = turns[0].dataset.turn ?? null;
    let previous: number | null = null;
    for (const turn of turns) {
      const top = turn.getBoundingClientRect().top - logTop + scrollTop;
      // Heads ascend, so the first one still below the edge ends the scan: the two rules
      // below need nothing further down the list.
      if (!isAnchoredAtTheView(top, scrollTop)) break;
      activeUid = turn.dataset.turn ?? null;
      if (isAboveTheView(top, scrollTop)) previous = top;
    }
    setActiveUid(activeUid);
    transcriptJump.publish({ hasPrevious: previous !== null });
  }, [setActiveUid]);

  /**
   * Coalesce the anchor scan into one frame. A scroll gesture is a stream of events —
   * one per pixel of wheel movement — and each scan reads the box of every turn, so on a
   * long session the navigator would measure the whole transcript many times per frame.
   */
  const syncFrame = useRef(0);
  const requestActiveTurnSync = useCallback(() => {
    if (syncFrame.current) return;
    syncFrame.current = requestAnimationFrame(() => {
      syncFrame.current = 0;
      syncActiveTurn();
    });
  }, [syncActiveTurn]);
  /**
   * Hugging the bottom is per streamed delta: a new token has to be followed. One follow per frame
   * though, not one per delta — `scrollHeight` is a layout read and `scrollTop` a layout write, so a
   * write on the token path forces the whole transcript to lay out again. The callback re-reads
   * `stickToBottom` rather than capturing it, so a scroll-up that lands in between is honoured.
   */
  const followFrame = useRef(0);
  const followToBottom = useCallback(() => {
    if (followFrame.current) return;
    followFrame.current = requestAnimationFrame(() => {
      followFrame.current = 0;
      const el = listRef.current;
      if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
    });
  }, []);
  useEffect(() => () => cancelAnimationFrame(syncFrame.current), []);
  useEffect(() => () => cancelAnimationFrame(followFrame.current), []);

  /** The composer floats over the log and keeps its own tail clear of it. */
  const attachLog = useCallback((el: HTMLDivElement | null) => {
    listRef.current = el;
    unregisterLog.current?.();
    unregisterLog.current = el
      ? useComposerReserveStore.getState().registerLog(el)
      : null;
  }, []);
  useEffect(
    () => () => {
      unregisterLog.current?.();
      unregisterLog.current = null;
    },
    [],
  );

  // Streaming is also what pushes an earlier turn out from under the anchor
  // edge, so the navigator gets one coalesced look per frame, not per delta.
  useEffect(() => {
    followToBottom();
    requestActiveTurnSync();
  }, [
    messages,
    tools,
    streaming,
    compaction,
    followToBottom,
    requestActiveTurnSync,
  ]);

  // A changed anchor list is a structural fact, so it is resolved immediately rather
  // than on the next frame — and that includes the follow: loading a session must not paint one
  // frame of its head before jumping to its tail.
  useEffect(() => {
    syncActiveTurn();
    const el = listRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [anchors, syncActiveTurn]);

  /**
   * Move the log on purpose.
   *
   * A deliberate jump settles the follow first: `stickToBottom` is the difference between the view
   * keeping what it jumped to and the next streamed token yanking it back to the tail. So the caller
   * says whether the jump *rejoins* the newest row — everything else is a move away from it.
   *
   * `behavior` is the caller's too, and the distances justify the split: a hop to the previous prompt
   * is short and reads as a move, while a scroll from the head to a long tail would be an animation
   * nobody asked to watch — and a smooth one hands the intermediate positions back to the follow.
   */
  const jumpTo = useCallback(
    (
      log: HTMLDivElement,
      top: number,
      behavior: ScrollBehavior,
      rejoins: boolean,
    ) => {
      stickToBottom.current = rejoins;
      log.scrollTo({ top, behavior });
    },
    [],
  );

  // Publish the scroll handle the topbar navigator and the corner jump controls drive.
  useEffect(
    () =>
      useTurnNavStore.getState().register({
        scrollToTurn: (uid) => {
          const log = listRef.current;
          const turn = log?.querySelector<HTMLElement>(
            `[data-turn="${CSS.escape(uid)}"]`,
          );
          if (!log || !turn) return;
          const top =
            turn.getBoundingClientRect().top -
            log.getBoundingClientRect().top +
            log.scrollTop;
          jumpTo(log, headScrollTop(top), 'smooth', false);
        },
        scrollToPreviousPrompt: () => {
          const log = listRef.current;
          if (!log) return;
          const scrollTop = log.scrollTop;
          const target = previousPromptTop(turnHeadTops(), scrollTop);
          // No earlier prompt: leave the view alone rather than surprising a reader.
          if (target === null) return;
          jumpTo(log, headScrollTop(target), 'smooth', false);
        },
        scrollToTop: () => {
          const log = listRef.current;
          if (log) jumpTo(log, 0, 'auto', false);
        },
        scrollToBottom: () => {
          const log = listRef.current;
          if (log) jumpTo(log, log.scrollHeight, 'auto', true);
        },
      }),
    [jumpTo, turnHeadTops],
  );

  const onScroll = () => {
    const el = listRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    // Compared against what was reported, not against the follow: see `reportedAtBottom`.
    if (atBottom !== reportedAtBottom.current) {
      reportedAtBottom.current = atBottom;
      stickToBottom.current = atBottom;
      onScrollAtBottomChange?.(atBottom);
    }
    // The corner controls hide their own "down" on this, and nothing else subscribes.
    transcriptJump.publish({ atBottom });
    requestActiveTurnSync();
  };

  /**
   * Reveal a quick-find match. Same contract as a turn jump: it's a deliberate move,
   * so stop hugging the bottom and let the reader keep what they jumped to.
   */
  const revealMatches = useCallback((ranges: Range[]) => {
    const log = listRef.current;
    if (!log) return;
    stickToBottom.current = false;
    scrollRangesIntoView(ranges, log);
  }, []);

  return (
    <>
      <div
        id="chat-log"
        ref={attachLog}
        onScroll={onScroll}
        onContextMenu={menu.open}>
        {messages.length === 0 && ready && (
          <div className="welcome" data-find-skip="">
            <div className="welcome-logo">
              <LogoText />
              {APP_VERSION && (
                <span className="welcome-version">v{APP_VERSION}</span>
              )}
            </div>
            <div className="welcome-tagline">
              <LogoIcon size={28} className="welcome-glyph" />
              <p className="welcome-sub">
                Ask Pi to build a feature, fix a bug, or explain the code in
                this workspace.
              </p>
            </div>
          </div>
        )}
        {blocks.map((block) => {
          if (block.kind === 'compaction') {
            return block.info ? (
              <CompactionCard key={block.key} info={block.info} />
            ) : null;
          }
          // A turn is [user?, ...agent/system]; the user message stays a bubble
          // while the reply that follows renders as one continuous timeline.
          const hasUser = block.items[0]?.role === 'user';
          const userMsg = hasUser ? block.items[0] : null;
          const agentMsgs = hasUser ? block.items.slice(1) : block.items;
          return (
            <div
              className="turn"
              key={block.key}
              data-turn={hasUser ? block.key : undefined}>
              {userMsg && (
                <EntryView key={userMsg.uid} message={userMsg} tools={tools} />
              )}
              {agentMsgs.length > 0 && (
                <AgentTimeline messages={agentMsgs} tools={tools} />
              )}
            </div>
          );
        })}
        {streaming && !compaction && <ProgressBar />}
        {compaction && <CompactionProgress run={compaction} />}
      </div>
      {menu.node}
      <ChatFind containerRef={listRef} onReveal={revealMatches} />
    </>
  );
}
