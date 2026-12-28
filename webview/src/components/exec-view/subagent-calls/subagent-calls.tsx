import { useState } from 'react';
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
import {
  FILE_TOOLS,
  TOOL_LABELS,
  childCalls,
  changesOf,
  countCallRows,
  oneLine,
  splitPath,
  toolDuration,
  toolFullText,
  toolRowPreview,
  type PathLabel,
} from '../tool-display';
import {
  subagentArtifacts,
  subagentContextText,
  subagentContextTone,
  subagentMetaLine,
  subagentStatusOf,
  subagentTailLine,
  type SubagentArtifactKind,
  type SubagentDetailsView,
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
  /**
   * The card's own body is open because the human asked for that (`amulet.expandSubagent`, menu:
   * **Uncollapse subagents**), so the thoughts inside it are open too. Passed in, not read from the store here:
   * the card owner already decided the disclosure state of this card, and a row must not disagree with the
   * header above it.
   */
  expandSubagent?: boolean;
}

/**
 * What the footer calls each artifact a run can be opened on, and what its link says it does.
 *
 * The word is the label and the hover text names the file, because the three differ in what a reader wants
 * from them: the transcript is the whole run, the run log is the harness's own record (`subagent.debugLog`),
 * the report is the child's answer as it was written to disk. The click carries this word and the parent call
 * id — never the path (PROJECT_OVERVIEW.webview.md, Domain Rules — "What a subagent card is allowed to know").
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
  expandSubagent,
}: SubagentCallsProps) {
  const running = status === 'running';
  // The child's speed: the live decode window while it writes, else the counters on its own payload —
  // a card cannot sample a stream it is never sent.
  const rate = useSubagentRate(details, running);
  const meta = subagentMetaLine(details, running, subagentRateText(rate));
  const state = subagentStatusOf(details, running);
  // How full the child's window is, and how loudly to say it: a child cannot compact, so this is the figure that
  // says how much of the run is left — and when it is nearly out, when to stop it and ask for the report.
  const ctx = subagentContextText(details);
  const ctxTone = subagentContextTone(details);
  const redact = useRedact();
  // The response in flight, placed by its own channel — never interleaved into the nested-call list,
  // which is anchored by call ids a thinking block or a report sentence does not have (PROJECT_OVERVIEW.webview.md, "What a subagent card is allowed to know").
  const stream = running ? details.stream : undefined;
  const liveThought: SubagentReasoningTurn | null =
    stream?.channel === 'thinking' && stream.tail
      ? { turn: stream.turn, text: subagentTailLine(stream.tail) }
      : null;
  const liveCall =
    stream?.channel === 'toolCall' && stream.tail
      ? `${stream.tool ? `calling ${stream.tool}` : 'writing a call'}: ${subagentTailLine(stream.tail)}`
      : null;
  const liveReport =
    stream?.channel === 'text' && stream.tail
      ? subagentTailLine(stream.tail)
      : null;
  // The list grows while the child works, and the interesting row is always the last
  // one — so it follows the calls, until the reader scrolls up to look at something.
  // A finished card keeps no such grip: opened later, it reads from the top.
  const follow = useStickToBottom<HTMLUListElement>(
    countCallRows(calls, tools ?? {}),
    running,
  );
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
      ) : reasoning?.length || liveCall || liveReport ? null : (
        <div className="sub-call-waiting">
          {running ? 'Waiting for the first call…' : 'No tool calls'}
        </div>
      )}
      {liveCall && <div className="sub-call-live">{redact(liveCall)}</div>}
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
      {(reasoning?.length || liveThought) && (
        <ThinkingSection
          turns={reasoning ?? []}
          live={liveThought}
          running={running}
          truncated={details.reasoningTruncated}
          // A settled card whose body the preference holds open shows the thoughts, not their headlines: a
          // section that stayed folded behind a click is the reason the switch read as broken.
          openByDefault={!!expandSubagent && !running}
        />
      )}
      {liveReport && (
        <div className="sub-agent-report is-live">
          <div className="sub-agent-report-label">Report</div>
          <div className="sub-report-preview">{redact(liveReport)}</div>
        </div>
      )}
      {report && (
        <div className="sub-agent-report">
          <div className="sub-agent-report-label">Report</div>
          <MdRender>{report}</MdRender>
        </div>
      )}
      {(state || meta || ctx || artifacts.length > 0) && (
        <div className="sub-agent-meta">
          <span className="sub-agent-summary">
            {state && (
              <span className={`sub-agent-state is-${state.tone}`}>
                <span className="sub-agent-dot" aria-hidden />
                {state.text}
              </span>
            )}
            {ctx && (
              <span
                className={`sub-agent-ctx${ctxTone ? ` is-${ctxTone}` : ''}`}>
                {ctx}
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
 * What the child thought, turn by turn, newest kept in view while it runs.
 *
 * A bounded view: pi-subagent ships the newest turns and says when it dropped older ones,
 * because thinking is the cheapest thing on the wire to lose and the most expensive to send
 * whole. The transcript behind the footer's `transcript` link is the complete record, which is what the
 * truncation note points at.
 *
 * `live` is the thought still being thought — the `details.stream` tail on the thinking channel,
 * numbered with the stream's own turn and marked as in flight. It is the section's last row, not
 * a row among the calls: a response has no call id to anchor it to.
 */
function ThinkingSection({
  turns,
  live,
  running,
  truncated,
  openByDefault,
}: {
  turns: SubagentReasoningTurn[];
  live?: SubagentReasoningTurn | null;
  running: boolean;
  truncated?: boolean;
  /** The settled card is held open by the preference, so its thoughts are too. */
  openByDefault?: boolean;
}) {
  const follow = useStickToBottom<HTMLUListElement>(
    turns.length + (live ? 1 : 0),
    running,
  );
  // Only one row is "the newest": with a live tail open, the last settled thought closes again.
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
            openByDefault={openByDefault}
          />
        ))}
        {live && (
          <ThinkingRow key="live" entry={live} latest running={running} live />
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
 * One turn's reasoning: a labelled line, expandable to the thought itself.
 *
 * Same idiom as a call row, because it is the same kind of thing — a step the child took, with
 * a body nobody needs while the list is being scanned. The newest one opens itself while the run
 * is going, which is the only thought the reader is watching.
 *
 * A `live` row is the response still streaming, and it is title-only: a pulse instead of the brain
 * glyph, and a text that is the folded stream tail — one line by construction — so the preview already
 * shows the end of what the model has written rather than the beginning of a thought that is not
 * finished. A body under it would repeat that same one-liner in a second box, so the row holds no
 * disclosure while it streams; the full text arrives with the settled trail, which is the row that opens.
 *
 * The disclosure follows the card's own idiom: `openByDefault` (the preference, or a row that is the newest one
 * while the run goes on) is the *default*, and a click is an override that survives the default changing under it —
 * including the moment the human flips **Uncollapse subagents** in the menu, which is what makes an already-drawn
 * transcript respond instead of waiting for a reload.
 *
 * A settled row also answers the hover: the ellipsized line is the thought's first line, and the dwell-opened
 * surface is the whole text — the same glance a call row's tip gives. A `live` row has no tip: its full text
 * does not exist yet (the tail IS the line), and the settled row that replaces it carries the hover.
 */
function ThinkingRow({
  entry,
  latest,
  running,
  live,
  openByDefault,
}: {
  entry: SubagentReasoningTurn;
  latest: boolean;
  running: boolean;
  live?: boolean;
  openByDefault?: boolean;
}) {
  const redact = useRedact();
  const text = redact(entry.text);
  const [override, setOverride] = useState<boolean | null>(null);
  // A live row never opens: there is nothing to disclose beyond its title line, and the settled row
  // that replaces it is the one holding the full thought.
  const open = !live && (override ?? (openByDefault || (latest && running)));
  const toggle = () => setOverride(!open);
  // The preview is the thought's own first line, so it is the censored text — and the body below renders
  // `text` for the same reason: nothing here is ever handed back to the run.
  const preview = live
    ? text || 'Thinking…'
    : oneLine(text.split('\n')[0] ?? '') || 'Thought';
  return (
    <li
      className={`sub-thought${open ? ' is-open' : ''}${live ? ' is-live' : ''}`}>
      <Tooltip
        content={() => <ThoughtTip text={text} />}
        side="auto"
        align="start"
        className="sub-call-tip sub-thought-tip"
        hoverOpenDelay={200}
        disabled={live}>
        <div
          className={`sub-call-row sub-thought-row${
            live ? '' : ' sub-call-row-openable'
          }`}
          role={live ? undefined : 'button'}
          tabIndex={live ? undefined : 0}
          aria-expanded={live ? undefined : open}
          onClick={live ? undefined : toggle}
          onKeyDown={
            live
              ? undefined
              : (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggle();
                  }
                }
          }>
          <span className="sub-call-state" aria-hidden>
            {live ? (
              <LoadingPulse
                variant="pulse"
                size="sm"
                className="sub-call-pulse"
              />
            ) : (
              <LuBrain />
            )}
          </span>
          <span className="sub-call-name">
            {entry.turn > 0 ? `Turn ${entry.turn}` : 'Thinking'}
          </span>
          <span className="sub-thought-preview">{preview}</span>
        </div>
      </Tooltip>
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
  // The change a finished file call made, for its disclosure: the same additions-only view the parent card
  // draws, because "what did the child write there?" is otherwise a question with no answer on this screen. A
  // `write`'s own result is a receipt ("Created x with 119 lines"), never the file. Only a settled call has a
  // change to report — while it runs, the arguments are a body the model may still be writing.
  const patch =
    tool.status === 'running' ? [] : changesOf(tool.toolName, tool.args);
  // Gated on the stored text, not on its censored rendering: a rule that empties an output must not take
  // the row's own disclosure away with it (the body below still renders the censored text).
  const expandable =
    patch.length > 0 ||
    !!tool.resultText ||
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
            whole output it produced. It opens on a dwell and scrolls, so the rows under
            it only lose a click while a visible surface sits on them — the same trade
            the compaction history and the command menus already make. */}
        <Tooltip
          content={() => (
            <NestedCallTip
              label={label}
              command={fullText || preview}
              output={result}
              isError={tool.isError}
            />
          )}
          side="auto"
          align="start"
          className="sub-call-tip"
          hoverOpenDelay={200}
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
      {open && tool.resultText && (
        <pre
          className={`sub-call-output${
            tool.isError ? ' sub-call-output-error' : ''
          }`}>
          {result}
        </pre>
      )}
      {/* What the call put on disk, under the receipt the runtime returned. */}
      {open && patch.length > 0 && (
        <div className="sub-call-patch">
          <PatchView edits={patch} />
        </div>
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
 * Hover body for a nested row: the call in full, then the output it produced, in two
 * labelled sections over a horizon line — the same Command/Output reading the opened row
 * gives, without the click.
 *
 * The row itself is one ellipsized line, so this is the “what did that command actually
 * return” glance, and it carries the WHOLE text both ways: the surface scrolls (see
 * `.sub-call-tip`), so nothing is clipped to fit. A reloaded row has no output at all,
 * so its surface is the command section alone — and no horizon.
 */
export function NestedCallTip({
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
    <div className="sub-call-tip-body">
      <div className="sub-tip-label">Command</div>
      <pre className="sub-tip-text sub-tip-command">
        {command || `${label}: no arguments`}
      </pre>
      {output && (
        <>
          <hr className="sub-tip-horizon" />
          <div className="sub-tip-label">Output</div>
          <pre
            className={`sub-tip-text sub-tip-output${isError ? ' is-error' : ''}`}>
            {output}
          </pre>
        </>
      )}
    </div>
  );
}

/**
 * Hover body for a settled thought: the whole text, under the section voice the card
 * uses elsewhere. The row is one ellipsized line and its body sits behind a click, so
 * this is the “what did it really think” glance without the disclosure.
 */
export function ThoughtTip({ text }: { text: string }) {
  return (
    <div className="sub-call-tip-body">
      <div className="sub-tip-label">Thought</div>
      <pre className="sub-tip-text">{text}</pre>
    </div>
  );
}
