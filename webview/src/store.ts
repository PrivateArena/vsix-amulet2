import type {
  AppMessage,
  AssistantStreamEvent,
  Attachment,
  CommandInfo,
  CompactionEndEvent,
  CompactionReason,
  CompactionStartEvent,
  ContentBlock,
  ContextEditView,
  ExtensionUiRequest,
  GeneratedTokens,
  HistoryMessage,
  HostMessage,
  MessageEndEvent,
  MessageStartEvent,
  MessageUpdateEvent,
  ModelInfo,
  RevertResult,
  RpcEvent,
  RuntimeStatus,
  SessionInfo,
  SessionState,
  SessionStats,
  ThinkingLevel,
  ToolExecutionEnd,
  ToolExecutionStart,
  ToolExecutionUpdate,
  ToolImageRef,
  ToolResultMessage,
  Usage,
} from '../../shared/protocol';
import type { BridgeCapabilities } from '../../shared/bridge-protocol';
import {
  applyAssistantEvent,
  asToolCall,
  normalizeContent,
  textOfContent,
  toolImagesOf,
} from '../../shared/blocks';
import { FALLBACK_THINKING_LEVELS } from '../../shared/protocol';
import { isCompactionSummaryMessage } from '../../shared/session-entries';

export type ToolStatus = 'running' | 'done' | 'error';

export interface ToolExec {
  toolCallId: string;
  toolName: string;
  args?: unknown;
  status: ToolStatus;
  resultText?: string;
  resultBlocks?: ContentBlock[];
  isError?: boolean;
  /**
   * Id of the tool call that made this one (`ctx.executeTool()`). Nested calls get
   * no message of their own, so they hang off the parent instead of the timeline.
   */
  parentToolCallId?: string;
  /** Wall-clock duration, from `tool_execution_end`. */
  durationMs?: number;
  /**
   * Epoch ms of `tool_execution_start`, so a running card can count up live. A
   * reloaded history has `durationMs` and no start time, hence both exist.
   */
  startedAt?: number;
  /** The tool's own `details` payload (subagent progress card, report, …). */
  details?: unknown;
  /**
   * Images the tool returned, as references only: their bytes stay on disk until a
   * reader expands the card (see `loadToolImage`). Undefined for the overwhelming
   * majority of calls.
   */
  images?: ToolImageRef[];
  /**
   * Set when pi dropped this nested call's arguments from its record to stay under
   * the size budget — the byte count it omitted, for the row's preview.
   */
  argsOmittedBytes?: number;
  /** Ids of the calls this tool made, in arrival order. */
  childIds?: string[];
  /** False when pi truncated the nested-call record (count/size limits). */
  nestedComplete?: boolean;
  /**
   * True when this tool's nested list was rebuilt from pi's persisted `nestedCalls`
   * record rather than from live events. The record carries arguments and error text
   * only — never a successful output — so those rows have nothing to expand to.
   */
  nestedFromRecord?: boolean;
  /**
   * What the MODEL reads for this call, once a context edit is in effect — **not** what the card
   * shows. The card always renders the real output (the transcript is the user's record of what the
   * tool printed; only the model's view of it changed), and this only drives the badge that says so.
   *
   * Written by {@link applyContextEdits} from the host's `contextEdits` push and carried across every
   * event that rebuilds the card — an uncopied flag would be wiped by the next heartbeat.
   */
  ctxEdit?: {
    /** `applying` is held in the bridge only, `failed` is an operation that did not happen. */
    kind: 'omitted' | 'replaced' | 'applying' | 'failed';
    /** The text the model reads now, for a replacement. */
    replacementText?: string;
    /** Why the edit did not happen, for `failed` — the sentence the badge's tooltip shows. */
    error?: string;
    /**
     * The newest compaction already summarised this entry out of the context, so the edit has nothing
     * left to hide — worth saying on the badge, because the card otherwise looks like it worked.
     */
    preCompaction?: boolean;
  };
}

/**
 * A compaction the runtime is running right now, as far as the wire lets us know it:
 * pi emits `compaction_start`, then nothing at all until `compaction_end` — the summary
 * itself is generated on a detached provider call whose deltas never reach an rpc client.
 * So the live card has a clock and the retry events, and no progress percentage.
 */
export interface CompactionRun {
  /** Null when the source is `get_state.isCompacting`, which reports no reason. */
  reason: CompactionReason | null;
  /** Arrival clock of `compaction_start` — the event carries no timestamp. */
  startedAt: number;
  /** Set while the summariser waits out a provider-error backoff. */
  retry?: { attempt?: number; maxAttempts?: number; errorMessage?: string };
}

/**
 * The settled outcome of one compaction, rendered as a transcript card. Built from
 * `compaction_end` while the session lives, and from pi's persisted `compactionSummary`
 * message on reload — which is why all but `outcome`, `summary` and `tokensBefore` are optional.
 */
export interface CompactionInfo {
  outcome: 'done' | 'aborted' | 'failed';
  reason: CompactionReason | null;
  /** Absent for a card rebuilt from history, and for an end event with no matching start. */
  startedAt?: number;
  endedAt: number;
  durationMs?: number;
  summary?: string;
  tokensBefore?: number;
  /** pi's own heuristic estimate of the rebuilt context, never a provider count. */
  tokensAfter?: number;
  usage?: Usage;
  readFiles?: string[];
  modifiedFiles?: string[];
  /** Why the summary failed; absent when the human cancelled it. */
  error?: string;
  /** The runtime is retrying the turn on the freshly compacted context. */
  willRetry?: boolean;
}

export interface UiMessage {
  uid: string;
  /**
   * `compaction` is a context-window boundary the *live* run produced: no content, rendered on
   * its own rather than inside a turn timeline. Boundaries of a reloaded session are absent by
   * design — pi projects at most one of them, so they are read off the session file by the
   * compact-history list instead, on demand.
   */
  role: 'user' | 'assistant' | 'system' | 'compaction';
  content: ContentBlock[];
  streaming: boolean;
  usage?: AppMessage['usage'];
  model?: string;
  timestamp?: number;
  /**
   * Epoch ms at which this assistant message's `message_start` arrived, and at which
   * its first output delta did. The wire stamps neither, so both are arrival clocks —
   * their difference is the time-to-first-token the prefill rate is derived from
   * (`progress-bar/token-rate.ts`).
   */
  startedAt?: number;
  firstTokenAt?: number;
  /**
   * What this response cost the model, on the runtime's own clock: `usage.output` beside `durationMs`, both
   * off the `message_end` payload. Present only once the response ended, because that is when the runtime
   * reports them — and it is the pair the throughput readout prefers over anything measured in the renderer
   * (`progress-bar/token-rate.ts`).
   */
  generated?: GeneratedTokens;
  /**
   * A failed assistant reply: pi marks it `stopReason: 'error'` and names the provider's sentence in
   * `errorMessage`, both on the `message_end` payload and on the persisted message — so a reloaded
   * session says it too. An errored reply can carry no content at all (a rate limit answered before
   * the first token), which is why the error is a field of its own: the timeline renders it even when
   * there is nothing else, rather than the reply vanishing.
   */
  error?: MessageError;
  attachments?: import('../../shared/protocol').Attachment[];
  /**
   * Set for a host-injected line (`notice`): it is not part of the reply above it, so the
   * transcript groups it as its own block instead of appending it to the previous turn.
   */
  standalone?: boolean;
  /** Set for `role === 'compaction'`: what one compaction cost and produced. */
  compaction?: CompactionInfo;
}

/** What the transcript can say about a reply that failed. Mirrors the TUI's `Error: <message>` line. */
export interface MessageError {
  /** The provider's own words, from the wire's `errorMessage`; absent when the runtime named none. */
  message?: string;
}

export interface ChatState {
  status: RuntimeStatus;
  models: ModelInfo[];
  session: SessionState | null;
  messages: UiMessage[];
  tools: Record<string, ToolExec>;
  streaming: boolean;
  /** The compaction the runtime is running right now, or null. */
  compaction: CompactionRun | null;
  thinkingLevel: ThinkingLevel | null;
  /** Levels the runtime offers for the current model (pi is the source of truth). */
  thinkingLevels: ThinkingLevel[];
  /** Host preference: render reasoning blocks expanded by default. */
  expandThinking: boolean;
  pendingUi: ExtensionUiRequest[];
  sessions: SessionInfo[];
  hasLoadedHistory: boolean;
  stats: SessionStats | null;
  commands: CommandInfo[];
  currentUid: string | null;
  seq: number;
  /** Local attachments for user messages (not stored by pi). Maps message uid -> attachments. */
  userAttachments: Map<string, Attachment[]>;
  /** Pending attachments waiting to be associated with the next user message. */
  pendingAttachments: Attachment[];
  /**
   * The last edit list the host pushed for the branch this transcript shows (`contextEdits`).
   * Kept because the two pushes can land in either order after a reconnect: a `history` snapshot
   * re-applies it, so a badge never flashes away while the cards are being rebuilt.
   */
  ctxEdits: ContextEditView[];
  /**
   * Whether the pi extension that performs the edits is live in this runtime — capability state,
   * not a settings echo (an old pi, a disabled `amulet.contextEditing` and a missing bundle all
   * end up here). The menu items are hidden when it is false, so nothing can be clicked and fail.
   */
  bridge: { available: boolean; capabilities?: BridgeCapabilities };
  /**
   * Outcome of the last revert attempt, until the next run starts: the row itself is a `notice` the
   * host posted, so this is only what the panel needs to offer (or drop) "Undo revert".
   */
  lastRevert: RevertResult | null;
  /**
   * Keys ({@link toolImageKey}) of the image tiles a reader has open right now.
   *
   * The retention budget is nothing without this: it decides which decoded pixels to hand
   * back, and the one thing that must never be handed back is what is on screen. Retiring an
   * open tile's bytes re-arms the very request its answer had just satisfied — a tile asks
   * whenever it is open and has no pixels — so a session over the budget would trade file
   * reads, image decodes and card heights with itself forever.
   */
  shownImages: Set<string>;
}

export const initialState: ChatState = {
  status: { phase: 'starting' },
  models: [],
  session: null,
  messages: [],
  tools: {},
  streaming: false,
  compaction: null,
  thinkingLevel: null,
  thinkingLevels: [...FALLBACK_THINKING_LEVELS],
  expandThinking: false,
  pendingUi: [],
  sessions: [],
  hasLoadedHistory: false,
  stats: null,
  commands: [],
  currentUid: null,
  seq: 0,
  userAttachments: new Map(),
  pendingAttachments: [],
  ctxEdits: [],
  bridge: { available: false },
  lastRevert: null,
  shownImages: new Set(),
};

const DISPLAYABLE_ROLES = new Set(['user', 'assistant', 'system']);

/**
 * The history lines the transcript renders: chat bubbles, and nothing else.
 *
 * pi's persisted `compactionSummary` line is deliberately out — it is not a message, and the
 * projection answers with at most the newest of many, at the head of the list. Boundaries belong
 * to the compact-history list, which reads them all off the session file on demand.
 */
function isTranscriptHistoryMessage(m: HistoryMessage): m is AppMessage {
  return DISPLAYABLE_ROLES.has(m.role) && !isCompactionSummaryMessage(m);
}

let uidCounter = 0;

/**
 * Does this delta carry model output? Block boundaries and lifecycle events do not,
 * so only these three can mark a message's first token.
 */
function isOutputDelta(event: AssistantStreamEvent | undefined): boolean {
  const type = event?.type;
  return (
    type === 'text_delta' ||
    type === 'thinking_delta' ||
    type === 'toolcall_delta'
  );
}

function nextUid(): string {
  return `m${Date.now().toString(36)}_${uidCounter++}`;
}

/** A count from pi's deliberately loose event payloads, or the fallback. */
function numberOr(value: unknown, fallback?: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * The runtime's own cost pair for a finished assistant message, or nothing at all.
 *
 * Both halves are needed: `output` without `durationMs` is a numerator with no denominator (a deferred response
 * fetched later has no duration), and a duration with no tokens is a response the model never wrote. A
 * historical message that carries a `usage` but no `durationMs` therefore keeps no pair, exactly as a live one
 * that has not ended yet keeps none.
 */
function generatedOf(m: AppMessage): GeneratedTokens | undefined {
  const outputTokens = m.usage?.output;
  const ms = m.durationMs;
  if (typeof outputTokens !== 'number' || typeof ms !== 'number')
    return undefined;
  if (!Number.isFinite(outputTokens) || !Number.isFinite(ms)) return undefined;
  if (outputTokens <= 0 || ms <= 0) return undefined;
  return { outputTokens, ms };
}

/**
 * The failure of a finished assistant reply, or nothing.
 *
 * Only `stopReason: 'error'` is a failure the transcript owes the reader: `'aborted'` is the human's
 * own action (the run they stopped needs no obituary), and every other reason left the reply
 * readable. The provider's sentence is kept as sent — the error line is a quote of the runtime,
 * not a summary of it — and an empty one stays absent so the renderer can say its own fallback.
 */
function failureOf(m: AppMessage): MessageError | undefined {
  if (m.stopReason !== 'error') return undefined;
  const text = typeof m.errorMessage === 'string' ? m.errorMessage.trim() : '';
  return text ? { message: text } : {};
}

function toUiMessage(m: AppMessage): UiMessage {
  return {
    uid: nextUid(),
    role: m.role,
    content: normalizeContent(m.content),
    streaming: false,
    usage: m.usage,
    model: m.model,
    timestamp: m.timestamp,
    generated: generatedOf(m),
    // A persisted failed reply carries the same pair pi put on the live wire, so a reloaded
    // session keeps saying what went wrong instead of showing the turn as empty.
    error: failureOf(m),
    attachments: m.attachments,
  };
}

function seedToolsFromHistory(
  messages: HistoryMessage[],
): Record<string, ToolExec> {
  const tools: Record<string, ToolExec> = {};
  for (const m of messages) {
    // A compaction boundary carries no content, so it can hold no tool call either.
    if (!('content' in m)) continue;
    for (const block of normalizeContent(m.content)) {
      const call = asToolCall(block);
      if (call)
        tools[call.id] = {
          toolCallId: call.id,
          toolName: call.name,
          args: call.arguments,
          status: 'running',
        };
    }
  }
  const settled = (
    messages as unknown as (AppMessage | ToolResultMessage)[]
  ).filter(
    (m): m is ToolResultMessage =>
      (m as { role?: string }).role === 'toolResult' &&
      typeof (m as ToolResultMessage).toolCallId === 'string',
  );
  for (const result of settled) {
    const id = result.toolCallId;
    tools[id] = {
      toolCallId: id,
      toolName: result.toolName ?? tools[id]?.toolName ?? 'tool',
      args: tools[id]?.args,
      status: result.isError ? 'error' : 'done',
      isError: !!result.isError,
      durationMs: result.durationMs,
      details: result.details,
      images: toolImagesOf(result.content, tools[id]?.args),
      resultBlocks: normalizeContent(result.content),
      resultText: textOfContent(result.content),
    };
    // Nested calls are only recoverable from the parent's record: the child never
    // produces messages in this session. The record holds no outputs, so a reloaded row
    // expands only when it failed — pi does persist the error text of a nested call.
    const nested = result.nestedCalls;
    if (!nested?.calls?.length) continue;
    const childIds: string[] = [];
    for (const call of nested.calls) {
      if (!call?.id || tools[call.id]) continue;
      childIds.push(call.id);
      tools[call.id] = {
        toolCallId: call.id,
        toolName: call.name,
        args: call.arguments,
        argsOmittedBytes: call.argumentsBytes,
        parentToolCallId: id,
        status:
          call.status === 'ok'
            ? 'done'
            : call.status === 'error'
              ? 'error'
              : 'running',
        isError: call.status === 'error',
        durationMs: call.durationMs,
        // A failed call is the one nested result pi does persist (500 chars), so the
        // row is expandable and its tooltip has something to show.
        resultText: call.error,
      };
    }
    tools[id] = {
      ...tools[id],
      childIds,
      nestedComplete: nested.complete,
      nestedFromRecord: true,
    };
  }
  return tools;
}

/**
 * Link a nested call to the tool that made it, keeping arrival order. Returns the
 * same map when there is nothing to do, so unrelated tool cards keep their identity.
 */
function linkChild(
  tools: Record<string, ToolExec>,
  parentId: string,
  childId: string,
): Record<string, ToolExec> {
  const parent = tools[parentId];
  if (!parent || parent.childIds?.includes(childId)) return tools;
  return {
    ...tools,
    [parentId]: { ...parent, childIds: [...(parent.childIds ?? []), childId] },
  };
}

function withParentLink(
  tools: Record<string, ToolExec>,
  entry: ToolExec,
): Record<string, ToolExec> {
  return entry.parentToolCallId
    ? linkChild(tools, entry.parentToolCallId, entry.toolCallId)
    : tools;
}

/**
 * Resolve one `compaction_end` into the transcript card it leaves behind.
 *
 * `run` is the live counter this card replaces; it is missing when the surface opened on a
 * compaction already in flight (or when pi ends one it never announced — the exhausted
 * overflow-retry budget does exactly that), and then the card has no duration to report.
 */
function compactionInfoOf(
  end: CompactionEndEvent,
  run: CompactionRun | null,
): CompactionInfo {
  const result = end.result;
  const endedAt = Date.now();
  return {
    outcome: result ? 'done' : end.aborted ? 'aborted' : 'failed',
    reason: end.reason ?? run?.reason ?? null,
    startedAt: run?.startedAt,
    endedAt,
    durationMs: run == null ? undefined : Math.max(0, endedAt - run.startedAt),
    summary: result?.summary,
    tokensBefore: result?.tokensBefore,
    tokensAfter: result?.estimatedTokensAfter,
    usage: result?.usage,
    readFiles: result?.details?.readFiles,
    modifiedFiles: result?.details?.modifiedFiles,
    error: end.errorMessage,
    willRetry: end.willRetry,
  };
}

/**
 * One image of one tool result, as the state names it.
 *
 * `toolCallId` is opaque, so the join needs a character it cannot contain — the same reason
 * (and the same character) the host uses to key a read in flight.
 */
export function toolImageKey(toolCallId: string, index: number): string {
  return `${toolCallId}\u0000${index}`;
}

/**
 * What the webview keeps decoded, at most: the images a reader looked at recently, not a
 * whole session's worth. A reference dropped here re-reads on its next expansion — which
 * is why the tiles ask from state rather than from a flag of their own.
 *
 * A reader who still has a card open is not "recently": those bytes are on the screen, and
 * taking them back would only buy a re-read (see {@link ChatState.shownImages}). So the
 * budget retires what nobody is looking at, and accepts that a session whose open cards are
 * over the budget temporarily is — the human closes a card to give the memory back.
 */
const MAX_RETAINED_IMAGE_BYTES = 24 * 1024 * 1024;
const MAX_RETAINED_IMAGES = 8;

/**
 * Carry a card's delivered pixels (or its failure) across the refs a later event reports
 * for the same call. pi reports a result more than once, and the end event rebuilding the
 * list would otherwise blank a tile that had already loaded.
 */
function mergeToolImages(
  next: ToolImageRef[] | undefined,
  previous: ToolImageRef[] | undefined,
): ToolImageRef[] | undefined {
  if (!next) return previous;
  if (!previous) return next;
  return next.map((image, index) => {
    const was = previous[index];
    if (!was || was.path !== image.path) return image;
    if (!was.dataUrl && !was.error) return image;
    return {
      ...image,
      dataUrl: was.dataUrl,
      size: was.size,
      error: was.error,
      loadedAt: was.loadedAt,
    };
  });
}

/**
 * Drop the oldest delivered pixels until the session is back inside the retention budget.
 *
 * `shown` are the tiles a reader has open and `keep` is the reference that just arrived. Neither
 * is ever a victim: a tile that loses bytes it was promised asks for them again, and a card that
 * is not open is at least wasting the read that was already done. Without those two rules the
 * budget stops being a memory cap and becomes a request generator.
 */
function retainNewestImages(
  tools: Record<string, ToolExec>,
  shown: Set<string>,
  keep?: string,
): Record<string, ToolExec> {
  type Loaded = {
    key: string;
    toolId: string;
    index: number;
    bytes: number;
    at: number;
  };
  const loaded: Loaded[] = [];
  for (const [toolId, tool] of Object.entries(tools)) {
    tool.images?.forEach((image, index) => {
      if (image.dataUrl) {
        loaded.push({
          key: toolImageKey(toolId, index),
          toolId,
          index,
          bytes: image.dataUrl.length,
          at: image.loadedAt ?? 0,
        });
      }
    });
  }
  let total = loaded.reduce((bytes, entry) => bytes + entry.bytes, 0);
  if (
    loaded.length <= MAX_RETAINED_IMAGES &&
    total <= MAX_RETAINED_IMAGE_BYTES
  ) {
    return tools;
  }
  // Oldest first, and never a tile the reader is looking at: when those run out the session is
  // over budget because of what is on screen, which is not this pass's to fix.
  const evictable = loaded.filter(
    (entry) => !shown.has(entry.key) && entry.key !== keep,
  );
  if (!evictable.length) return tools;
  evictable.sort((a, b) => a.at - b.at);
  const victims = new Map<string, number[]>();
  let dropped = 0;
  for (const entry of evictable) {
    if (
      loaded.length - dropped <= MAX_RETAINED_IMAGES &&
      total <= MAX_RETAINED_IMAGE_BYTES
    ) {
      break;
    }
    total -= entry.bytes;
    dropped += 1;
    const list = victims.get(entry.toolId);
    if (list) list.push(entry.index);
    else victims.set(entry.toolId, [entry.index]);
  }
  if (!victims.size) return tools;
  const next = { ...tools };
  for (const [toolId, indexes] of victims) {
    const tool = next[toolId];
    const images = (tool.images ?? []).slice();
    for (const index of indexes) {
      const image = images[index];
      if (!image) continue;
      images[index] = {
        ...image,
        dataUrl: undefined,
        loadedAt: undefined,
      };
    }
    next[toolId] = { ...tool, images };
  }
  return next;
}

/**
 * Attach the pixels the host read to the reference a card asked for.
 *
 * Returns the state untouched when nothing matches: the answer can land after the session
 * that asked for it was replaced, and a card that never asked must not gain one.
 */
function applyToolImageResult(
  state: ChatState,
  message: Extract<HostMessage, { type: 'toolImage' }>,
): ChatState {
  const tool = state.tools[message.toolCallId];
  const images = tool?.images;
  if (!tool || !images?.length) return state;
  const image = images[message.index];
  // Keyed by position, because a result may hold two images of the same file; the path
  // still has to agree, or the answer belongs to a call that has moved on.
  if (!image || image.path !== message.path) return state;
  const dataUrl = message.dataUrl ?? image.dataUrl;
  const error = message.error ?? image.error;
  if (dataUrl === image.dataUrl && error === image.error) return state;
  const next = images.slice();
  next[message.index] = {
    ...image,
    dataUrl,
    error,
    // The host read the file itself, so its type beats what the runtime reported for a
    // payload that is no longer on the wire.
    mimeType: message.mimeType ?? image.mimeType,
    size: message.size ?? image.size,
    loadedAt: dataUrl ? Date.now() : image.loadedAt,
  };
  return {
    ...state,
    tools: retainNewestImages(
      {
        ...state.tools,
        [message.toolCallId]: { ...tool, images: next },
      },
      state.shownImages,
      toolImageKey(message.toolCallId, message.index),
    ),
  };
}

/**
 * One badge, as far as a card can tell. Two lists that say the same thing must not re-render a card,
 * so the comparison is by value and never by object identity.
 */
function sameCtxEdit(a: ToolExec['ctxEdit'], b: ToolExec['ctxEdit']): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.kind === b.kind &&
    a.replacementText === b.replacementText &&
    a.error === b.error &&
    a.preCompaction === b.preCompaction
  );
}

/** Same rule for the list the host pushed: a re-push of identical content is not a change. */
function sameContextEdit(a: ContextEditView, b: ContextEditView): boolean {
  return (
    a.entryId === b.entryId &&
    a.toolCallId === b.toolCallId &&
    a.kind === b.kind &&
    a.replacementText === b.replacementText &&
    a.originalText === b.originalText &&
    a.error === b.error
  );
}

function sameContextEdits(a: ContextEditView[], b: ContextEditView[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((view, i) => sameContextEdit(view, b[i]));
}

function sameBridgeCapabilities(
  a: BridgeCapabilities | undefined,
  b: BridgeCapabilities | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.contextEdit === b.contextEdit &&
    a.navigateTree === b.navigateTree &&
    a.piVersion === b.piVersion
  );
}

/** A revert result is a value object the host may repeat, so it is compared field by field. */
function sameRevertResult(a: RevertResult | null, b: RevertResult): boolean {
  if (a === null) return false;
  return (
    a.ok === b.ok &&
    a.revertedFrom === b.revertedFrom &&
    a.abandonedCount === b.abandonedCount &&
    a.message === b.message
  );
}

/**
 * Re-badge the tool table from the edits the host reports — the whole list, every time.
 *
 * Keyed by `toolCallId`, because that is the only id a live card has (pi's entry ids belong to the
 * child process). An edit without one addresses no card and is ignored; a card the list no longer
 * mentions loses its badge, which is what makes a restore land.
 *
 * Returns the map untouched when no card differs: the host pushes this list with every history
 * snapshot, and the memo comparators of the timeline depend on card identity.
 */
export function applyContextEdits(
  tools: Record<string, ToolExec>,
  edits: ContextEditView[],
): Record<string, ToolExec> {
  const badgeOf = new Map<string, ToolExec['ctxEdit']>();
  for (const edit of edits) {
    // Later entries of one list win, so a pending view never shadows the durable record of the
    // same call — the host already keeps the two apart, this only makes the order harmless.
    if (!edit.toolCallId) continue;
    badgeOf.set(edit.toolCallId, {
      kind: edit.kind,
      replacementText: edit.replacementText,
      error: edit.error,
      preCompaction: edit.preCompaction,
    });
  }
  let next: Record<string, ToolExec> | undefined;
  for (const [toolCallId, tool] of Object.entries(tools)) {
    const ctxEdit = badgeOf.get(toolCallId);
    if (sameCtxEdit(tool.ctxEdit, ctxEdit)) continue;
    next ??= { ...tools };
    if (!ctxEdit) {
      // Deleted rather than set to undefined: a card that was never edited must not grow a key,
      // or every deep comparison of a rebuilt table sees a difference that is not one.
      const cleared = { ...tool };
      delete cleared.ctxEdit;
      next[toolCallId] = cleared;
    } else {
      next[toolCallId] = { ...tool, ctxEdit };
    }
  }
  return next ?? tools;
}

export type Action =
  | { type: 'host'; message: HostMessage }
  | { type: 'dismissUi'; id: string }
  | { type: 'setPendingAttachments'; attachments: Attachment[] }
  | { type: 'addPendingAttachments'; attachments: Attachment[] }
  | { type: 'clearPendingAttachments' }
  /**
   * A reader opened, or closed, the card showing one image of a tool result. The tile that
   * paints the pixels is the only thing that knows it is painting them, and the memory budget
   * has to be told — see {@link ChatState.shownImages}.
   */
  | { type: 'showImage'; toolCallId: string; index: number }
  | { type: 'hideImage'; toolCallId: string; index: number };

export function reducer(state: ChatState, action: Action): ChatState {
  if (action.type === 'dismissUi') {
    return {
      ...state,
      pendingUi: state.pendingUi.filter((u) => u.id !== action.id),
    };
  }
  if (action.type === 'setPendingAttachments') {
    return { ...state, pendingAttachments: action.attachments };
  }
  if (action.type === 'addPendingAttachments') {
    return {
      ...state,
      pendingAttachments: [...state.pendingAttachments, ...action.attachments],
    };
  }
  if (action.type === 'clearPendingAttachments') {
    return { ...state, pendingAttachments: [] };
  }
  if (action.type === 'showImage') {
    const key = toolImageKey(action.toolCallId, action.index);
    if (state.shownImages.has(key)) return state;
    return { ...state, shownImages: new Set([...state.shownImages, key]) };
  }
  if (action.type === 'hideImage') {
    const key = toolImageKey(action.toolCallId, action.index);
    if (!state.shownImages.has(key)) return state;
    const shown = new Set(state.shownImages);
    shown.delete(key);
    // Closing a card is the moment its bytes stop being worth their space, so the budget is
    // balanced here rather than at the next delivery: what nobody is looking at is retired now.
    return {
      ...state,
      shownImages: shown,
      tools: retainNewestImages(state.tools, shown),
    };
  }
  const message = action.message;
  switch (message.type) {
    case 'runtimeStatus':
      return {
        ...state,
        status: message.status,
        // A dialog can only be answered by the child process that asked. Once the runtime is gone
        // (crash, restart, error) its pending questions are dead — keeping them up would leave a modal
        // overlay the human can answer forever without anything on the other end.
        pendingUi: message.status.phase === 'ready' ? state.pendingUi : [],
      };
    case 'models':
      return { ...state, models: message.models };
    case 'config':
      return {
        ...state,
        expandThinking: message.config.expandThinking,
      };
    case 'thinkingLevels':
      return { ...state, thinkingLevels: message.levels };
    case 'state':
      return {
        ...state,
        session: message.state,
        streaming: message.state.isStreaming,
        // `isCompacting` also covers a branch summary and reports no reason; keep a live run
        // (with its start time) when the two sources describe the same thing.
        compaction: message.state.isCompacting
          ? (state.compaction ?? { reason: null, startedAt: Date.now() })
          : null,
        // `undefined` means nothing has been applied to the session: the runtime is
        // running on the model/pi default, which the picker shows as "Disabled".
        thinkingLevel: message.state.thinkingLevel ?? null,
      };
    case 'history': {
      const newMessages = message.messages
        .filter(isTranscriptHistoryMessage)
        .map(toUiMessage)
        // Same rule as `message_start`: pi persists the leading system message
        // with its body in `sections`, so it carries no displayable blocks.
        .filter((m) => !(m.role === 'system' && m.content.length === 0));

      // Rebuild the uid->attachments map from this history: uids are freshly
      // minted on every load, so any prior mapping is stale. Only messages that
      // carry their own attachments (e.g. a persisted session) repopulate it.
      const userAttachments = new Map<string, Attachment[]>();
      for (const msg of newMessages) {
        if (msg.role === 'user' && msg.attachments?.length) {
          userAttachments.set(msg.uid, msg.attachments);
        }
      }

      return {
        ...state,
        messages: newMessages,
        // The badge list outlives the cards: after a reconnect the `contextEdits` push can land on
        // either side of this one, and a badge that flashes away reads as a broken card.
        tools: applyContextEdits(
          seedToolsFromHistory(message.messages),
          state.ctxEdits,
        ),
        currentUid: null,
        streaming: false,
        // A snapshot is a different session (or a restarted runtime): a run this surface
        // was showing is not coming back.
        compaction: null,
        // …and neither is the revert this surface could still undo, because the host has
        // dropped its own undo target too (it does that on `agent_settled`).
        lastRevert: null,
        userAttachments,
      };
    }
    case 'extensionUiRequest':
      return { ...state, pendingUi: [...state.pendingUi, message.request] };
    case 'extensionUiDismiss':
      // Answered elsewhere (another panel, or VS Code's native dialog): drop this copy without answering.
      return {
        ...state,
        pendingUi: state.pendingUi.filter((u) => u.id !== message.id),
      };
    case 'sessions':
      return { ...state, sessions: message.sessions, hasLoadedHistory: true };
    case 'stats':
      return { ...state, stats: message.stats };
    case 'commands':
      return { ...state, commands: message.commands };
    case 'toolImage':
      return applyToolImageResult(state, message);
    case 'contextEdits': {
      // Two things move: the list itself (which a later `history` push replays) and the badges it
      // implies for the cards that exist right now. Either can be the only difference, so both are
      // compared and the state is returned untouched when neither is.
      const tools = applyContextEdits(state.tools, message.edits);
      if (
        tools === state.tools &&
        sameContextEdits(state.ctxEdits, message.edits)
      ) {
        return state;
      }
      return { ...state, ctxEdits: message.edits, tools };
    }
    case 'bridgeStatus': {
      if (
        state.bridge.available === message.available &&
        sameBridgeCapabilities(state.bridge.capabilities, message.capabilities)
      ) {
        return state;
      }
      return {
        ...state,
        bridge: {
          available: message.available,
          capabilities: message.capabilities,
        },
      };
    }
    case 'revertResult':
      // The transcript row is the `notice` the host posts beside this; what the panel needs is the
      // machine-readable outcome, which lives until the next run makes the abandoned tail stale.
      if (sameRevertResult(state.lastRevert, message.result)) return state;
      return { ...state, lastRevert: message.result };
    case 'rpcEvent':
      return applyRpcEvent(state, message.event);
    case 'notice':
      // One line from the host, rendered as a system row of its own: pi emitted nothing, and
      // "nothing happened" is only honest if the chat says so.
      return {
        ...state,
        messages: [
          ...state.messages,
          {
            uid: nextUid(),
            role: 'system',
            content: [{ type: 'text', text: message.text }],
            streaming: false,
            standalone: true,
            timestamp: Date.now(),
          },
        ],
      };
    // focusInput / insertText / enterForkMode / pickedFiles / projectFiles are handled in
    // the Shell before reaching the reducer; anything else is a no-op here.
    default:
      return state;
  }
}

function applyRpcEvent(state: ChatState, event: RpcEvent): ChatState {
  switch (event.type) {
    case 'agent_start':
      // A new run is also the end of the undo window: the host stops offering it once the
      // conversation has been continued rather than just paused (`agent_settled`), and a stale
      // "Undo revert" would jump back over work the user has since done.
      return { ...state, streaming: true, lastRevert: null };
    case 'agent_end':
      return {
        ...state,
        streaming: false,
        currentUid: null,
        seq: state.seq + 1,
      };
    case 'message_start': {
      // RpcEvent ends in an open `{ type: string }` member, so `case` doesn't
      // narrow — cast to the specific event to get its optional `message` back.
      const msg = (event as MessageStartEvent).message;
      if (!msg || !DISPLAYABLE_ROLES.has(msg.role)) {
        // Deliberately the narrow role set: only history carries a compaction boundary, and a
        // streamed one must not become an empty chat bubble.
        // A settled tool result carries pi's authoritative record of the calls that
        // tool made and whether pi truncated it (count/size limits). The live list
        // is already complete for the UI, so only the flag is harvested here.
        const result = msg as unknown as ToolResultMessage | undefined;
        const nested = result?.nestedCalls;
        const parent =
          nested && result ? state.tools[result.toolCallId] : undefined;
        if (!nested || !parent || parent.nestedComplete === nested.complete) {
          return { ...state, currentUid: null };
        }
        return {
          ...state,
          currentUid: null,
          tools: {
            ...state.tools,
            [result!.toolCallId]: {
              ...parent,
              nestedComplete: nested.complete,
            },
          },
        };
      }
      const ui = toUiMessage(msg);
      ui.streaming = msg.role === 'assistant';
      if (ui.role === 'assistant') ui.startedAt = Date.now();
      if (ui.timestamp == null) ui.timestamp = Date.now();

      // pi emits a `message_start`/`message_end` pair for the leading system
      // message on every run; its body lives in `sections`, so it normalizes to
      // zero blocks. Rendering it would only add an empty turn to the timeline.
      if (ui.role === 'system' && ui.content.length === 0) return state;

      // For user messages, attach any pending attachments
      if (msg.role === 'user' && state.pendingAttachments.length > 0) {
        const newMap = new Map(state.userAttachments);
        newMap.set(ui.uid, state.pendingAttachments);
        return {
          ...state,
          messages: [...state.messages, ui],
          currentUid: ui.uid,
          userAttachments: newMap,
          pendingAttachments: [],
        };
      }

      return {
        ...state,
        messages: [...state.messages, ui],
        currentUid: ui.uid,
      };
    }
    case 'message_update': {
      // pi 1.x removed the cumulative `message` snapshot from this event: deltas
      // arrive as `assistantMessageEvent` and the client builds the blocks. Older
      // runtimes sent the whole partial message instead, which still works here.
      const e = event as MessageUpdateEvent;
      const snapshot = e.message;
      if (!state.currentUid) return state;
      if (!snapshot && !e.assistantMessageEvent) return state;
      return {
        ...state,
        messages: state.messages.map((m) => {
          if (m.uid !== state.currentUid) return m;
          const content = snapshot
            ? normalizeContent(snapshot.content)
            : applyAssistantEvent(m.content, e.assistantMessageEvent);
          const hasOutput =
            m.role === 'assistant' &&
            (snapshot
              ? content.length > 0
              : isOutputDelta(e.assistantMessageEvent));
          return {
            ...m,
            content,
            usage: snapshot?.usage ?? e.usage ?? m.usage,
            // Stamped once: the first output delta of the message fixes its time-to-first-token.
            ...(m.firstTokenAt == null && hasOutput
              ? { firstTokenAt: Date.now() }
              : {}),
          };
        }),
      };
    }
    case 'message_end': {
      const msg = (event as MessageEndEvent).message;
      if (!state.currentUid) return state;
      // A missing payload still has to end the turn — otherwise the message
      // keeps its blinking caret and `streaming: true` forever.
      return {
        ...state,
        messages: state.messages.map((m) =>
          m.uid === state.currentUid
            ? {
                ...m,
                content: msg ? normalizeContent(msg.content) : m.content,
                usage: msg?.usage ?? m.usage,
                model: msg?.model ?? m.model,
                // pi's own verdict on how long that response took to write, kept for the throughput readout.
                generated: (msg && generatedOf(msg)) ?? m.generated,
                // The runtime's verdict on a failed reply: `stopReason: 'error'` plus the provider's
                // sentence, which may be the whole reply — the content can be empty.
                error: msg ? (failureOf(msg) ?? m.error) : m.error,
                streaming: false,
              }
            : m,
        ),
        currentUid: null,
      };
    }
    case 'tool_execution_start': {
      const e = event as ToolExecutionStart;
      const entry: ToolExec = {
        toolCallId: e.toolCallId,
        toolName: e.toolName,
        args: e.args,
        status: 'running',
        startedAt: Date.now(),
        parentToolCallId: e.parentToolCallId,
        // A context edit is a fact about the session, not about this execution: a call that runs
        // again under the same id is still the one the model may not re-read.
        ctxEdit: state.tools[e.toolCallId]?.ctxEdit,
      };
      return {
        ...state,
        tools: withParentLink({ ...state.tools, [e.toolCallId]: entry }, entry),
      };
    }
    case 'tool_execution_update': {
      const e = event as ToolExecutionUpdate;
      const existing = state.tools[e.toolCallId];
      const entry: ToolExec = {
        toolCallId: e.toolCallId,
        toolName: e.toolName,
        args: e.args ?? existing?.args,
        status: 'running',
        // A card that missed `tool_execution_start` (a panel reloaded mid-run, a host
        // re-attach) starts counting from the first event it did see.
        startedAt: existing?.startedAt ?? Date.now(),
        parentToolCallId: e.parentToolCallId ?? existing?.parentToolCallId,
        details: e.partialResult?.details ?? existing?.details,
        // A progress heartbeat rebuilds the entry, so anything this card already learned
        // about the call's images — including delivered pixels — has to be carried across.
        images: mergeToolImages(
          toolImagesOf(e.partialResult?.content, e.args ?? existing?.args),
          existing?.images,
        ),
        // A progress heartbeat rebuilds the entry, so the list of calls this tool
        // made — and pi's truncation flag — have to be carried across explicitly.
        childIds: existing?.childIds,
        nestedComplete: existing?.nestedComplete,
        // …and so does the badge, which no event of this call ever reports.
        ctxEdit: existing?.ctxEdit,
        resultBlocks:
          e.partialResult?.content !== undefined
            ? normalizeContent(e.partialResult.content)
            : existing?.resultBlocks,
        resultText:
          textOfContent(e.partialResult?.content) || existing?.resultText,
      };
      return {
        ...state,
        tools: withParentLink({ ...state.tools, [e.toolCallId]: entry }, entry),
      };
    }
    case 'tool_execution_end': {
      const e = event as ToolExecutionEnd;
      const existing = state.tools[e.toolCallId];
      // The result is authoritative: whatever images it does not report are gone. What it
      // repeats keeps the pixels a card already read.
      const resultImages = toolImagesOf(e.result?.content, existing?.args);
      const entry: ToolExec = {
        toolCallId: e.toolCallId,
        toolName: e.toolName,
        args: existing?.args,
        status: e.isError ? 'error' : 'done',
        isError: e.isError,
        // pi omits `durationMs` for a call it never ran, and an aborted call has not
        // always reported one; the measured span of the live counter is the fallback.
        durationMs:
          e.durationMs ??
          existing?.durationMs ??
          (existing?.startedAt == null
            ? undefined
            : Math.max(0, Date.now() - existing.startedAt)),
        parentToolCallId: e.parentToolCallId ?? existing?.parentToolCallId,
        details: e.result?.details ?? existing?.details,
        images: resultImages
          ? mergeToolImages(resultImages, existing?.images)
          : undefined,
        // The live list is already complete for the UI; keep it across the end event.
        childIds: existing?.childIds,
        nestedComplete: existing?.nestedComplete,
        // The end event is the one that would silently drop a badge: the card is rebuilt here
        // from the result, and the result says nothing about what the model gets to read.
        ctxEdit: existing?.ctxEdit,
        resultBlocks:
          e.result && e.result.content !== undefined
            ? normalizeContent(e.result.content)
            : existing?.resultBlocks,
        resultText: textOfContent(e.result?.content),
      };
      return {
        ...state,
        tools: withParentLink({ ...state.tools, [e.toolCallId]: entry }, entry),
      };
    }
    case 'compaction_start':
      // The only reliable signal that a compaction is running: pi answers `compact` after the
      // summarisation call, so nothing here is awaited — and this also fires for the
      // runtime's own threshold/overflow compaction, which no host command ever sees.
      return {
        ...state,
        compaction: {
          reason: (event as CompactionStartEvent).reason ?? null,
          startedAt: Date.now(),
        },
      };
    case 'compaction_end': {
      const info = compactionInfoOf(
        event as CompactionEndEvent,
        state.compaction,
      );
      return {
        ...state,
        compaction: null,
        // The boundary belongs in the transcript it just shortened. A later reload shows none:
        // the compact-history list reads every one of them off the session file, on demand.
        messages: [
          ...state.messages,
          {
            uid: nextUid(),
            role: 'compaction',
            content: [],
            streaming: false,
            timestamp: info.endedAt,
            compaction: info,
          },
        ],
      };
    }
    case 'summarization_retry_scheduled':
      if (!state.compaction) return state;
      return {
        ...state,
        compaction: {
          ...state.compaction,
          retry: {
            attempt: numberOr(event.attempt),
            maxAttempts: numberOr(event.maxAttempts),
            errorMessage:
              typeof event.errorMessage === 'string'
                ? event.errorMessage
                : undefined,
          },
        },
      };
    case 'summarization_retry_attempt_start':
    case 'summarization_retry_finished':
      if (!state.compaction?.retry) return state;
      return {
        ...state,
        compaction: {
          ...state.compaction,
          retry: undefined,
        },
      };
    case 'thinking_level_changed': {
      // Authoritative from the runtime: also covers `cycle_thinking_level` and
      // extension-driven changes, which never round-trip through a host command.
      // `RpcEvent` is deliberately open, so the level arrives as `unknown`; accept
      // any string so a newer pi's levels still surface (labels fall back to raw).
      if (typeof event.level !== 'string') return state;
      const level = event.level as ThinkingLevel;
      return {
        ...state,
        thinkingLevel: level,
        session: state.session
          ? { ...state.session, thinkingLevel: level }
          : null,
      };
    }
    default:
      return state;
  }
}
