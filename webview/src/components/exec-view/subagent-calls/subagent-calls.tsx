import { useMemo, useState } from 'react';
import { LuBrain, LuCheck, LuCopy, LuX } from 'react-icons/lu';
import { actions } from '../../../apis/actions';
import type { ToolExec } from '../../../store';
import { useRedact } from '../../../stores/privacy-store';
import { useStickToBottom } from '../../../hooks/use-stick-to-bottom';
import { useTickingClock } from '../../../hooks/use-ticking-clock';
import { useCopyFeedback } from '../../../hooks/use-copy-feedback';
import { MdRender } from '../../md-render';
import { LoadingPulse } from '../../ui/ld';
import { Tooltip } from '../../ui/tooltip';
import { PatchView } from '../../patch-view';
import { StreamWindow } from '../stream-window';
import {
  FILE_TOOLS,
  TOOL_LABELS,
  childCalls,
  countCallRows,
  changesOf,
  liveBodyOf,
  oneLine,
  splitPath,
  tipHead,
  tipTail,
  toolDuration,
  toolFullText,
  toolRowPreview,
  type PathLabel,
} from '../tool-display';
import {
  subagentArtifacts,
  subagentLiveStream,
  subagentMetaLine,
  subagentStatusOf,
  type SubagentArtifactKind,
  type SubagentDetailsView,
  type SubagentLive,
  type SubagentReasoningTurn,
} from './subagent-details';
import { subagentRateText } from './subagent-rate';
import { useSubagentRate } from './use-subagent-rate';
import { StopActions } from '../stop-actions';
import { ToolImages } from '../tool-images';
import './subagent-calls.scss';

export interface SubagentCallsProps {
  /** Id of the subagent call this card shows, for the controls that address the host. */
  toolCallId: string;
  /** Direct calls this tool made, in the order it made them. */
  calls: ToolExec[];
  /** Whole tool map, so a row can resolve its own children and its output. */
  tools?: Record<string, ToolExec>;
  /** Parsed `details` of the parent tool, never null. */
  details: SubagentDetailsView;
  /** Report body to show under the call list; resolved by the card owner. */
  report?: string;
  status: ToolExec['status'];
  /** False when pi truncated the nested-call record (count/argument budgets). */
  complete?: boolean;
  /**
   * False when this list came back from the runtime's persisted record rather than from
   * live events: it carries no outputs, so most rows there have nothing to show.
   */
  outputsStored?: boolean;
}

/**
 * What the footer calls each artifact a run can be opened on, and what its link says it does.
 *
 * The word is the label and the hover text names the file, because the three differ in what a reader wants
 * from them: the transcript is the whole run, the run log is the harness's own record (`subagent.debugLog`),
 * the report is the child's answer as it was written to disk. The click carries this word and the parent call
 * id — never the path (AGENTS.md, "The transcript control is addressed by tool call id, never by a path").
 */
const ARTIFACT_PHRASES: Record<
  SubagentArtifactKind,
  { word: string; tip: string; aria: string }
> = {
  transcript: {
    word: 'transcript',
    tip: "Open this run's transcript in the editor",
    aria: 'Open the subagent transcript',
  },
  runLog: {
    word: 'run log',
    tip: "Open this run's harness log in the editor",
    aria: 'Open the subagent run log',
  },
  report: {
    word: 'report',
    tip: "Open this run's spilled report in the editor",
    aria: 'Open the subagent report',
  },
};

/**
 * Body of a subagent card: the calls the child made (live, streamed), what it thought
 * between them, then its report.
 *
 * Every nested call arrives as its own `tool_execution_*` event carrying
 * `parentToolCallId`, so rows get real arguments, per-call duration and — while the
 * run is live — the call's output for expansion. Thinking has no such event: a child is
 * an in-process session whose deltas never reach the wire, so its reasoning arrives inside
 * the parent's `details` as a bounded trail (`subagent.reasoning`), keyed by the child's own
 * turn number — which is why it is its own section rather than a row among the calls,
 * whose order Amulet cannot anchor a thinking block to.
 */
export function SubagentCalls({
  toolCallId,
  calls,
  tools,
  details,
  report,
  status,
  complete,
  outputsStored,
}: SubagentCallsProps) {
  const running = status === 'running';
  // The child's speed: the live decode window while it writes, else the counters on its own payload —
  // a card cannot sample a stream it is never sent.
  const rate = useSubagentRate(details, running);
  const meta = subagentMetaLine(details, running, subagentRateText(rate));
  const state = subagentStatusOf(details, running);
  const redact = useRedact();
  // The response in flight, placed by its own channel — never interleaved into the nested-call list,
  // which is anchored by call ids a thinking block or a report sentence does not have (AGENTS.md).
  // One channel streams at a time, so this is a single live window, not a stack of stale lines.
  const live = running ? subagentLiveStream(details.stream) : null;
  // The list grows while the child works, and the interesting row is always the last
  // one — so it follows the calls, until the reader scrolls up to look at something.
  // A finished card keeps no such grip: opened later, it reads from the top.
  // Recursed over the whole call tree on every repaint of a card that repaints once a second, so it is computed when
  // the calls changed and not when the clock did.
  const revision = useMemo(
    () => callRevision(calls, tools ?? {}),
    [calls, tools],
  );
  const follow = useStickToBottom<HTMLUListElement>(revision, running);
  const reasoning = details.reasoning;
  // The files this run reported, and so the links the footer may offer. A path the payload never named is a
  // link that would fail, so it is not offered — the host holds the real path and resolves the id on the click.
  const artifacts = subagentArtifacts(details);

  return (
    <div className="subagent-calls">
      {calls.length > 0 ? (
        <ul
          className="sub-call-list"
          ref={follow.ref}
          onScroll={follow.onScroll}>
          {calls.map((call) => (
            <NestedCallRow
              key={call.toolCallId}
              tool={call}
              tools={tools ?? {}}
            />
          ))}
        </ul>
      ) : reasoning?.length || live ? null : (
        <div className="sub-call-waiting">
          {running ? 'Waiting for the first call…' : 'No tool calls'}
        </div>
      )}
      {live?.channel === 'toolCall' && (
        <div className="sub-stream-block">
          <div className="sub-stream-head">
            <LoadingPulse
              variant="pulse"
              size="sm"
              className="sub-call-pulse"
            />
            {live.tool ? `calling ${redact(live.tool)}` : 'writing a call'}
          </div>
          <SubStream text={live.text} variant="code" growing={!live.ended} />
        </div>
      )}
      {complete === false && (
        <div className="sub-call-note">
          Some calls were omitted from the runtime's nested-call record.
        </div>
      )}
      {outputsStored === false && calls.length > 0 && (
        <div className="sub-call-info">
          A reloaded session keeps the calls a subagent made but not what they
          returned — outputs are only readable while it runs.
        </div>
      )}
      {(reasoning?.length || live?.channel === 'thinking') && (
        <ThinkingSection
          turns={reasoning ?? []}
          live={live?.channel === 'thinking' ? live : null}
          running={running}
          truncated={details.reasoningTruncated}
        />
      )}
      {live?.channel === 'text' && (
        <div className="sub-agent-report is-live">
          <div className="sub-agent-report-label">Writing</div>
          <SubStream
            text={live.text}
            growing={!live.ended}
            maxLines={REPORT_WINDOW_LINES}
          />
        </div>
      )}
      {report && (
        <div className="sub-agent-report">
          <div className="sub-agent-report-label">Report</div>
          <MdRender>{report}</MdRender>
        </div>
      )}
      {(state || meta || artifacts.length > 0) && (
        <div className="sub-agent-meta">
          <span className="sub-agent-summary">
            {state && (
              <span className={`sub-agent-state is-${state.tone}`}>
                <span className="sub-agent-dot" aria-hidden />
                {state.text}
              </span>
            )}
            {meta && <span className="sub-agent-stats">{meta}</span>}
          </span>
          {artifacts.length > 0 && (
            <span className="sub-agent-artifacts">
              {artifacts.map((kind) => {
                const phrase = ARTIFACT_PHRASES[kind];
                return (
                  <span key={kind} className="sub-agent-artifact">
                    <Tooltip content={phrase.tip} side="top" align="end">
                      <button
                        type="button"
                        className="ctl-subagent-artifact"
                        aria-label={phrase.aria}
                        onClick={() =>
                          actions.openSubagentArtifact(toolCallId, kind)
                        }>
                        {phrase.word}
                      </button>
                    </Tooltip>
                  </span>
                );
              })}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function StateGlyph({ status }: { status: ToolExec['status'] }) {
  if (status === 'running')
    return (
      <LoadingPulse variant="pulse" size="sm" className="sub-call-pulse" />
    );
  return status === 'error' ? <LuX aria-hidden /> : <LuCheck aria-hidden />;
}

/**
 * Rows in a live window: what the box `.sub-stream` actually holds at the card's line-height
 * (`max-height: 9.5em` over `line-height: 1.45` is six rows and a sliver), so the window is the view rather than
 * something scrolled inside it and the fold note appears exactly when the head has left the screen.
 */
const STREAM_WINDOW_LINES = 6;

/**
 * Rows the live report gets, above the two rows of gutter the other windows share: the answer is what a reader
 * scrolls a running card for, so it is given the taller box (see `.sub-agent-report .sub-stream`).
 */
const REPORT_WINDOW_LINES = 10;

/**
 * Rows an opened row shows. Bounded, because the point of opening a row is to read the head of a body that is
 * still arriving — a 4,000-line test run has no business mounting 4,000 nodes inside a card, and the fold note
 * says how much is above.
 */
const OPEN_WINDOW_LINES = 120;

/**
 * What the call list follows: its rows, plus the characters a running row is still producing.
 *
 * A live body grows *inside* the newest row and adds no row, so a grip keyed on the row count alone would slide the
 * newest output line out of view and never chase it — the one line worth seeing. Only a body that can still grow is
 * counted: a `write`'s body arrives complete, and a revision that moved when nothing was arriving would yank the list
 * down at the moment a reader opened a row.
 *
 * The two halves are weighted rather than summed, because a call finishing takes its characters away again, and a
 * plain sum can land back on the previous number by coincidence — which the hook reads as "nothing arrived" and skips
 * the tick. The weight is 16 MiB of arriving text, which is more text than a card can hold.
 */
function callRevision(
  calls: ToolExec[],
  tools: Record<string, ToolExec>,
): number {
  return (
    countCallRows(calls, tools) * ROW_WEIGHT +
    Math.min(arrivingChars(calls, tools), ROW_WEIGHT - 1)
  );
}

/** One row of the list, in the revision above: more arriving text than a card can ever hold. */
const ROW_WEIGHT = 1 << 24;

/** The text the rows are still writing, the nested calls of a nested call included. */
function arrivingChars(
  calls: ToolExec[],
  tools: Record<string, ToolExec>,
): number {
  return calls.reduce((total, call) => {
    const body = liveBodyOf(call);
    return (
      total +
      (body?.grows ? body.text.length : 0) +
      arrivingChars(childCalls(call, tools), tools)
    );
  }, 0);
}

/** A row of the live text, in whichever of the card's two faces it belongs to. */
type SubStreamVariant = 'prose' | 'code';

/**
 * The card's window over arriving text.
 *
 * A thin frame on the shared `StreamWindow` (which a streaming `write` body and a typing `bash` command use too):
 * this only fixes the classes and the size of the box, because the rules worth keeping in one place — follow the
 * characters, key the rows by their place in the window, censor before the cut — are not the card's own.
 */
function SubStream({
  text,
  variant = 'prose',
  growing,
  maxLines = STREAM_WINDOW_LINES,
}: {
  text: string;
  /** Prose (a thought, the report) or code (a call's arguments, a shell's output). */
  variant?: SubStreamVariant;
  /** True while more characters can arrive: the grip and the cursor both hang on it. */
  growing: boolean;
  maxLines?: number;
}) {
  return (
    <StreamWindow
      text={text}
      maxLines={maxLines}
      growing={growing}
      className={`sub-stream is-${variant}`}
      rowClassName="sub-stream-line"
    />
  );
}

/**
 * What the child thought, turn by turn, newest kept in view while it runs.
 *
 * A bounded view: pi-subagent ships the newest turns and says when it dropped older ones,
 * because thinking is the cheapest thing on the wire to lose and the most expensive to send
 * whole. The transcript behind the footer's `transcript` link is the complete record, which is what the
 * truncation note points at.
 *
 * `live` is the thought still being thought — the `details.stream` tail on the thinking channel,
 * numbered with the stream's own turn. It is the section's last row, not a row among the calls:
 * a response has no call id to anchor it to.
 */
function ThinkingSection({
  turns,
  live,
  running,
  truncated,
}: {
  turns: SubagentReasoningTurn[];
  live?: SubagentLive | null;
  running: boolean;
  truncated?: boolean;
}) {
  // Rows, plus the characters still arriving in the open live row: a window that grows inside the newest row
  // adds no row, and a follow that counted rows alone would leave the newest line below the fold.
  const follow = useStickToBottom<HTMLUListElement>(
    turns.length + (live ? live.text.length : 0),
    running,
  );
  // Only one row is "the newest": with a live thought open, the last settled thought closes again.
  const lastSettled = live ? -1 : turns.length - 1;
  return (
    <div className="sub-agent-thinking">
      <div className="sub-agent-report-label">Thinking</div>
      <ul
        className="sub-thought-list"
        ref={follow.ref}
        onScroll={follow.onScroll}>
        {turns.map((entry, index) => (
          <ThinkingRow
            key={`${entry.turn}:${index}`}
            entry={entry}
            latest={index === lastSettled}
            running={running}
          />
        ))}
        {live && (
          <li key="live" className="sub-thought is-live is-open">
            <div className="sub-call-row sub-thought-row">
              <span className="sub-call-state" aria-hidden>
                <LoadingPulse
                  variant="pulse"
                  size="sm"
                  className="sub-call-pulse"
                />
              </span>
              <span className="sub-call-name">
                {live.turn > 0 ? `Turn ${live.turn}` : 'Thinking'}
              </span>
              <span className="sub-thought-preview">writing…</span>
            </div>
            <SubStream text={live.text} growing={!live.ended} />
          </li>
        )}
      </ul>
      {truncated && (
        <div className="sub-call-info">
          Only the newest thinking is shown — the transcript holds all of it.
        </div>
      )}
    </div>
  );
}

/**
 * One settled turn's reasoning: a labelled line, expandable to the thought itself.
 *
 * Same idiom as a call row, because it is the same kind of thing — a step the child took, with
 * a body nobody needs while the list is being scanned. The newest one opens itself while the run
 * is going, which is the only thought the reader is watching; the thought still arriving is not here,
 * it is the section's live row.
 */
function ThinkingRow({
  entry,
  latest,
  running,
}: {
  entry: SubagentReasoningTurn;
  latest: boolean;
  running: boolean;
}) {
  const redact = useRedact();
  const text = redact(entry.text);
  const [open, setOpen] = useState(latest && running);
  // The preview is the thought's own first line, so it is the censored text — and the body below renders
  // `text` for the same reason: nothing here is ever handed back to the run.
  const preview = oneLine(text.split('\n')[0] ?? '') || 'Thought';
  return (
    <li className={`sub-thought${open ? ' is-open' : ''}`}>
      <div
        className="sub-call-row sub-thought-row sub-call-row-openable"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}>
        <span className="sub-call-state" aria-hidden>
          <LuBrain />
        </span>
        <span className="sub-call-name">
          {entry.turn > 0 ? `Turn ${entry.turn}` : 'Thinking'}
        </span>
        <span className="sub-thought-preview">{preview}</span>
      </div>
      {open && <pre className="sub-call-output sub-thought-body">{text}</pre>}
    </li>
  );
}

function NestedCallRow({
  tool,
  tools,
}: {
  tool: ToolExec;
  tools: Record<string, ToolExec>;
}) {
  const [open, setOpen] = useState(false);
  // Same rule as the card header: only a call pi reported on counts, so a row left
  // `unfinished` in a reloaded history does not hold a timer that shows nothing — and cannot be stopped,
  // because the runtime is no longer running it.
  const live = tool.status === 'running' && tool.startedAt != null;
  const now = useTickingClock(live);
  const children = childCalls(tool, tools);
  const redact = useRedact();
  const preview = toolRowPreview(tool);
  const fullText = toolFullText(tool.toolName, tool.args);
  const result = redact(tool.resultText ?? '');
  const duration = toolDuration(tool, now);
  const label = TOOL_LABELS[tool.toolName] ?? tool.toolName;
  const images = tool.images;
  const { copied, copy } = useCopyFeedback();
  // What the call is producing as it runs: a shell's arriving output, or the body of the file it is putting
  // on disk. Every other tool the child calls reports nothing until it returns, so those rows show exactly
  // what they showed before — and an `edit`, which is a two-sided change, waits for its patch.
  const streaming = liveBodyOf(tool);
  // The change a finished file call made, for its disclosure: the same additions-only view the parent card
  // draws, because "what did the child write there?" is otherwise a question with no answer on this screen.
  const patch = changesOf(tool.toolName, tool.args);
  // Gated on the stored text, not on its censored rendering: a rule that empties an output must not take
  // the row's own disclosure away with it (the body below still renders the censored text). While the call
  // runs the disclosure is not a second body — it widens the live window to everything there is.
  const expandable =
    patch.length > 0 ||
    !!tool.resultText ||
    !!streaming ||
    !!images?.length ||
    children.length > 0;
  const hasTip = !!(fullText || preview || tool.resultText);
  // The target in the two halves the card header uses (see `splitPath`), because a nested row is the narrowest
  // place in the transcript and the half that survives a squeeze is the answer to "which `store.ts`". Without the
  // split, a read of `/home/me/project/webview/src/store.ts` prints the directory and drops the name.
  const target: PathLabel = FILE_TOOLS.has(tool.toolName)
    ? splitPath(preview)
    : { dir: '', file: preview };
  // The row's own value, untruncated: the command, the path, the pattern. A nested call is
  // ellipsized to one line exactly like a top-level card, and a row that cannot be reached by
  // keyboard — because its list scrolls inside an open card — needs its Copy control in the open too.
  const copyText = fullText;
  // The same wording the card's own button uses, so a row and its card never describe the same value twice.
  const copyHint = FILE_TOOLS.has(tool.toolName)
    ? 'path'
    : tool.toolName === 'bash'
      ? 'command'
      : 'arguments';

  return (
    <li className={`sub-call sub-call-${tool.status}`}>
      <div
        className={`sub-call-row${expandable ? ' sub-call-row-openable' : ''}`}
        role={expandable ? 'button' : undefined}
        tabIndex={expandable ? 0 : undefined}
        aria-expanded={expandable ? open : undefined}
        onClick={expandable ? () => setOpen((v) => !v) : undefined}
        onKeyDown={
          expandable
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setOpen((v) => !v);
                }
              }
            : undefined
        }>
        <span className="sub-call-state" aria-hidden>
          <StateGlyph status={tool.status} />
        </span>
        <span className="sub-call-name">{label}</span>
        {/* The row is ellipsized by CSS; the surface carries the whole command and the
            output it produced. Both are cut to a line budget instead of scrolling, and
            the surface is inert, so the rows it covers stay clickable. */}
        <Tooltip
          content={() => (
            <NestedCallTip
              label={label}
              command={tipHead(fullText || preview)}
              output={result}
              isError={tool.isError}
            />
          )}
          side="top"
          align="start"
          className="sub-call-tip"
          disabled={!hasTip}>
          <span className={`sub-call-cmd${preview ? '' : ' is-empty'}`}>
            {target.dir && <span className="sub-call-dir">{target.dir}</span>}
            <span className="sub-call-file">{target.file || '—'}</span>
          </span>
        </Tooltip>
        {duration && <span className="sub-call-duration">{duration}</span>}
      </div>
      {/* The two command stops, and deliberately not the turn stop: aborting is the outer card's control, and a
          row that cancelled the whole run would read as a way to stop the one command it shows.

          A *sibling* of the row, not a cell inside it: the row is the disclosure and carries `role="button"`,
          and a real button nested in an ARIA button is hidden from the assistive tech that would need to press
          it — and its click would bubble into the toggle, folding the row the stop just opened up. The row is
          a grid, so this costs one grid on the list item instead. */}
      {(live || copyText) && (
        <span className="sub-call-actions">
          {copyText && (
            <Tooltip
              content={copied ? 'Copied' : `Copy the ${copyHint}`}
              side="top"
              align="end">
              <button
                type="button"
                className={`exec-action ctl-row-copy${copied ? ' is-copied' : ''}`}
                aria-label={
                  copied ? 'Copied' : `Copy the ${copyHint} of this call`
                }
                onClick={() => copy(copyText)}>
                {copied ? <LuCheck aria-hidden /> : <LuCopy aria-hidden />}
              </button>
            </Tooltip>
          )}
          {live && (
            <StopActions
              toolCallId={tool.toolCallId}
              name={tool.toolName}
              live
              allowAbort={false}
            />
          )}
        </span>
      )}
      {/* What the call is producing as it runs: a shell's arriving output, or the body of the file the child
          is putting on disk. This is the reading fix — a running row used to be one ellipsized command and a
          click, with the interesting half of the call invisible until the call was over. Opening the row asks
          the window for the whole text instead of the last screenful of it. */}
      {streaming && (
        <SubStream
          text={streaming.text}
          variant="code"
          growing={streaming.grows}
          maxLines={open ? OPEN_WINDOW_LINES : STREAM_WINDOW_LINES}
        />
      )}
      {/* The change a file call made. A write's result is a receipt ("Applied write to x", "Created x with
         119 lines"), never the file, so without this the card could not be asked what the child wrote. While
         the call runs the window above already shows that body, widened by the same click. */}
      {open && !streaming && patch.length > 0 && (
        <div className="sub-call-patch">
          <PatchView edits={patch} />
        </div>
      )}
      {/* The settled output. While the call runs the window above is the same text arriving, and an open row
          has already widened that window to everything there is — so this draws only when it would add. */}
      {open && !streaming && tool.resultText && (
        <pre
          className={`sub-call-output${
            tool.isError ? ' sub-call-output-error' : ''
          }`}>
          {result}
        </pre>
      )}
      {/* The row is this call's disclosure, so it gates the read the same way the card
          does: nothing is fetched for a nested call nobody opened. */}
      {open && images?.length ? (
        <ToolImages
          toolCallId={tool.toolCallId}
          images={images}
          expanded={open}
        />
      ) : null}
      {children.length > 0 && (
        <ul className="sub-call-list sub-call-nested">
          {children.map((child) => (
            <NestedCallRow key={child.toolCallId} tool={child} tools={tools} />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Hover body for a nested row: the call in full, then the output it produced.
 *
 * The row itself is one ellipsized line and its output sits behind a click, so this
 * is the "what did that command actually return" glance — with the tail of a long
 * output, because the interesting line of a wall of text is at the end. A reloaded row
 * has no output at all, so its surface carries the command alone.
 */
function NestedCallTip({
  label,
  command,
  output,
  isError,
}: {
  label: string;
  command: string;
  output?: string;
  isError?: boolean;
}) {
  return (
    <>
      <div className="tooltip-text">{command || `${label}: no arguments`}</div>
      {output && (
        <pre className={`sub-call-tip-output${isError ? ' is-error' : ''}`}>
          {tipTail(output)}
        </pre>
      )}
    </>
  );
}
