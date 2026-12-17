import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  LuCheck,
  LuCircleX,
  LuCopy,
  LuFileSearch,
  LuLoaderCircle,
  LuSquare,
  LuX,
} from 'react-icons/lu';
import {
  describeEnhanceFailure,
  enhanceLevelLabel,
} from '../../../../../shared/enhance';
import { useCopyFeedback } from '../../../hooks/use-copy-feedback';
import { useEscapeKey } from '../../../hooks/use-escape-key';
import { useFocusTrap } from '../../../hooks/use-focus-trap';
import { useStickToBottom } from '../../../hooks/use-stick-to-bottom';
import { useTickingClock } from '../../../hooks/use-ticking-clock';
import { useEnhanceStore } from '../../../stores/enhance-store';
import { useRedact } from '../../../stores/privacy-store';
import { splitPath } from '../../exec-view/tool-display';
import { Button, IconButton } from '../button';
import { RunningBadge } from '../../exec-view/running-badge';
import type { EnhanceItem } from '../../../stores/enhance-store';
import './enhance-dialog.scss';

/** A settled call's duration, in the same short shape the nested call rows use. */
function durationText(ms?: number): string {
  if (ms === undefined) return '';
  return ms < 1000 ? '<1s' : `${Math.round(ms / 1000)}s`;
}

function elapsedText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** One tool row of the trace: the state glyph says whether the call is still out there. */
function ToolRow({ item }: { item: Extract<EnhanceItem, { kind: 'tool' }> }) {
  const { name, target, state, durationMs } = item.call;
  const redact = useRedact();
  // The subagent row's rule: the directory takes the ellipsis, the file name keeps its
  // characters — a clipped tail on `/…/ctx-meter/context-usage.ts` would hide the only part
  // the reader acts on. A grep's `pattern in path` is prose-shaped, so it splits on nothing.
  const looksPath = /[\\/]/.test(target) && !target.includes(' in ');
  const { dir, file } = looksPath
    ? splitPath(redact(target))
    : { dir: '', file: redact(target) };
  return (
    <div className={`en-row en-row-${state}`}>
      <span className="en-row-icon">
        {state === 'running' ? (
          <LuLoaderCircle size={13} />
        ) : state === 'error' ? (
          <LuCircleX size={13} />
        ) : (
          <LuCheck size={13} />
        )}
      </span>
      <span className="en-row-name">{name}</span>
      {target && (
        <code className="en-row-target">
          {dir && <span className="en-row-dir">{dir}</span>}
          <span className="en-row-file">{file}</span>
        </code>
      )}
      {state !== 'running' && durationText(durationMs) && (
        <span className="en-row-dur">{durationText(durationMs)}</span>
      )}
    </div>
  );
}

/**
 * The Prompt Enhancer's window: what the child is doing, and the rewrite when it lands.
 *
 * While the run lives the body is the child's own activity — the tool calls Level 2 makes and the
 * prompt as it is written, streamed by the host from the child's JSON-lines events. Nothing here
 * is invented: a runtime that reports nothing shows the badge and the clock, never a guessed
 * "Thinking…". When the answer arrives the activity folds away (the tool trace stays, it is the
 * Level-2 proof of what was read) and the rewrite is what to review.
 *
 * Insert replaces the whole draft — the draft *is* the input, so there is no range to splice
 * like the prompt dialog has. Nothing is sent: the enhanced text goes to the composer, and the
 * human still presses Submit.
 */
export function EnhanceDialog() {
  const run = useEnhanceStore((s) => s.run);
  const close = useEnhanceStore((s) => s.close);
  const stop = useEnhanceStore((s) => s.stop);
  const insert = useEnhanceStore((s) => s.insert);
  const dialogRef = useRef<HTMLDivElement>(null);
  const redact = useRedact();
  const { copied, copy } = useCopyFeedback();

  useEscapeKey(close, run !== null);
  // The prompt dialog's rule verbatim: the ring backwards from this portal reaches the composer
  // toolbar, whose last control is Stop while a turn runs — Tab must stay inside the dialog.
  useFocusTrap(dialogRef, run !== null);

  const running = run?.status === 'running';
  const now = useTickingClock(running === true);
  // The body follows the newest line only while the child is still writing.
  const stick = useStickToBottom<HTMLDivElement>(run?.items, running === true);

  // Focus in on open, back to the trigger on close. The `insert` path moves focus to the
  // composer itself, so the restore belongs to the other exits only.
  useEffect(() => {
    if (!run) return;
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => previous?.focus?.();
    // Per request, not per progress event: the fold changes `run` on every token.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.requestId]);

  if (!run) return null;

  const result = run.result;
  const text = result?.ok ? result.text : '';
  const toolRows = run.items.filter(
    (it): it is Extract<EnhanceItem, { kind: 'tool' }> => it.kind === 'tool',
  );
  const textItems = run.items.filter(
    (it): it is Extract<EnhanceItem, { kind: 'text' }> => it.kind === 'text',
  );
  const finishedTexts = textItems.filter((it) => it.done);
  // ES2022 target: `findLast` does not exist in the lib set, so scan back by hand.
  let openText: Extract<EnhanceItem, { kind: 'text' }> | undefined;
  for (let i = textItems.length - 1; i >= 0; i--) {
    if (!textItems[i].done) {
      openText = textItems[i];
      break;
    }
  }

  return createPortal(
    <div
      className="en-overlay"
      onMouseDown={(e) => {
        // Dragging a selection out of the preview must not throw the dialog away.
        if (e.target === e.currentTarget) close();
      }}>
      <div
        className="en-dialog"
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label={`Enhance prompt — ${enhanceLevelLabel(run.level)}`}>
        <div className="en-head">
          <span className="en-title">
            Enhance prompt
            <span className="en-kind">
              {run.level === 2 ? 'Level 2' : 'Level 1'}
            </span>
          </span>
          <span className="en-head-actions">
            <IconButton
              variant="ghost"
              size="sm"
              icon={LuX}
              id="enhance-close"
              label="Close"
              tooltipSide="bottom"
              onClick={close}
            />
          </span>
        </div>

        <div className="en-body" ref={stick.ref} onScroll={stick.onScroll}>
          {running && toolRows.length === 0 && !openText && (
            <RunningBadge text="Starting pi…" caret />
          )}
          {running && (
            <>
              {finishedTexts.map((it, i) => (
                <pre className="en-draft" key={`t${i}`}>
                  {redact(it.text)}
                </pre>
              ))}
              {toolRows.map((it) => (
                <ToolRow item={it} key={it.call.callId} />
              ))}
              {openText && (
                <pre className="en-draft en-draft-live">
                  {redact(openText.text)}
                </pre>
              )}
            </>
          )}
          {!running && toolRows.length > 0 && (
            <div className="en-trace">
              <span className="en-trace-title">
                <LuFileSearch size={12} /> {toolRows.length} file{' '}
                {toolRows.length === 1 ? 'look' : 'looks'} while thinking
              </span>
              {toolRows.map((it) => (
                <ToolRow item={it} key={it.call.callId} />
              ))}
            </div>
          )}
          {run.status === 'done' && (
            <pre className="en-preview">{redact(text)}</pre>
          )}
          {run.status === 'error' && (
            <div className="en-error">
              {describeEnhanceFailure(
                result ?? { ok: false, reason: 'exit', detail: '' },
              )}
              <div className="en-note">
                Nothing was lost: your draft is exactly as you left it.
              </div>
            </div>
          )}
        </div>

        <div className="en-foot">
          <span className="en-foot-note">
            {running ? (
              <>
                {elapsedText(now - run.startedAt)} ·{' '}
                {run.stopping
                  ? 'stopping…'
                  : run.level === 2
                    ? 'reading files and rewriting — nothing is sent'
                    : 'rewriting — nothing is sent'}
              </>
            ) : run.status === 'done' ? (
              `${text.length.toLocaleString()} chars · Insert replaces your draft, sends nothing`
            ) : (
              ''
            )}
          </span>
          <span className="en-foot-actions">
            {running ? (
              <Button
                variant="secondary"
                size="sm"
                id="enhance-stop"
                startIcon={LuSquare}
                disabled={run.stopping}
                title="Stop the enhancer child"
                onClick={stop}>
                {run.stopping ? 'Stopping…' : 'Stop'}
              </Button>
            ) : run.status === 'done' ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  id="enhance-copy"
                  startIcon={copied ? LuCheck : LuCopy}
                  onClick={() => copy(text)}>
                  {copied ? 'Copied' : 'Copy'}
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  id="enhance-insert"
                  startIcon={LuCheck}
                  title="Replace the composer draft with the enhanced prompt"
                  onClick={insert}>
                  Insert
                </Button>
              </>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                className="ctl-enhance-close"
                onClick={close}>
                Close
              </Button>
            )}
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
