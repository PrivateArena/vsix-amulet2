/**
 * Reading of the subagent tool's `details` payload.
 *
 * pi's subagent tool (`ctx.executeTool()` runner) reports its progress as
 * `tool_execution_update.partialResult.details` while it runs and again on
 * `tool_execution_end.result.details`. The shape is the runtime extension's own —
 * typed as `unknown` in the protocol — so it is narrowed here and nowhere else.
 */
import { asRecord, formatDuration, oneLine } from '../tool-display';
import { formatTokens } from '../../../utils/format';
import { redactText } from '../../../stores/privacy-store';
import type {
  SubagentArtifactKind,
  SubagentContextUsage,
  SubagentStream,
  Usage,
} from '../../../../../shared/protocol';

// The wire mirror of the producer's `StreamProgress` lives in `shared/protocol.ts` (protocol first, per
// repo convention); it is re-exported here so the reader, the rate maths and the tests name one type.
export type {
  SubagentArtifactKind,
  SubagentContextUsage,
  SubagentStream,
  Usage,
} from '../../../../../shared/protocol';

/** Card header text while the child runs; the role name goes in the meta line. */
export const SUBAGENT_TITLE = 'Launch Subagent';

/**
 * What the child is doing right now, as pi-subagent itself reports it.
 *
 * `finalReport` is the one the card is asked about: the run's guaranteed-report turn, where the child is
 * writing the answer rather than working. `writing` is the weaker statement that a message is arriving with
 * no tool call in it yet, which is what a running child looks like from the inside and is honest either way.
 * Absent on a runtime that predates the field.
 */
export type SubagentPhase = 'thinking' | 'writing' | 'calling' | 'finalReport';

/**
 * How the pi runtime scheduled this call when it admitted it: `"parallel"` means the model may issue
 * several subagent calls in one message and they run together (up to `maxConcurrent` of them);
 * `"sequential"` means one child at a time. Absent on a runtime that predates the field — the card
 * wears no badge rather than a mode it was never told.
 */
export type SubagentExecutionMode = 'parallel' | 'sequential';

/** One turn of the child's reasoning. The turn number is what places it against the call list. */
export interface SubagentReasoningTurn {
  turn: number;
  text: string;
}

/**
 * What the child's model has produced, and the time it spent producing it.
 *
 * pi-subagent sums `usage.output` and the per-response `durationMs` of every response that reported both, so
 * the pair always describes the same set of calls. This is the only speed a subagent card can be drawn from:
 * `tokens` is the whole bill (prompts re-sent every turn included) and `elapsedMs` is wall clock (the child's
 * tool calls included), and neither is how fast the model writes. See {@link subagentMetaLine} for where the
 * ratio lands, and `subagent-rate.ts` for the maths.
 */
export interface SubagentGenerated {
  outputTokens: number;
  ms: number;
}

/** How the footer states the run's state, and what colour it states it in. */
export interface SubagentStatus {
  text: string;
  tone: 'working' | 'report' | 'done' | 'stopped' | 'failed';
}

export interface SubagentDetailsView {
  /** Role display name, e.g. `Explore` or `General Purpose`. */
  title?: string;
  /** The task, one line. */
  subtitle?: string;
  /** `running` | `queued` | `completed` | `stopped` | `aborted` | `error`. */
  status?: string;
  /** Terminal outcome: `done` | `timeout` | `maxTurns` | `aborted` | `error` … */
  exit?: string;
  /** The child's final report. Only present once it settles. */
  report?: string;
  model?: string;
  /** Pre-formatted token total, e.g. `4.2k token` (empty string when unknown). */
  tokens?: string;
  turns?: number;
  toolCalls?: number;
  /** The run's production counters. Absent on a runtime that predates them, which means no speed to show. */
  generated?: SubagentGenerated;
  /**
   * The response that is streaming *right now* — the live sibling of {@link generated}, part-estimated and
   * saying so (the mirror and every field are documented in `shared/protocol.ts`). Absent between responses,
   * and always absent on a settled card: a finished run has nothing in flight.
   */
  stream?: SubagentStream;
  /**
   * The child's bill, summed over the responses it has FINISHED — reported from the first one on, so a
   * running card can show a growing cost. `tokens` is the same figure pre-formatted; {@link subagentTokensText}
   * reads both. Absent until the first response ends.
   */
  usage?: Usage;
  /**
   * How full the child's own context window is — the room a run has left, since a child cannot compact. Not the
   * bill above it: `usage` re-counts a prompt sent every turn, this counts the context once (`context-usage.ts` in
   * pi-subagent). Absent on an older runtime, which is no figure to print rather than an empty window.
   */
  contextUsage?: SubagentContextUsage;
  /** Name of the tool the child is calling right now, for the live line. */
  activity?: string;
  elapsedMs?: number;
  /** Live phase, while the run is going. Absent on an older pi-subagent. */
  phase?: SubagentPhase;
  /**
   * The batch scheduling in force when this call was admitted — the header badge's mode. The roster
   * below only travels with `"parallel"`; all three are absent on an older runtime, which is no badge.
   */
  executionMode?: SubagentExecutionMode;
  /** When `executionMode` is `"parallel"`: how many children may run at once — the badge's denominator. */
  maxConcurrent?: number;
  /**
   * When `executionMode` is `"parallel"`: how many subagent runs were active at admission, this one
   * included — the badge's numerator.
   */
  activeRuns?: number;
  /**
   * What the child was thinking, turn by turn — a **bounded** view (pi-subagent keeps the newest turns and
   * says so in {@link reasoningTruncated}). The transcript behind {@link childSessionFile} is the complete
   * record, and thinking costs no budget, which is why it is worth showing and not worth shipping whole.
   */
  reasoning?: SubagentReasoningTurn[];
  reasoningTruncated?: boolean;
  /** The child's own transcript: whole conversation, whole thinking. Reported as soon as it exists. */
  childSessionFile?: string;
  /** pi-subagent's harness log of this run (`subagent.debugLog`). */
  turnLogFile?: string;
  /**
   * The run's report spilled as markdown beside the child transcript (`<transcript>.report.md`), kept for the
   * human to audit. **Settled runs only**: `progressDetails` never reports it — pi-subagent writes it in
   * `composeResult` — so a live card shows no report link, and an older runtime that spills none shows none.
   */
  reportFile?: string;
  /**
   * The human's own sentence, set when a client stopped this run through the subagent stop API rather than
   * letting it report. Its presence is the fact the card needs — that *they* ended it, not that it failed.
   */
  stoppedBy?: string;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0
    ? value
    : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/** A one-line string field: the header shows `subtitle` in a single ellipsized row. */
function line(value: unknown): string | undefined {
  const text = str(value);
  return text ? oneLine(text) : undefined;
}

function bool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

/**
 * The generation counters, narrowed. A payload that names only one half is not a rate, and a card must not
 * invent the missing one — so anything incomplete reads as "no speed reported".
 */
function generatedOf(value: unknown): SubagentGenerated | undefined {
  const raw = asRecord(value);
  const outputTokens = num(raw.outputTokens);
  const ms = num(raw.ms);
  if (outputTokens == null || ms == null) return undefined;
  return { outputTokens: Math.max(0, outputTokens), ms: Math.max(0, ms) };
}

/**
 * The response in flight, narrowed. The clock and the token count are what the live rate divides, and
 * `estimated` is what says whether that count is the provider's or the character estimate's — a payload that
 * does not classify its own number is not one the card may print, so a missing or non-boolean `estimated`,
 * like a missing clock or count, reads as "no stream" rather than as a half-invented sample. The soft fields
 * (`decodeMs`, `channel`, `tool`, `tail`) degrade to absent on their own: an unknown channel is a card that
 * prints nothing, not a card that guesses where the tail belongs.
 */
function streamOf(value: unknown): SubagentStream | undefined {
  const raw = asRecord(value);
  const turn = num(raw.turn);
  const ms = num(raw.ms);
  const chars = num(raw.chars);
  const outputTokens = num(raw.outputTokens);
  const estimated = bool(raw.estimated);
  if (
    turn == null ||
    ms == null ||
    chars == null ||
    outputTokens == null ||
    estimated === undefined
  ) {
    return undefined;
  }
  const decodeMs = num(raw.decodeMs);
  const channel = raw.channel;
  return {
    turn: Math.max(0, turn),
    ms: Math.max(0, ms),
    ...(decodeMs != null ? { decodeMs: Math.max(0, decodeMs) } : {}),
    chars: Math.max(0, chars),
    outputTokens: Math.max(0, outputTokens),
    estimated,
    ...(channel === 'thinking' || channel === 'text' || channel === 'toolCall'
      ? { channel }
      : {}),
    ...(str(raw.tool) ? { tool: str(raw.tool) } : {}),
    ...(str(raw.tail) ? { tail: str(raw.tail) } : {}),
  };
}

/**
 * The child's running bill, narrowed. The five token fields all have to be numbers — a half-shaped `Usage`
 * is not a bill, and the footer says nothing rather than a wrong total. `cost` is kept only when it is
 * complete, for the same reason.
 */
function usageOf(value: unknown): Usage | undefined {
  const raw = asRecord(value);
  const input = num(raw.input);
  const output = num(raw.output);
  const cacheRead = num(raw.cacheRead);
  const cacheWrite = num(raw.cacheWrite);
  const totalTokens = num(raw.totalTokens);
  if (
    input == null ||
    output == null ||
    cacheRead == null ||
    cacheWrite == null ||
    totalTokens == null
  ) {
    return undefined;
  }
  const usage: Usage = {
    input: Math.max(0, input),
    output: Math.max(0, output),
    cacheRead: Math.max(0, cacheRead),
    cacheWrite: Math.max(0, cacheWrite),
    totalTokens: Math.max(0, totalTokens),
  };
  const reasoning = num(raw.reasoning);
  if (reasoning != null) usage.reasoning = Math.max(0, reasoning);
  const cost = asRecord(raw.cost);
  const costParts = [
    num(cost.input),
    num(cost.output),
    num(cost.cacheRead),
    num(cost.cacheWrite),
    num(cost.total),
  ];
  if (costParts.every((part) => part != null)) {
    usage.cost = {
      input: costParts[0] as number,
      output: costParts[1] as number,
      cacheRead: costParts[2] as number,
      cacheWrite: costParts[3] as number,
      total: costParts[4] as number,
    };
  }
  return usage;
}

/**
 * How full the child's window is, narrowed.
 *
 * The denominator is the half that cannot be missing: a payload with no window is a numerator with nothing to
 * compare it against, and "45 000 tokens" means nothing about a limit the card does not know. The two nullable
 * halves degrade together — pi-subagent sends `tokens: null` and `percent: null` for a context it cannot count
 * yet, and a payload that reports a count with no percent gets the division pi itself would have done, which is
 * arithmetic on reported figures rather than an invented state.
 */
function contextOf(value: unknown): SubagentContextUsage | undefined {
  const raw = asRecord(value);
  const contextWindow = num(raw.contextWindow);
  if (contextWindow == null || contextWindow <= 0) return undefined;
  const tokens = num(raw.tokens);
  if (tokens == null) return { tokens: null, contextWindow, percent: null };
  const reported = num(raw.percent);
  return {
    tokens: Math.max(0, tokens),
    contextWindow,
    percent:
      reported != null
        ? Math.max(0, reported)
        : Math.round((Math.max(0, tokens) / contextWindow) * 100),
  };
}

/** An unknown string is not a phase: a card must not invent a state the runtime never reported. */
function phaseOf(value: unknown): SubagentPhase | undefined {
  return value === 'thinking' ||
    value === 'writing' ||
    value === 'calling' ||
    value === 'finalReport'
    ? value
    : undefined;
}

/** An unknown string is not a scheduling mode: a card must not invent a mode the runtime never reported. */
function modeOf(value: unknown): SubagentExecutionMode | undefined {
  return value === 'parallel' || value === 'sequential' ? value : undefined;
}

/** A roster count: a positive number, or nothing. A half-count is not a figure the badge may print. */
function countOf(value: unknown): number | undefined {
  const n = num(value);
  return n != null && n > 0 ? n : undefined;
}

/**
 * The reasoning trail, narrowed. Each entry needs a thought and a turn to belong to; anything else is
 * dropped rather than rendered, because a row that opens onto nothing is a control that reads as broken.
 */
function reasoningOf(
  value: unknown,
): { turns: SubagentReasoningTurn[]; truncated: boolean } | undefined {
  const trail = asRecord(value);
  const entries = trail.turns;
  if (!Array.isArray(entries)) return undefined;
  const turns = entries.flatMap((entry) => {
    const raw = asRecord(entry);
    const text = str(raw.text);
    const turn = num(raw.turn);
    return text ? [{ turn: turn ?? 0, text }] : [];
  });
  return turns.length
    ? { turns, truncated: bool(trail.truncated) === true }
    : undefined;
}

/**
 * Narrow an arbitrary `details` payload to a subagent card, or null when the
 * payload is not one. Markers: the `pendant` display block, a `report`, a child
 * session id, or the `{displayName, role}` pair the extension always sends.
 */
export function readSubagentDetails(
  details: unknown,
): SubagentDetailsView | null {
  const raw = asRecord(details);
  const pendant = asRecord(raw.pendant);
  const looksLikeSubagent =
    Object.keys(pendant).length > 0 ||
    str(raw.report) !== undefined ||
    str(raw.childSessionId) !== undefined ||
    (str(raw.displayName) !== undefined && str(raw.role) !== undefined);
  if (!looksLikeSubagent) return null;
  const reasoning = reasoningOf(raw.reasoning);
  const executionMode = modeOf(raw.executionMode);
  // The roster only exists under parallel scheduling: a count that arrived beside another mode — or
  // no mode at all — is not a figure this card may print, the same silence as an unreadable field.
  const maxConcurrent =
    executionMode === 'parallel' ? countOf(raw.maxConcurrent) : undefined;
  const activeRuns =
    executionMode === 'parallel' ? countOf(raw.activeRuns) : undefined;

  return {
    title: str(pendant.title) ?? str(raw.displayName),
    subtitle: line(pendant.subtitle) ?? line(raw.task) ?? line(raw.description),
    status: str(raw.status),
    exit: str(raw.exit),
    report: str(raw.report),
    model: str(raw.model) ?? str(raw.modelName),
    tokens: str(raw.tokens),
    turns: num(raw.turns),
    toolCalls: num(raw.toolCalls),
    generated: generatedOf(raw.generated),
    stream: streamOf(raw.stream),
    usage: usageOf(raw.usage),
    contextUsage: contextOf(raw.contextUsage),
    activity: str(raw.activity),
    phase: phaseOf(raw.phase),
    executionMode,
    maxConcurrent,
    activeRuns,
    elapsedMs: num(raw.elapsedMs),
    reasoning: reasoning?.turns,
    reasoningTruncated: reasoning?.truncated,
    childSessionFile: str(raw.childSessionFile),
    turnLogFile: str(raw.turnLogFile),
    reportFile: str(raw.reportFile),
    stoppedBy: str(raw.stoppedBy),
  };
}

/** Whether a tool name belongs to the subagent family (built-in and extension tools). */
export function isSubagentTool(name: string): boolean {
  return name === 'subagent' || name === 'task' || name === 'launch_subagent';
}

/**
 * The task the main agent handed the child, untruncated.
 *
 * The card header only has room for one line of it, so this is what the hover
 * tooltip and the copy button carry. `args.task` is the built-in subagent tool's
 * own field (and the only place the full multi-line text ever appears); a fork may
 * name it `prompt` or `message`, and `details.subtitle` is the runtime's one-line
 * rendering of it, used when the arguments are not available.
 */
export function subagentPrompt(
  args: unknown,
  details?: SubagentDetailsView,
): string {
  const record = asRecord(args);
  for (const key of ['task', 'prompt', 'message', 'instruction']) {
    const text = str(record[key]);
    if (text) return redactText(text);
  }
  return redactText(details?.subtitle ?? '');
}

/**
 * Card view for any tool: the parsed `details` when this is a subagent result, a
 * name-based fallback while the arguments are still streaming (no `details` yet),
 * or null for every other tool.
 */
export function resolveSubagentCard(
  name: string,
  details: unknown,
  args: unknown,
): SubagentDetailsView | null {
  const parsed = readSubagentDetails(details);
  if (parsed) return parsed;
  if (!isSubagentTool(name)) return null;
  const prompt = subagentPrompt(args);
  return {
    subtitle: prompt ? oneLine(prompt) : undefined,
  };
}

/**
 * The bill the footer prints: the runtime's own pre-formatted string when it sent one, else the same
 * sentence computed from `details.usage` — which is how a running card grows while the child pays.
 * Mirrors `pi-subagent/card/details.ts::formatTokens`, so the two cards cannot print one figure two ways.
 */
export function subagentTokensText(details: SubagentDetailsView): string {
  if (details.tokens) return details.tokens;
  const total = details.usage?.totalTokens;
  if (total == null || total <= 0) return '';
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M token`;
  if (total >= 1000) return `${(total / 1000).toFixed(1)}k token`;
  return `${total} token`;
}

/**
 * The two tiers of window pressure, and the same thresholds the composer's context meter paints the parent at
 * (`input-bar/ctx-meter/context-stats.tsx`): a child approaching its wall and a parent approaching theirs should
 * look the same, because they mean the same thing to the reader — stop adding to it.
 */
export const CONTEXT_NEAR_PERCENT = 70;
export const CONTEXT_FULL_PERCENT = 90;

/** How loudly the footer states the window figure. */
export type SubagentContextTone = 'near' | 'full';

/**
 * `ctx 12.3k/200.0k (6%)` — the child's context as the composer's meter says the parent's: tokens used, tokens
 * available, the share between them. The reader has to be able to compare a child to its own session, which is
 * why this repeats the denominator instead of printing only the percent.
 *
 * Nothing when there is no reading, and nothing when the runtime reported a window it could not yet say anything
 * about: a figure beside a limit is the one number a card must never estimate. Unlike the bill ({@link
 * subagentTokensText}), which counts a prompt re-sent every turn, this counts the context once.
 */
export function subagentContextText(details: SubagentDetailsView): string {
  const usage = details.contextUsage;
  if (!usage || usage.tokens == null) return '';
  const percent =
    usage.percent ?? Math.round((usage.tokens / usage.contextWindow) * 100);
  return `ctx ${formatTokens(usage.tokens)}/${formatTokens(
    usage.contextWindow,
  )} (${percent}%)`;
}

/**
 * Which tone the window figure deserves, or null when it is the ordinary state of a run and needs no colour of
 * its own. Null also when there is nothing to warn about because nothing was reported — the same silence as a
 * runtime that sends no `contextUsage` at all.
 */
export function subagentContextTone(
  details: SubagentDetailsView,
): SubagentContextTone | null {
  const percent = details.contextUsage?.percent;
  if (percent == null) return null;
  if (percent >= CONTEXT_FULL_PERCENT) return 'full';
  if (percent >= CONTEXT_NEAR_PERCENT) return 'near';
  return null;
}

/**
 * A stream tail as the card can print it: one line with the whitespace collapsed, clipped from the
 * **front** when it is still too wide — on a live line the newest characters are the point, and a plain
 * end-clip (or a CSS ellipsis over the whole tail) would hide exactly those.
 */
export function subagentTailLine(text: string, maxChars = 200): string {
  const line = oneLine(text);
  if (!line) return '';
  return line.length <= maxChars
    ? line
    : `…${line.slice(line.length - maxChars)}`;
}

/**
 * The quiet half of the card footer: role, counters, speed, cost, model. The loud half — what the run is doing or
 * how it ended — is {@link subagentStatusOf}, which is why the exit and the current tool are not repeated here.
 *
 * `rateText` is the caller's measurement (see `subagent-rate.ts`), placed next to the elapsed time it belongs to
 * rather than after the model name, so the two numbers that describe *this moment* read together.
 */
export function subagentMetaLine(
  details: SubagentDetailsView,
  running: boolean,
  rateText = '',
): string {
  const parts: string[] = [];
  const role = details.title ?? details.status;
  if (role) parts.push(role);
  if (running) {
    if (details.turns != null) parts.push(`${details.turns} turns`);
    const elapsed = formatDuration(details.elapsedMs);
    if (elapsed) parts.push(elapsed);
  } else {
    // The one difference between a child that was stopped and a child that failed that the human can act on,
    // and it is otherwise invisible here: the note itself sits in the model-facing header, which `cleanReport`
    // strips out of the report the card shows. The sentence is not repeated back — they wrote it.
    if (details.stoppedBy) parts.push('stopped by you');
    if (details.turns != null) parts.push(`${details.turns} turns`);
    if (details.toolCalls != null) parts.push(`${details.toolCalls} tool uses`);
  }
  if (rateText) parts.push(rateText);
  const tokens = subagentTokensText(details);
  if (tokens) parts.push(tokens);
  if (details.model) parts.push(details.model);
  return redactText(parts.join(' · '));
}

/** The words the footer ends with, per terminal exit. An unknown exit says nothing rather than "failed". */
const EXIT_WORDS: Record<
  string,
  { text: string; tone: SubagentStatus['tone'] }
> = {
  done: { text: 'Done', tone: 'done' },
  aborted: { text: 'Stopped', tone: 'stopped' },
  timeout: { text: 'Timed out', tone: 'stopped' },
  maxTurns: { text: 'Out of turns', tone: 'stopped' },
  callLimit: { text: 'Out of tool calls', tone: 'stopped' },
  overflow: { text: 'Context full', tone: 'stopped' },
  error: { text: 'Failed', tone: 'failed' },
};

/** Same rule for a payload that reports a `status` but no `exit` (a stopped or completed older runtime). */
const STATUS_WORDS: Record<
  string,
  { text: string; tone: SubagentStatus['tone'] }
> = {
  completed: { text: 'Done', tone: 'done' },
  stopped: { text: 'Stopped', tone: 'stopped' },
  aborted: { text: 'Stopped', tone: 'stopped' },
  error: { text: 'Failed', tone: 'failed' },
  queued: { text: 'Queued', tone: 'working' },
};

/**
 * The state the footer leads with, in its own colour: which half of the run the human is looking at while
 * it goes on, and how it ended once it does not.
 *
 * While the run is live this answers the two questions the card used to leave open — is the child still
 * working, or is it already writing what it found? — and the report is the interesting half, so the phase
 * that means "answer arriving" gets its own tone. On a settled run the exit is restated in words a human
 * reads, because `timeout` and `maxTurns` are otherwise two tokens nobody recognises at a glance.
 *
 * Returns null when the payload names neither: a card with no state to report shows the stats alone rather
 * than a guess.
 */
export function subagentStatusOf(
  details: SubagentDetailsView,
  running: boolean,
): SubagentStatus | null {
  if (running) {
    switch (details.phase) {
      case 'finalReport':
        return { text: 'Writing the final report…', tone: 'report' };
      case 'writing':
        return { text: 'Writing…', tone: 'report' };
      case 'calling':
        return { text: callingText(details.activity), tone: 'working' };
      case 'thinking':
        return { text: 'Thinking…', tone: 'working' };
      default:
        // No phase reported: the tool the child was last seen calling is all the runtime will say.
        return { text: callingText(details.activity), tone: 'working' };
    }
  }
  const word =
    (details.exit && EXIT_WORDS[details.exit]) ||
    (details.status && STATUS_WORDS[details.status]);
  return word ? { ...word, text: redactText(word.text) } : null;
}

function callingText(activity: string | undefined): string {
  return activity && activity !== 'thinking'
    ? `Calling ${activity}…`
    : 'Working…';
}

/**
 * The chip the card's header wears: how the runtime scheduled this call when it admitted it.
 *
 * `parallel 2/3` — the numerator: the runs that were active at admission (`activeRuns`); the
 * denominator: how many may run at once (`maxConcurrent`) — when the payload reported the pair;
 * `parallel` when the mode arrived without the roster; `sequential` for one child at a time. Nothing
 * when the payload names no mode (a runtime that predates the field): a card never invents a mode,
 * the same silence as every other field it was not told.
 */
export function subagentSchedulingText(
  details: SubagentDetailsView,
): string {
  if (details.executionMode === 'sequential') return 'sequential';
  if (details.executionMode !== 'parallel') return '';
  const active = details.activeRuns;
  const max = details.maxConcurrent;
  return active != null && max != null
    ? `parallel ${active}/${max}`
    : 'parallel';
}

/**
 * Which of the three files a run may be opened on, in the order the footer shows them — and only those the
 * runtime actually named. The card offers a link per entry and nothing else: a path it was not told about is
 * a link that would fail, and the whole point of the reader is that it never invents a state
 * (PROJECT_OVERVIEW.webview.md, Domain Rules — "What a subagent card is allowed to know"). The click carries the kind, never the path, and the
 * host resolves that pair against the paths it recorded itself.
 */
export function subagentArtifacts(
  details: SubagentDetailsView,
): SubagentArtifactKind[] {
  const kinds: SubagentArtifactKind[] = [];
  if (details.childSessionFile) kinds.push('transcript');
  if (details.turnLogFile) kinds.push('runLog');
  if (details.reportFile) kinds.push('report');
  return kinds;
}

/**
 * Strip the model-facing wrapper the subagent tool puts around its result text —
 * a leading `[subagent … · 55 turns · …]` block plus `model:`/`transcript:` lines —
 * leaving the report itself.
 */
export function cleanReport(text: string): string {
  const trimmed = text.trim();
  if (!/^\[\s*subagent/i.test(trimmed)) return trimmed;
  const end = trimmed.indexOf('\n\n');
  return end > 0 ? trimmed.slice(end + 2).trim() : trimmed;
}
