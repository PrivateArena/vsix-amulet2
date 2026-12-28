import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  LuBot,
  LuCheck,
  LuChevronRight,
  LuCopy,
  LuEllipsisVertical,
  LuWrench,
} from 'react-icons/lu';
import { actions } from '../../apis/actions';
import { useChatState } from '../../contexts/chat-context';
import { useRevealedByFind } from '../../stores/find-reveal-store';
import { useStickToBottom } from '../../hooks/use-stick-to-bottom';
import { useCopyFeedback } from '../../hooks/use-copy-feedback';
import { useStreamingToolArgs } from '../../hooks/use-streaming-tool-args';
import { useTickingClock } from '../../hooks/use-ticking-clock';
import type { ToolExec, ToolStatus } from '../../store';
import {
  contextSurgery,
  useContextSurgeryStore,
} from '../../stores/context-surgery-store';
import { usePrivacyMode, useRedact } from '../../stores/privacy-store';
import { useExpandSubagent } from '../../stores/subagent-expand-store';
import { PatchView } from '../patch-view';
import { CodeBlock } from '../code-block';
import { CtxMenu, type ContextMenuItem } from '../ui/ctx-menu';
import { ContextEditorDialog } from '../ui/context-editor-dialog';
import { Tooltip } from '../ui/tooltip';
import {
  CONTEXT_EDIT_DIALOG_SUBTITLE,
  cardMenuOf,
  type ContextOp,
} from './card-menu';
import { StopActions } from './stop-actions';
import {
  FILE_TOOLS,
  TOOL_ICONS,
  TOOL_LABELS,
  asRecord,
  changesOf,
  childCalls,
  editsOf,
  oneLine,
  splitPath,
  statusClass,
  summarize,
  toolDuration,
  toolFullText,
  toolTarget,
  type PathLabel,
} from './tool-display';
import {
  SUBAGENT_TITLE,
  SubagentCalls,
  cleanReport,
  resolveSubagentCard,
  subagentPrompt,
  subagentSchedulingText,
  type SubagentDetailsView,
} from './subagent-calls';
import { WriteStream, writeLineBadge } from './write-stream';
import { CommandStream } from './command-stream';
import { RunningBadge } from './running-badge';
import { ToolImages } from './tool-images';
import type { ToolImageRef } from '../../../../shared/protocol';
import './exec-block-view.scss';

interface ToolCallViewProps {
  /** The runtime's record of this call; absent while the model is still producing it. */
  tool?: ToolExec;
  name: string;
  args?: unknown;
  /**
   * Raw argument text of a call the model is still producing (see
   * `useStreamingToolArgs`). The runtime has not started executing it yet, so a card with
   * one is a preview rather than a live call.
   */
  partialArgs?: string;
  /**
   * The session's whole tool map. A card needs it to look up the calls this tool
   * made through `ctx.executeTool()` — subagent commands, codemode calls.
   */
  tools?: Record<string, ToolExec>;
}

interface NestedView {
  /** Non-null when this tool is a subagent call (recognised by its `details`). */
  subagent: SubagentDetailsView | null;
  /** Calls this tool made, in arrival order. */
  nested: ToolExec[];
  tools: Record<string, ToolExec>;
  report?: string;
  nestedComplete?: boolean;
  /** False for a list that came back from the runtime's persisted record. */
  outputsStored: boolean;
  /**
   * The preference that holds a finished child's card open (`amulet.expandSubagent`), handed to the body so its
   * thinking rows agree with the header above them instead of folding the answer back behind a click.
   */
  expandSubagent: boolean;
}

/** What a card states about what the model reads. The card itself always shows the real output. */
const CTX_BADGE: Record<NonNullable<ToolExec['ctxEdit']>['kind'], string> = {
  omitted: 'Omitted from context',
  replaced: 'Edited in context',
  applying: 'Hiding from context…',
  failed: 'Could not edit',
};

function ContextBadge({ edit }: { edit: NonNullable<ToolExec['ctxEdit']> }) {
  const tip =
    edit.kind === 'failed'
      ? edit.error || 'The runtime refused this edit.'
      : edit.kind === 'replaced'
        ? `The model now reads: ${edit.replacementText?.trim() || '(empty)'}`
        : 'The model no longer reads this output. The transcript still shows what really happened.';
  return (
    <Tooltip
      content={
        edit.preCompaction
          ? 'This message was already summarised out of the context by compaction — use Compact instead.'
          : tip
      }
      side="bottom"
      align="end">
      <span className={`exec-ctx-badge is-${edit.kind}`}>
        {CTX_BADGE[edit.kind]}
      </span>
    </Tooltip>
  );
}

/**
 * The card's context menu: hide this output from the model, replace its text, or undo either.
 *
 * A child component rather than part of {@link ExecBlock} on purpose: it reads the shared chat state
 * (availability, streaming, in-flight), and cards are rebuilt from every streamed delta — so the reads
 * that move with the run belong to the small node allowed to re-render, not to the card the timeline
 * compares by identity.
 */
function CardMenu({ tool }: { tool: ToolExec }) {
  const state = useChatState();
  const inFlight = useContextSurgeryStore((s) => s.inFlight[tool.toolCallId]);
  const privacyMode = usePrivacyMode();
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState(false);
  // The live record rather than the one this card was rendered with: after a reload the badge that
  // history restored is what has to offer the way back.
  const current = state.tools[tool.toolCallId] ?? tool;
  const items = cardMenuOf({
    hasEdit: !!current.ctxEdit,
    streaming: state.streaming,
    available: state.bridge.available,
    inFlight,
  });
  if (!items.length) return null;

  const run = (op: ContextOp) => {
    // The dialog is a replace's confirmation step: in-flight starts when the text is really sent, so
    // cancelling cannot strand the card in a state nothing will ever clear.
    if (op === 'replace') {
      setEditing(true);
      return;
    }
    contextSurgery.setInFlight(tool.toolCallId, op);
    if (op === 'omit') actions.omitFromContext(tool.toolCallId);
    else actions.restoreContextEntry(tool.toolCallId);
  };
  const menu: ContextMenuItem[] = items.map((item) => ({
    label: item.label,
    disabled: item.disabled,
    separatorBefore: item.separatorBefore,
    onSelect: () => run(item.op),
  }));

  return (
    <>
      <Tooltip content="Context" side="bottom" align="end">
        {/* Its own button, outside the disclosure: opening a menu must not fold the card it is on. */}
        <button
          type="button"
          className="exec-action exec-ctx-trigger"
          aria-label="Context actions for this result"
          aria-haspopup="menu"
          aria-expanded={!!anchor}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            const box = e.currentTarget.getBoundingClientRect();
            setAnchor({ x: box.right, y: box.bottom + 4 });
          }}>
          <LuEllipsisVertical aria-hidden />
        </button>
      </Tooltip>
      {anchor && (
        <CtxMenu
          x={anchor.x}
          y={anchor.y}
          items={menu}
          id="card-menu"
          minWidth={216}
          onClose={() => setAnchor(null)}
        />
      )}
      {editing && (
        <ContextEditorDialog
          title="Edit what the model reads"
          subtitle={CONTEXT_EDIT_DIALOG_SUBTITLE}
          initial={current.resultText ?? ''}
          privacyNote={
            privacyMode
              ? 'Privacy mode is on: the chat may be censoring this output on screen, but the text below is what the model will be given.'
              : undefined
          }
          onCancel={() => setEditing(false)}
          onConfirm={(text) => {
            setEditing(false);
            contextSurgery.setInFlight(tool.toolCallId, 'replace');
            actions.replaceContextContent(tool.toolCallId, text);
          }}
        />
      )}
    </>
  );
}

/**
 * Memoised on the default shallow compare, which is exactly what the reducer feeds it: a streamed
 * delta rebuilds one content block and leaves every other prop referentially equal, so a card whose
 * call is not the one typing keeps its arguments, output and nested rows unrendered instead of
 * rebuilding them once per token. The reads that *do* move with the run live in {@link CardMenu}.
 */
export const ExecBlock = memo(ExecBlockView);

function ExecBlockView({
  tool,
  name,
  args,
  partialArgs,
  tools,
}: ToolCallViewProps) {
  // While the model is still typing the call, the arguments on screen are the ones
  // recovered from the streamed JSON buffer, and `typing` is the matching state of that
  // same frame. Once the runtime reports the call, its parsed arguments take over.
  const { args: streamedArgs, typing } = useStreamingToolArgs(partialArgs);
  const expandSubagent = useExpandSubagent();
  const redact = useRedact();
  const effectiveArgs = asRecord(tool?.args ?? args ?? streamedArgs);
  const status: ToolStatus = tool?.status ?? 'running';
  const running = status === 'running';
  const result = redact(tool?.resultText ?? '');
  // The follow is driven by the bytes that arrived, not by their censored rendering: flipping
  // Privacy mode rewrites the text and would otherwise look like new output and yank the card down.
  const resultBytes = tool?.resultText?.length ?? 0;
  const isError = tool?.isError ?? false;

  // A subagent card is identified by the `details` payload the tool reports, not by
  // its name, so a renamed or third-party subagent tool still renders correctly.
  const subagent = resolveSubagentCard(name, tool?.details, effectiveArgs);
  // The batch this call was admitted into, when the runtime reported one: the chip the header wears
  // beside the title while a batch runs, and the one figure that says why several cards move at once.
  // Empty on an older payload — the card wears no badge rather than a mode it was never told.
  const scheduling = subagent ? subagentSchedulingText(subagent) : '';
  // Images the call returned, still only as references: the tiles fetch their bytes when
  // (and only when) the reader opens the card.
  const images = tool?.images;
  const toolCallId = tool?.toolCallId ?? '';
  // The task is what identifies a subagent call, and until now it had no home in the
  // card at all: the header shows one line of it, the tooltip and the copy button the
  // whole text.
  const prompt = subagent ? subagentPrompt(effectiveArgs, subagent) : '';
  // A `read` names its line window too (see `readLineRange`), and it travels with the file name so a
  // squeezed row still says which window of which file it is.
  const summary = prompt || toolTarget(name, effectiveArgs);
  const nested = childCalls(tool, tools);
  const report = subagent
    ? (subagent.report ??
      (running ? undefined : cleanReport(result) || undefined))
    : undefined;
  const view: NestedView = {
    subagent,
    nested,
    tools: tools ?? {},
    report,
    nestedComplete: tool?.nestedComplete,
    outputsStored: !tool?.nestedFromRecord,
    expandSubagent,
  };

  // Whether pi is really executing this call right now. A card built from a tool call
  // the runtime never reported on — one a sequential batch skipped, an `unfinished`
  // record reloaded from history — has no clock, and giving it a Stop button would
  // abort whatever the agent happens to be running instead.
  const live =
    running && (tool?.startedAt != null || subagent?.elapsedMs != null);

  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(
    null,
  );
  // A finished call folds, because the transcript is the parent's conversation and a child's report is its appendix.
  // The one exception is the opt-in (`amulet.expandSubagent`, menu: **Uncollapse subagents**): a run that delegated
  // work should not ask the reader to open every card it left behind. A click on a header overrides either reading,
  // which is what `expandedOverride` is for.
  const defaultExpanded =
    status !== 'done' || isError || (!!subagent && expandSubagent);
  const expanded = expandedOverride ?? defaultExpanded;
  // A collapsed card does not mount its body. The 0fr grid clips the body from view but
  // leaves it in layout, and a streaming transcript relays out every frame — paid per
  // frame for reports, thought trails and whole file bodies nobody can see (a long
  // session measured 35% renderer CPU on exactly that). Once a card has opened — by
  // click or by the find bar revealing bodies for its DOM search — its body stays
  // mounted, because the grid wrapper animates the collapse and wants a body to fold.
  const revealed = useRevealedByFind();
  const [everOpened, setEverOpened] = useState(expanded);
  useEffect(() => {
    if (expanded) setEverOpened(true);
  }, [expanded]);
  const bodyMounted = expanded || revealed || everOpened;
  const now = useTickingClock(live);
  const { copied, copy } = useCopyFeedback();

  // A terminal call is the only one whose result arrives in pieces: pi streams the output of a
  // running `bash` on `tool_execution_update` and reports nothing at all for the other tools
  // (`docs/pintra-fork.md`). The newest line is the point of a running command, so the card body
  // follows it — in the same scroll layer that carries the command above it, which is why the
  // preview phase is left to the command box's own follow. `live`, not merely `running`, because
  // a call the runtime never reported on has no output coming and reads from its head.
  const followOutput = name === 'bash' && live && !typing;
  const scroller = useStickToBottom<HTMLDivElement>(resultBytes, followOutput);
  // That layer outlives the run, so it has to be handed back: a card that had been following
  // its output would otherwise reopen parked at the end of it, where a finished call reads from
  // its command down.
  const hadFollowed = useRef(false);
  useLayoutEffect(() => {
    const el = scroller.ref.current;
    if (!el) return;
    if (followOutput) {
      hadFollowed.current = true;
      return;
    }
    if (hadFollowed.current) {
      hadFollowed.current = false;
      el.scrollTop = 0;
    }
  }, [followOutput]);

  const Icon = subagent ? LuBot : (TOOL_ICONS[name] ?? LuWrench);
  const label = subagent ? SUBAGENT_TITLE : (TOOL_LABELS[name] ?? name);
  // The path a card names its call by is shown whole (see `splitPath`): a transcript of one real
  // session is full of files sharing a basename. Only when the row runs out of room does the
  // directory take the ellipsis, and the file name is the half that keeps its characters.
  const headerTarget: PathLabel =
    summary && !subagent && FILE_TOOLS.has(name)
      ? splitPath(summary)
      : { dir: '', file: subagent ? oneLine(summary) : summary };
  // Elapsed time on every card, counting live while the call runs (from its own
  // `startedAt`, or from the subagent's `elapsedMs` progress field when it has one).
  const duration = toolDuration(tool, now, subagent?.elapsedMs);
  const writeContent =
    name === 'write' && typeof effectiveArgs.content === 'string'
      ? effectiveArgs.content
      : '';
  // A write is the one call whose argument is a whole artefact, so the card counts it: the
  // figure grows while the body streams and then describes the file. Nothing is claimed
  // about a call that failed. Counted in a memo — the streamed body is re-parsed per
  // rendered frame, and a whole-file line count has no business running on the renders that
  // add nothing to it.
  const hasSubagent = subagent != null;
  const writeCount = useMemo(
    () =>
      name === 'write' && !hasSubagent && !isError
        ? writeLineBadge(writeContent)
        : '',
    [name, hasSubagent, isError, writeContent],
  );
  // The untruncated command, path or task: the header ellipsizes it, so this is the
  // only way to hand a long value to a shell elsewhere. While the model is still typing
  // the arguments there is nothing worth copying out of them yet.
  const copyText = typing ? '' : prompt || toolFullText(name, effectiveArgs);
  const copyHint =
    subagent && prompt
      ? 'prompt'
      : FILE_TOOLS.has(name)
        ? 'path'
        : name === 'bash'
          ? 'command'
          : 'arguments';
  const toggle = () => setExpandedOverride(!expanded);

  return (
    <div
      className={`exec-block ${statusClass(status)}${isError ? ' error' : ''}${name === 'write' ? ' exec-write' : ''}${images?.length ? ' exec-has-image' : ''}${subagent ? ' exec-subagent' : ''}`}
      // The transcript's right-click menu resolves its target from the DOM, exactly the way it finds
      // the markdown unit a Quote has to come back from.
      {...(tool ? { 'data-tool-call-id': tool.toolCallId } : {})}
      {...(expanded ? ({ open: true } as Record<string, unknown>) : {})}>
      <div className="exec-header">
        {/* The disclosure is the summary, not the whole row: the row also carries the
            action buttons, and nesting them in a `role="button"` row would hide them
            from assistive tech. On a subagent card the hover tooltip on that same
            surface carries the task in full, which has nowhere else to be read. */}
        <Tooltip
          content={subagent ? prompt : ''}
          side="bottom"
          align="start"
          gap={4}
          hoverOpenDelay={200}
          className="subagent-prompt-tip">
          <button
            type="button"
            className="exec-summary"
            aria-expanded={expanded}
            onClick={toggle}
            title={subagent ? undefined : summary || undefined}>
            <Icon className="exec-type-icon" aria-hidden />
            <span className="exec-name">{label}</span>
            {summary && (
              <span className="exec-summary-text">
                {headerTarget.dir && (
                  <span className="exec-summary-dir">{headerTarget.dir}</span>
                )}
                <span className="exec-summary-file">{headerTarget.file}</span>
              </span>
            )}
          </button>
        </Tooltip>
        {scheduling && (
          <span className="exec-schedule-badge">{scheduling}</span>
        )}
        {(duration || copyText || live || writeCount || tool) && (
          <span className="exec-actions">
            {writeCount && (
              <span className="exec-write-counts">{writeCount}</span>
            )}
            {duration && <span className="tool-duration">{duration}</span>}
            {copyText && (
              <Tooltip
                content={copied ? 'Copied' : `Copy ${copyHint}`}
                side="bottom"
                align="end">
                <button
                  type="button"
                  className={`exec-action ctl-card-copy${copied ? ' is-copied' : ''}`}
                  aria-label={copied ? 'Copied' : `Copy the ${copyHint}`}
                  onClick={() => copy(copyText)}>
                  {copied ? <LuCheck aria-hidden /> : <LuCopy aria-hidden />}
                </button>
              </Tooltip>
            )}
            {live && toolCallId && (
              <StopActions
                toolCallId={toolCallId}
                name={name}
                live={live}
                run={subagent != null}
              />
            )}
            {tool && <CardMenu tool={tool} />}
          </span>
        )}
        {tool?.ctxEdit && <ContextBadge edit={tool.ctxEdit} />}
        <span className="exec-chevron" aria-hidden>
          <LuChevronRight />
        </span>
      </div>
      {/* The wrapper stays mounted so collapsing can animate: the grid drives the height
          transition and the scroll layer keeps output scrollable; only the body inside
          is mounted on demand (see `bodyMounted`). */}
      <div className="exec-content-wrap" aria-hidden={!expanded}>
        <div className="exec-content">
          <div
            className="exec-scroll"
            ref={scroller.ref}
            onScroll={scroller.onScroll}>
            {bodyMounted && (
              <ToolBody
                name={name}
                args={effectiveArgs}
                result={result}
                status={status}
                isError={isError}
                view={view}
                typing={typing}
                images={images}
                toolCallId={toolCallId}
                expanded={expanded}
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

interface BodyProps {
  name: string;
  args: Record<string, unknown>;
  result: string;
  status: ToolStatus;
  isError: boolean;
  view: NestedView;
  /** True while the model is still typing the arguments of this call. */
  typing: boolean;
  /** Images from the result, without their bytes. */
  images?: ToolImageRef[];
  toolCallId: string;
  /** The card's disclosure state, which decides whether the bytes get fetched. */
  expanded: boolean;
}

function ToolBody({
  name,
  args,
  result,
  status,
  isError,
  view,
  typing,
  images,
  toolCallId,
  expanded,
}: BodyProps) {
  const redact = useRedact();
  const imageTiles = images?.length ? (
    <ToolImages toolCallId={toolCallId} images={images} expanded={expanded} />
  ) : null;
  // Any tool that ran other tools gets the same nested list, subagent or not.
  if (view.subagent || view.nested.length > 0) {
    return (
      <>
        {imageTiles}
        <SubagentCalls
          toolCallId={toolCallId}
          calls={view.nested}
          tools={view.tools}
          details={view.subagent ?? {}}
          report={view.report}
          status={status}
          complete={view.nestedComplete}
          outputsStored={view.outputsStored}
          expandSubagent={view.expandSubagent}
        />
      </>
    );
  }
  if (name === 'bash') {
    const command =
      typeof args.command === 'string'
        ? redact(String(args.command))
        : undefined;
    // A heredoc makes this argument a whole file, and only its end is arriving, so while the
    // model types it the card shows a followed tail window (`CommandStream`) instead of the head
    // of a command the reader cannot reach the end of. Once the command is typed the body reads
    // from its head again, and what moves from then on is the output — which the card follows.
    return (
      <>
        {command !== undefined &&
          (typing ? (
            <CommandStream command={command} />
          ) : (
            <pre className="exec-bash">$ {command}</pre>
          ))}
        {result && (
          <pre
            className={`exec-output exec-bash-out${isError ? ' exec-output-error' : ''}`}>
            {result}
          </pre>
        )}
        {!result && status === 'running' && (
          <RunningBadge text={typing ? 'Typing…' : 'Running…'} />
        )}
      </>
    );
  }
  if (name === 'edit') {
    // While the model is still typing the replacement, the last edit is by definition
    // unfinished, and a truncated `oldText` is not a deletion. pi defers its own edit
    // preview to `argsComplete` for the same reason: there is no honest diff yet.
    if (typing) {
      return <RunningBadge text="Writing replacement…" />;
    }
    return (
      <>
        <div className="exec-edit">
          <PatchView edits={editsOf(args)} />
        </div>
        {isError && result && (
          <pre className="exec-output exec-output-error">{result}</pre>
        )}
      </>
    );
  }
  if (name === 'read') {
    if (images?.length && !isError) {
      // The image *is* the result; pi's note ("Read image file [image/png]", plus any
      // resize hint) stays underneath it as the caption.
      return (
        <>
          {imageTiles}
          {result && <pre className="exec-output exec-read-note">{result}</pre>}
        </>
      );
    }
    if (result && !isError) {
      return (
        <CodeBlock
          code={result}
          path={summarize('read', args)}
          className="exec-output exec-output-code"
        />
      );
    }
    if (result) {
      return <pre className="exec-output exec-output-error">{result}</pre>;
    }
    return status === 'running' ? (
      <RunningBadge text={typing ? 'Typing…' : 'Reading…'} />
    ) : null;
  }
  if (name === 'write' && typeof args.content === 'string') {
    // A running write is the stream itself: pi reports nothing while the tool runs, so the
    // call's own arguments are all of the file there is — shown as the additions-only body
    // the finished card will show, newest line kept in view.
    if (status === 'running') {
      return <WriteStream content={args.content} streaming={typing} />;
    }
    return (
      <>
        <div className="exec-write">
          <PatchView edits={changesOf(name, args)} />
        </div>
        {isError && result && (
          <pre className="exec-output exec-output-error">{result}</pre>
        )}
      </>
    );
  }
  return (
    <>
      {imageTiles}
      {Object.keys(args).length > 1 && (
        <pre className="exec-args">{redact(JSON.stringify(args, null, 2))}</pre>
      )}
      {result ? (
        <pre className={`exec-output${isError ? ' exec-output-error' : ''}`}>
          {result}
        </pre>
      ) : status === 'running' ? (
        <RunningBadge text={typing ? 'Typing…' : 'Running…'} />
      ) : null}
    </>
  );
}
