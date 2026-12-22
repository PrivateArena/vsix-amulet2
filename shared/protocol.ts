/**
 * Shared protocol definitions.
 *
 * Two protocols live here:
 *  1. The pi RPC protocol — JSON-lines over stdin/stdout between the extension
 *     host and the `pi --mode rpc` child process. Command/event names mirror the
 *     pi runtime's rpc-mode contract.
 *  2. The Host <-> Webview protocol — postMessage payloads between the extension
 *     host and the React webview.
 *
 * These types are intentionally structural/loose where the runtime payloads are
 * large or version-dependent (models, entries, stats): we forward them as-is.
 */

// ============================================================================
// pi content blocks & messages
// ============================================================================

import type { PrivacyRule } from './privacy';
import type { BridgeCapabilities } from './bridge-protocol';
import type { EnhanceEvent, EnhanceLevel, EnhanceResult } from './enhance';
import type { McpExposure, McpServerRow } from './pi-mcp';

/** The Prompt Enhancer shapes the dialogs read, re-exported so `shared/protocol.ts` stays the one manifest. */
export type {
  EnhanceEvent,
  EnhanceFailure,
  EnhanceLevel,
  EnhanceResult,
} from './enhance';

/** The MCP row shapes the dialogs read, re-exported so `shared/protocol.ts` stays the one manifest. */
export type { McpExposure, McpServerRow, McpScope } from './pi-mcp';
import type { StopKind } from './stop-command';

/**
 * Thinking levels known to the pi runtime (mirrors pi's own `ThinkingLevel`).
 * Which subset applies to the current model is decided by pi, from the model's
 * `thinkingLevelMap` — ask `get_available_thinking_levels`, never assume.
 */
export type ThinkingLevel =
  'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Canonical pi ordering (weakest to strongest); used to display harness levels. */
export const THINKING_LEVEL_ORDER: ThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

/**
 * Levels offered when the runtime answers `get_available_thinking_levels` with
 * "unknown command" — the command only exists since pi 0.81.0. These are the levels
 * every reasoning model exposes today; `max` is deliberately absent because pi only
 * exposes it when the model maps it.
 */
export const FALLBACK_THINKING_LEVELS: ThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
];

/**
 * `disabled` is an extension-side value, never sent to pi: it means the host does
 * not touch the runtime's thinking level at all, so the pi settings, the resumed
 * session and the model's own default decide.
 */
export type ThinkingLevelSetting = 'disabled' | ThinkingLevel;

/**
 * The thinking level picked for one model, keyed by pi's own `provider/modelId`
 * (`local/qwen3.8-flash-next`) — the spelling of `amulet.thinkingByModel`, of pi's
 * `modelThinkingLevels`, and of `modelKeyOf()` in `shared/thinking-memory.ts`.
 */
export type ThinkingMemory = Record<string, ThinkingLevel>;

export interface TextBlock {
  type: 'text';
  text: string;
  /** Provider signature needed to replay the block (Anthropic/Google thinking-style blocks). */
  textSignature?: string;
}
export interface ThinkingBlock {
  type: 'thinking';
  thinking: string;
  thinkingSignature?: string;
}
export interface ToolCallBlock {
  type: 'toolCall';
  id: string;
  name: string;
  arguments?: unknown;
  partialArgs?: string;
  streamIndex?: number;
}
/**
 * An image content block, as pi returns one from `read` (plus any attachment-style
 * tool). `data` is the base64 payload pi sends to the model; the extension host
 * strips it before forwarding (see `stripImagePayloads` in `shared/blocks.ts`), so a
 * webview normally sees only the reference fields and fetches pixels on demand
 * (`loadToolImage`).
 */
export interface ImageBlock {
  type: 'image';
  /** Base64 payload, present on the raw wire only. */
  data?: string;
  mimeType: string;
  /** Decoded byte count of `data`, measured when the payload is stripped. */
  bytes?: number;
}

export type ContentBlock =
  | TextBlock
  | ThinkingBlock
  | ToolCallBlock
  | ImageBlock
  | { type: string; [k: string]: unknown };

export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning?: number;
  totalTokens: number;
  cost?: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
}

/**
 * Output tokens, and the time the model spent producing them.
 *
 * The one pair a throughput figure may be built from, because both halves come from the same clock — the
 * runtime's. A client-side rate divides by the interval between two *arrivals*, which also pays for the
 * network, for the stdio hop, and for the renderer; that number is always slower than the one the provider
 * prints. Whoever fills this in says which scope the numbers cover: one response (`UiMessage.generated`), or
 * a whole child run (`details.generated`, reported by pi-subagent).
 */
export interface GeneratedTokens {
  outputTokens: number;
  ms: number;
}

/**
 * The response a subagent's child is streaming **right now** — the live sibling of
 * {@link GeneratedTokens}, part-counted and part-estimated rather than measured.
 *
 * A mirror of `pi-subagent/streaming.ts::StreamProgress` (the two repos share field names, never a module —
 * see PROJECT_OVERVIEW.webview.md, Domain Rules — "What a subagent card is allowed to know"). It rides `tool_execution_update.partialResult.details`
 * beside `generated`, is **absent between responses and always absent on a settled card** (a finished run has
 * nothing in flight), and arrives at most once per second while a 2 s keep-alive may re-send the last snapshot —
 * so a sample can be up to 2 s stale, which is exactly why a rate built from it divides {@link decodeMs} (the
 * runtime's own clock) and never an arrival interval. The rest of `details` documents itself there: `usage` is
 * the child's bill over the responses it has FINISHED (the same {@link Usage} the settled card reports), so a
 * running card can show a growing cost.
 */
export interface SubagentStream {
  /** The child's turn this response belongs to — the same numbering `details.reasoning` prints. */
  turn: number;
  /** Request start → now, INCLUDING the prefill. */
  ms: number;
  /**
   * First output token → now, so a decode rate can leave the prefill out. Absent while nothing has arrived:
   * "still prefilling" is not "writing at 0 t/s".
   */
  decodeMs?: number;
  /** Output characters in this response (thinking and call arguments included). */
  chars: number;
  /** The provider's count when it named one, else the character estimate — {@link estimated} says which. */
  outputTokens: number;
  /** True when {@link outputTokens} is NOT the provider's own count. The estimate is ±2×, so print a `~`. */
  estimated: boolean;
  /** The channel that last produced output; absent before the first delta of the response. */
  channel?: 'thinking' | 'text' | 'toolCall';
  /** Only while `channel === 'toolCall'`: the tool whose call arguments are being streamed. */
  tool?: string;
  /**
   * The newest characters on that channel, clipped to the producer's page budget (`STREAM_PREVIEW_CHARS`).
   * The card prints one line of it, clipped from the front (`subagentTailLine`) — a paragraph arriving a second at
   * a time is a ticker when it is a window, and the reader is watching the newest characters, not the page.
   */
  tail?: string;
  /**
   * The response this sample describes has ended; this is the prose it ended on, kept until the next response writes
   * characters of its own. Set because a cursor belongs to text that can still change — and because a child's answer
   * often finishes between two progress events, so the last page is the only thing left to show (`end()` in
   * `pi-subagent/streaming.ts`). Amulet's card needs no reading of it: a one-line tail carries no cursor to withhold.
   */
  ended?: true;
}

/**
 * How full a subagent child's own context window is — the mirror of `pi-subagent/context-usage.ts`, and of pi's
 * `ContextUsage`, which is what the parent's own `get_session_stats.contextUsage` answer carries. The same three
 * names on both sides on purpose: the card and the composer meter then read one arithmetic, and a human can
 * compare a child to its parent.
 *
 * A child is started with compaction off, so this figure only grows: it is how a reader sees a run running out of
 * room and stops it while there is still a report to get. It is **not** the bill (`details.usage`), which re-counts
 * a prompt sent every turn and can pass the window many times over without the context ever being full.
 *
 * `tokens` and `percent` are `null` when the runtime knows the window but not what is in it, and the whole field
 * is absent on an older pi-subagent — which is no figure to print, never a zero.
 */
export interface SubagentContextUsage {
  /** Tokens the child's next request would need; `null` when the runtime cannot tell yet. */
  tokens: number | null;
  /** The context window of the model the child runs on — always known, or there is no reading. */
  contextWindow: number;
  /** {@link tokens} as a whole percent of {@link contextWindow}; `null` when `tokens` is. May pass 100. */
  percent: number | null;
}

/**
 * Which file of a subagent run a control is asking for. The three artifacts pi-subagent may name in
 * `details`, and the only three a card may offer: the child's own transcript, its harness run log
 * (`subagent.debugLog`), and the report spilled beside the transcript (`<transcript>.report.md`, settled runs
 * only). A card never asks for a file by name — the host maps this back to the path it recorded itself.
 */
export type SubagentArtifactKind = 'transcript' | 'runLog' | 'report';

export interface Attachment {
  /** Unique id for the webview to track this attachment. */
  id: string;
  /** Original filename. */
  name: string;
  /** MIME type, e.g. "image/png", "text/plain". */
  mimeType: string;
  /** Absolute path on disk, when the attachment came from a file (absent for clipboard pastes). */
  filePath?: string;
  /** Base64-encoded content (images) or text content (text files). */
  data: string;
  /** For images, the data URL ready for <img src>. */
  dataUrl?: string;
  /** File size in bytes. */
  size: number;
}

/**
 * One image a tool returned, with the payload deliberately left out: the card that
 * shows it asks the host for the bytes only when the reader expands it.
 */
export interface ToolImageRef {
  /**
   * The file the tool read, as the model wrote it in its arguments (may be relative
   * to the runtime cwd). Absent when the call has no path — a generated image, a
   * remote tool — which leaves the card nothing to load.
   */
  path?: string;
  mimeType: string;
  /** Decoded size of what the tool returned, in bytes. */
  bytes: number;
  /** Set once the host has delivered the pixels (see the `toolImage` host message). */
  dataUrl?: string;
  /** Size of the file actually rendered, when the host read it from disk. */
  size?: number;
  /**
   * When `dataUrl` arrived, so the webview can retire the oldest pixels first. Set by
   * the reducer alone — the host never fills it.
   */
  loadedAt?: number;
  /** Why the host could not supply the image (missing, too large, unsupported). */
  error?: string;
}

export interface AppMessage {
  role: 'user' | 'assistant' | 'system';
  /**
   * pi sends user and system messages with a bare string body (and an assistant
   * message with a block array), so both shapes are legal on the wire. Read
   * messages through `normalizeContent` (shared/blocks.ts) instead of assuming
   * an array — assigning a string straight into UI state crashes the timeline.
   */
  content: ContentBlock[] | string;
  timestamp?: number;
  /**
   * Milliseconds from `timestamp` until this response ended, measured by the runtime with a monotonic clock.
   * Only on a finished assistant response (and absent on a deferred one fetched later), which is why a rate
   * built from it is folded in at `message_end` and never assumed while the call is in flight.
   */
  durationMs?: number;
  api?: string;
  provider?: string;
  model?: string;
  usage?: Usage;
  stopReason?: string;
  /**
   * On a failed assistant reply (`stopReason: 'error'`), the provider's message. The UI already shows it
   * inline; it is what a failure notification has to say.
   */
  errorMessage?: string;
  responseId?: string;
  responseModel?: string;
  /** Attachments sent with a user message. */
  attachments?: Attachment[];
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  api?: string;
  baseUrl?: string;
  /** Whether the model supports reasoning / thinking. */
  reasoning?: boolean;
  /** Context window size in tokens. */
  contextWindow?: number;
  /** Maximum output tokens reported by the model. */
  maxTokens?: number;
  /** Default sampling parameters forwarded by pi from the model configuration. */
  samplingParams?: Record<string, unknown>;
  /** Sampling overrides keyed by pi thinking level. */
  samplingParamsByThinkingLevel?: Record<string, unknown>;
  /** Provider-specific reasoning effort keyed by pi thinking level. */
  thinkingLevelMap?: Record<string, unknown>;
  [k: string]: unknown;
}

// ============================================================================
// pi RPC — commands (host -> pi)
// ============================================================================

/** Queueing behaviour for `prompt` when the agent is already running. */
export type PromptStreamingBehavior = 'steer' | 'followUp';

/**
 * What pi did with a `prompt` command, in its response data.
 *
 * `handled` means an extension command or an input handler consumed the text: no run
 * starts, so no `agent_start`/`agent_settled` will ever arrive (`docs/rpc.md`).
 */
export type PromptDisposition = 'handled' | 'queued' | 'started';

export type RpcCommand =
  | {
      type: 'prompt';
      message: string;
      images?: unknown[];
      streamingBehavior?: PromptStreamingBehavior;
    }
  | { type: 'steer'; message: string; images?: unknown[] }
  | { type: 'follow_up'; message: string; images?: unknown[] }
  | { type: 'abort' }
  | { type: 'new_session'; parentSession?: string }
  | { type: 'get_state' }
  | { type: 'set_model'; provider: string; modelId: string }
  | { type: 'cycle_model' }
  | { type: 'get_available_models' }
  | { type: 'set_thinking_level'; level: ThinkingLevel }
  | { type: 'cycle_thinking_level' }
  | { type: 'get_available_thinking_levels' }
  | { type: 'set_steering_mode'; mode: string }
  | { type: 'set_follow_up_mode'; mode: string }
  | { type: 'compact'; customInstructions?: string }
  | { type: 'set_auto_compaction'; enabled: boolean }
  | { type: 'set_auto_retry'; enabled: boolean }
  | { type: 'abort_retry' }
  | { type: 'bash'; command: string; excludeFromContext?: boolean }
  | { type: 'abort_bash' }
  | { type: 'get_session_stats' }
  | { type: 'export_html'; outputPath?: string }
  | { type: 'switch_session'; sessionPath: string }
  | { type: 'fork'; entryId: string }
  | { type: 'clone' }
  | { type: 'get_fork_messages' }
  | { type: 'get_entries'; since?: string }
  | { type: 'get_tree' }
  | { type: 'get_last_assistant_text' }
  | { type: 'set_session_name'; name: string }
  | { type: 'get_messages' }
  | { type: 'get_commands' };

export type RpcCommandType = RpcCommand['type'];

/** A command as actually written to the wire, with correlation id. */
export type RpcRequest = RpcCommand & { id: string };

// ============================================================================
// pi RPC — responses & events (pi -> host)
// ============================================================================

export interface RpcResponse {
  id: string;
  type: 'response';
  command: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

export interface SessionState {
  model: ModelInfo | null;
  /**
   * Absent when nothing has been applied to the session: the runtime then uses the
   * model/provider default, which is what `amulet.thinkingLevel: disabled` produces.
   */
  thinkingLevel?: ThinkingLevel;
  isStreaming: boolean;
  isCompacting: boolean;
  steeringMode: string;
  followUpMode: string;
  sessionFile?: string;
  sessionId?: string;
  sessionName?: string;
  autoCompactionEnabled: boolean;
  messageCount: number;
  pendingMessageCount: number;
}

/**
 * One tool call made by another tool through `ctx.executeTool()` — the commands
 * a subagent runs, for example. Mirrors `NestedToolCallRecord` in
 * `@earendil-works/pi-ai`; pi attaches the list to the *parent's* tool-result
 * message as `nestedCalls` once the parent settles.
 */
export interface NestedToolCallRecord {
  id: string;
  name: string;
  /** Omitted when pi dropped it to stay under the record's byte budget. */
  arguments?: unknown;
  argumentsBytes?: number;
  status: 'ok' | 'error' | 'unfinished';
  durationMs?: number;
  error?: string;
}

/** Bounded record of a tool's nested calls; `complete` is false when truncated. */
export interface NestedToolCalls {
  calls: NestedToolCallRecord[];
  complete: boolean;
}

/**
 * pi's projection of a persisted `compaction` entry, and what `get_messages` returns in
 * its place: everything before the boundary is pruned from the list, so this message is the
 * only trace of a compaction the wire gives back — and only of the newest one. The host
 * filters it out of the history snapshot and answers `requestCompactions` from the session
 * file instead, so a boundary is shown by the compact-history list, not in the transcript.
 */
export interface CompactionSummaryMessage {
  role: 'compactionSummary';
  summary: string;
  tokensBefore: number;
  timestamp?: number;
}

/**
 * One compaction of the current session, as the compact-history list shows it: enough to pick a
 * boundary out of a list, and nothing that costs a summary transfer to draw. The summary text
 * itself — kilobytes per boundary — travels only with {@link CompactionDetail}.
 */
export interface CompactionBoundary {
  /** pi's persisted entry id, which is what a detail request asks back for. */
  id: string;
  /** When the compaction settled, in epoch ms (pi stores an ISO string). */
  timestamp: number;
  /** Context size the summary replaced. No `after` figure is persisted, so none is reported. */
  tokensBefore: number;
  /** Files the summary says were read / edited, as counts: the list counts, the dialog lists. */
  readCount: number;
  modifiedCount: number;
  /** Whether pi stored any summary text at all, so a row is never a dead end by surprise. */
  hasSummary: boolean;
}

/**
 * The full record of one boundary: the summary text plus the detail the runtime's own projection
 * drops. Bounded by design — `firstKeptEntryId` only says what the projection kept, and
 * `systemMessage` is a whole prompt per boundary; neither renders.
 */
export interface CompactionDetail {
  id: string;
  timestamp: number;
  tokensBefore: number;
  summary: string;
  readFiles?: string[];
  modifiedFiles?: string[];
  /** True when a pi extension wrote the summary instead of the built-in summariser. */
  fromHook?: boolean;
}

/**
 * One line of pi's persisted session file, reduced to what a branch walk needs. Entries are
 * appended in file order, which is not branch order, so `parentId` is what identifies the
 * path the live transcript actually sits on.
 */
export interface SessionEntryRef {
  id: string;
  parentId: string | null;
}

/**
 * pi's persisted `type: "compaction"` entry, as written by `SessionManager.appendCompaction`.
 * The durable counterpart of {@link CompactionResult}: it keeps the summarisation `usage` and
 * the read/modified file lists, but records no reason and no post-compaction estimate, and its
 * `timestamp` is an ISO string rather than the epoch ms the projected message carries. Only
 * `summary`, `tokensBefore` and the file lists reach the UI; `firstKeptEntryId` is *why* the
 * projection keeps one boundary, and the entry's `systemMessage` is deliberately not modelled —
 * it is a whole system prompt per boundary, for no rendering value.
 */
export interface CompactionEntry {
  type: 'compaction';
  id: string;
  parentId: string | null;
  timestamp: string;
  summary: string;
  firstKeptEntryId?: string;
  tokensBefore?: number;
  details?: { readFiles?: string[]; modifiedFiles?: string[] };
  usage?: Usage;
  /** True when a pi extension produced the summary instead of the built-in summariser. */
  fromHook?: boolean;
}

/**
 * One line of a history snapshot: a chat message, or one of the non-chat roles pi
 * interleaves with them (`toolResult` is handled by the reader, not by this union).
 */
export type HistoryMessage = AppMessage | CompactionSummaryMessage;

/**
 * Persisted `role: "toolResult"` message. Never rendered directly (it is not a
 * displayable role), but it carries tool results, `details` and `nestedCalls`, so
 * history reload reconstructs the tool state from it.
 */
export interface ToolResultMessage {
  role: 'toolResult';
  toolCallId: string;
  toolName?: string;
  content: ContentBlock[] | string;
  isError?: boolean;
  durationMs?: number;
  usage?: Usage;
  nestedCalls?: NestedToolCalls;
  details?: unknown;
}

/** Tool execution lifecycle events (keyed by toolCallId). */
export interface ToolExecutionStart {
  type: 'tool_execution_start';
  toolCallId: string;
  toolName: string;
  args?: unknown;
  /**
   * Present when this call was made by another tool (`ctx.executeTool()`): the id
   * of the calling tool call. pi names nested calls `<parentToolCallId>/<n>`, so
   * they can never collide with model-issued ids.
   */
  parentToolCallId?: string;
}
export interface ToolExecutionUpdate {
  type: 'tool_execution_update';
  toolCallId: string;
  toolName: string;
  args?: unknown;
  /** `details` is the tool's own progress payload (e.g. subagent status + report). */
  partialResult?: { content?: ContentBlock[] | string; details?: unknown };
  parentToolCallId?: string;
}
export interface ToolExecutionEnd {
  type: 'tool_execution_end';
  toolCallId: string;
  toolName: string;
  result?: { content?: ContentBlock[] | string; details?: unknown };
  isError?: boolean;
  /** On the wire since pi 1.x; not declared in older runtime typings. */
  durationMs?: number;
  parentToolCallId?: string;
}

/**
 * `message` is optional on all three: the runtime does emit these without a
 * payload, and typing it as required (plus an `as any` at the read site) let a
 * missing one through as an uncaught `undefined.content` that blanked the view.
 * Keep it optional so consumers are forced to handle the gap.
 */
export interface MessageStartEvent {
  type: 'message_start';
  message?: AppMessage;
}
/**
 * Streaming delta inside a `message_update` wire event.
 *
 * pi strips the cumulative `partial` snapshot from these events (see
 * `pi-coding-agent/dist/modes/json-event.d.ts`): the client is expected to build
 * the assistant message out of the deltas itself, while `contentIndex` addresses
 * the slot in the message's content array.
 */
export type AssistantStreamEvent =
  | { type: 'text_start'; contentIndex: number }
  | { type: 'text_delta'; contentIndex: number; delta: string }
  | { type: 'text_end'; contentIndex: number; content?: string }
  | { type: 'thinking_start'; contentIndex: number }
  | { type: 'thinking_delta'; contentIndex: number; delta: string }
  | { type: 'thinking_end'; contentIndex: number; content?: string }
  | {
      type: 'toolcall_start';
      contentIndex: number;
      id?: string;
      toolName?: string;
    }
  | { type: 'toolcall_delta'; contentIndex: number; delta: string }
  | { type: 'toolcall_end'; contentIndex: number; toolCall?: ToolCallBlock }
  | { type: 'start' | 'done' | 'error'; [k: string]: unknown }
  | { type: string; [k: string]: unknown };

export interface MessageUpdateEvent {
  type: 'message_update';
  /**
   * Usage of the assistant message being streamed, reported alongside each delta. It is
   * **per message**, not per turn: the counters reset at every `message_start`, stay
   * all-zero through the deltas, then jump to the real figures at that message's first
   * `*_end` — which is why the live throughput readout has to estimate what it counts
   * (`webview/src/components/progress-bar/token-rate.ts`).
   */
  usage?: Usage;
  assistantMessageEvent?: AssistantStreamEvent;
  /**
   * Only present on older pi runtimes; 1.x replaced it with
   * `assistantMessageEvent` deltas plus the authoritative `message_end`.
   */
  message?: AppMessage;
}
export interface MessageEndEvent {
  type: 'message_end';
  message?: AppMessage;
}

/**
 * The union of streamed session events. This is deliberately open: the runtime
 * emits more event types than we render, and we forward everything to the webview.
 */
export type RpcEvent =
  | { type: 'agent_start' }
  /**
   * The low-level loop is done and the reply is finished. `willRetry` is set by the runtime, not by us:
   * true means a retry attempt follows, so this reply is not the last word. A run emits this more than once
   * whenever the loop re-enters — auto-retry, truncation recovery, or a compaction that resumes the turn —
   * each time with its own finished reply.
   */
  | { type: 'agent_end'; messages?: AppMessage[]; willRetry?: boolean }
  /** The whole run settled, retries and post-run compaction included. Can land minutes after `agent_end`. */
  | { type: 'agent_settled'; aborted?: boolean }
  | { type: 'turn_start' }
  | { type: 'turn_end'; message?: AppMessage; toolResults?: unknown[] }
  | MessageStartEvent
  | MessageUpdateEvent
  | MessageEndEvent
  | { type: 'text'; text: string }
  | ToolExecutionStart
  | ToolExecutionUpdate
  | ToolExecutionEnd
  | CompactionStartEvent
  | CompactionEndEvent
  | SummarizationRetryScheduled
  | SummarizationRetryAttemptStart
  | SummarizationRetryFinished
  | { type: 'auto_retry_start'; [k: string]: unknown }
  | { type: 'auto_retry_end'; [k: string]: unknown }
  | { type: 'model_select'; [k: string]: unknown }
  | { type: 'thinking_level_changed'; level: ThinkingLevel }
  | { type: 'session_info_changed'; [k: string]: unknown }
  | { type: 'session_shutdown'; [k: string]: unknown }
  | { type: 'extension_error'; [k: string]: unknown }
  | { type: string; [k: string]: unknown };

/**
 * Why a compaction ran. `manual` is the `compact` command (our button, pi's `/compact`);
 * `threshold` and `overflow` are the runtime's own automatic paths, which reach the same
 * event pair, so the UI learns about compaction from the stream and not from its own command.
 */
export type CompactionReason = 'manual' | 'threshold' | 'overflow';

/** The summarisation outcome pi returns from `compact` and attaches to `compaction_end`. */
export interface CompactionResult {
  /** The full summary text, including the appended read/modified file lists. */
  summary: string;
  firstKeptEntryId?: string;
  tokensBefore: number;
  /**
   * Heuristic estimate over the rebuilt context, not a provider count. It is the only
   * post-compaction figure available until a fresh assistant response reports usage.
   */
  estimatedTokensAfter?: number;
  /** Usage of the summarisation call(s); custom compaction handlers may omit it. */
  usage?: Usage;
  details?: { readFiles?: string[]; modifiedFiles?: string[] };
}

export interface CompactionStartEvent {
  type: 'compaction_start';
  /** Absent on pi builds that predate the `reason` field. */
  reason?: CompactionReason;
}

/**
 * End of one compaction. Note the asymmetry the UI has to handle: `result` is absent on the
 * wire when the summary failed (JSON drops `undefined`), cancellation is reported by
 * `aborted: true` with no `errorMessage`, and there is no `cancelled` field at all.
 */
export interface CompactionEndEvent {
  type: 'compaction_end';
  reason?: CompactionReason;
  result?: CompactionResult;
  aborted?: boolean;
  /** True when the runtime will retry the turn on the freshly compacted context. */
  willRetry?: boolean;
  errorMessage?: string;
}

/** The summariser hit a provider error and is waiting out a retry backoff. */
export interface SummarizationRetryScheduled {
  type: 'summarization_retry_scheduled';
  attempt?: number;
  maxAttempts?: number;
  delayMs?: number;
  errorMessage?: string;
}

/** A retry of the summarisation call is running. */
export interface SummarizationRetryAttemptStart {
  type: 'summarization_retry_attempt_start';
  source?: string;
  reason?: CompactionReason;
}

/** The retry loop is over (success or the calls gave up) — compaction itself may still run. */
export interface SummarizationRetryFinished {
  type: 'summarization_retry_finished';
}

/** Extension-UI request emitted by pi extensions (dialogs, notifications, etc). */
export interface ExtensionUiRequest {
  type: 'extension_ui_request';
  id: string;
  method:
    | ExtensionUiModalMethod
    | 'notify'
    | 'setStatus'
    | 'setWidget'
    | 'setTitle'
    | 'set_editor_text';
  [k: string]: unknown;
}

export interface ExtensionUiResponse {
  type: 'extension_ui_response';
  id: string;
  cancelled?: boolean;
  value?: unknown;
  confirmed?: boolean;
}

/** The methods that await a reply (the others are fire-and-forget notifications/status updates). */
export type ExtensionUiModalMethod = 'confirm' | 'select' | 'input' | 'editor';

/**
 * pi blocks the tool call until it gets an `extension_ui_response` for these, so the request is shown on
 * every live surface and answered exactly once — see `ui-request-routing` on the host.
 */
export const MODAL_UI_METHODS: readonly ExtensionUiModalMethod[] = [
  'confirm',
  'select',
  'input',
  'editor',
];

// ============================================================================
// Session browsing / stats / commands / forking
// ============================================================================

export interface SessionInfo {
  path: string;
  id: string;
  name?: string;
  firstMessage: string;
  messageCount: number;
  created: number;
  modified: number;
  current?: boolean;
}

export interface SessionStats {
  /** Mirrored from `get_state`; pi includes both so the two sources agree. */
  sessionFile?: string;
  sessionId?: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  /**
   * Absent when the runtime has nothing to measure against (no model resolved,
   * or a compaction that left the session without a context window), so readers
   * must treat it as optional.
   */
  contextUsage?: {
    /** Null immediately after a compaction, until a fresh assistant response reports usage. */
    tokens: number | null;
    contextWindow: number;
    percent: number | null;
  };
}

export interface CommandInfo {
  name: string;
  /** `'extension'` | `'prompt'` | `'skill'` | `'built-in'` (this client's own additions). */
  source: string;
  description?: string;
  /**
   * Where pi found the command, as it reports it (`dist/modes/rpc/rpc-mode.js:540-566`).
   * Only `prompt` and `skill` rows are file-backed, and their `path` is the markdown file
   * pi itself reads at expansion time — which is the one way this client can learn a
   * template's argument shape, since `argumentHint` is TUI-only and never crosses the wire.
   * Extension commands carry a `.ts` path and there is nothing to read there, so the
   * webview must not treat their presence as an invitable template.
   */
  sourceInfo?: CommandSourceInfo;
}

/** pi's `SourceInfo` (`dist/core/source-info.d.ts:4-11`), trimmed to what the client uses. */
export interface CommandSourceInfo {
  /** File or pseudo-path: a prompt `.md`, a `SKILL.md`, or `builtin:<name>` for nothing on disk. */
  path?: string;
  source?: string;
  scope?: 'user' | 'project' | 'temporary';
  origin?: 'package' | 'top-level';
  /** Skill dir / agent dir — the root the resource's own relative paths resolve against. */
  baseDir?: string;
}

/**
 * One prompt template or skill read off disk, for the insert dialog.
 *
 * The host is the only one who can read the file, and it reads exactly the bytes pi would
 * have expanded — frontmatter stripped, newlines normalised. `body` is the template source,
 * placeholders and all: the webview owns substitution (`shared/prompt-template.ts`) so the
 * preview tracks the argument fields as they are typed.
 */
export interface PromptResource {
  /** pi's command name, skills namespaced as pi reports them (`skill:pdf-tools`). */
  name: string;
  kind: 'prompt' | 'skill';
  path: string;
  /** Skill only: the directory its `References are relative to …` sentence names. */
  baseDir?: string;
  /** The file's `argument-hint` frontmatter, when it declares one. */
  hint?: string;
  body: string;
}

/**
 * One answer to `requestProjectFiles`: the project's file paths, relative to the
 * runtime's working directory and always in POSIX form (`webview/src/store.ts`).
 * The webview has no filesystem, so the host lists them and the webview ranks them.
 */
export interface ProjectFilesResult {
  /**
   * Request this answer belongs to. A listing that arrives after a newer request — or
   * after a runtime restart moved the working directory — must be discarded, and the id
   * is the only thing that can tell the two apart.
   */
  requestId: number;
  /** Working directory the scan ran in, so a stale cache can be recognised as stale. */
  cwd: string;
  paths: string[];
  /** The scan hit the host's cap: this is a prefix of the tree, not the whole of it. */
  truncated: boolean;
  error?: string;
}

export interface ForkMessage {
  entryId: string;
  text: string;
}

// ============================================================================
// Provider login (auth.json)
// ============================================================================

/** The top-level method chosen in the Provider Login dialog. */
export type ProviderLoginMethod = 'subscription' | 'apiKey';

/** OAuth transport for subscription logins. */
export type ProviderLoginTransport = 'browser' | 'device';

/**
 * A credential-write request emitted by the Provider Login dialog.
 *
 *  - `apiKey`: the host writes `{ type: 'api_key', key }` under `providerId`
 *    into auth.json directly (covers the "Log in to a provider" and
 *    "Use an API key" methods).
 *  - `oauth`: a subscription login. OAuth tokens cannot be minted from the
 *    webview, so the host hands off to the `pi` CLI's real login flow, which
 *    performs the handshake and writes the `oauth` entry to the same auth.json.
 */
export type ProviderLoginRequest =
  | {
      kind: 'apiKey';
      /** auth.json key, e.g. "anthropic", "deepseek". */
      providerId: string;
      /** Human label, used in notifications. */
      providerLabel: string;
      apiKey: string;
    }
  | {
      kind: 'oauth';
      providerId: string;
      providerLabel: string;
      transport?: ProviderLoginTransport;
      /** GitHub Enterprise host, when logging in to Copilot against a GHE instance. */
      gheHost?: string;
    };

/** Snapshot of which providers already have an entry in auth.json. */
export interface AuthStatus {
  /** Provider keys present in auth.json. */
  providers: string[];
  /** Absolute path to the resolved auth.json (present or not). */
  path: string;
}

/**
 * Outcome of an API-key provider login, sent after the host has written
 * auth.json and auto-restarted the runtime so the model list refreshes.
 */
export interface ProviderLoginResult {
  providerId: string;
  providerLabel: string;
  ok: boolean;
  /** Present when `ok` is false. */
  error?: string;
}

// ============================================================================
// Host <-> Webview protocol
// ============================================================================

export type RuntimePhase = 'starting' | 'ready' | 'error' | 'stopped';

export interface RuntimeStatus {
  phase: RuntimePhase;
  message?: string;
  binaryPath?: string;
  cwd?: string;
  /** Version reported by the resolved pi binary (`pi --version`); travels with
   * the runtime so it stays in sync when the binary path changes. */
  agentVersion?: string;
}

/** Messages sent from the webview to the extension host. */
export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'sendMessage'; text: string; attachments?: Attachment[] }
  | { type: 'steer'; text: string }
  | { type: 'abort' }
  | { type: 'newChat' }
  | { type: 'setModel'; provider: string; modelId: string }
  | { type: 'cycleModel' }
  | { type: 'setThinkingLevel'; level: ThinkingLevel }
  /**
   * Drop the level `amulet.thinkingByModel` remembers for the model this runtime is on, so the next
   * switch to it lands on pi's own answer instead. The surface names no model: the host reads the
   * one the runtime reported, which is the only spelling that cannot be aimed at another model.
   */
  | { type: 'forgetThinkingLevel' }
  | { type: 'compact' }
  | { type: 'requestModels' }
  | { type: 'requestThinkingLevels' }
  | { type: 'requestState' }
  | { type: 'restart' }
  | { type: 'showLog' }
  | { type: 'requestSessions' }
  | { type: 'switchSession'; path: string }
  | { type: 'deleteSession'; path: string }
  | { type: 'deleteAllSessions' }
  | { type: 'renameSession'; path: string; name: string }
  | { type: 'openSessionInEditor'; path: string }
  | { type: 'requestStats' }
  /**
   * Ask for the compactions of the session the runtime has loaded, for the compact-history list.
   * On demand by design: the list is read off the session file, and the summaries it stands for
   * stay there until one is opened. `requestId` echoes back so a list that lands after a session
   * switch is dropped instead of shown as the new session's.
   */
  | { type: 'requestCompactions'; requestId: number }
  /** Ask for one boundary's summary text, by its persisted entry id. */
  | { type: 'requestCompactionDetail'; id: string }
  | { type: 'requestCommands' }
  /**
   * Read one prompt template or skill for the insert dialog. On demand by design: a
   * session reports dozens of templates, several kilobytes each, and only the one the
   * human is about to insert is ever needed. `requestId` echoes back so an answer that
   * lands after the dialog moved on is dropped rather than shown as the new one's.
   */
  | { type: 'requestPromptResource'; name: string; requestId: number }
  /**
   * Ask for the project's file paths to complete an `@`-mention. `force` skips the
   * host's short-lived cache: the webview asks again when a search finds nothing, which
   * is also the case for a file the agent has just created.
   */
  | { type: 'requestProjectFiles'; requestId: number; force?: boolean }
  | { type: 'openForkPicker' }
  /** Branch from one specific user turn (resolved to an entry id host-side). */
  | { type: 'forkFromMessage'; text: string }
  | { type: 'editAndFork'; entryId: string; text: string }
  /**
   * Context surgery. All three edit operations address a **tool call id**, never a pi entry id: a live
   * card has the former and history messages carry no id at all, while entry ids belong to the child
   * process — the bridge resolves one to the other (`pi-bridge/target-resolver.ts`).
   *
   * They change what the *model* reads on the next request. The transcript, the session file and every
   * string handed back to pi keep the original text — same rule as the privacy censoring.
   */
  | { type: 'omitFromContext'; toolCallId: string }
  /** Replace the text of one tool result (or reply) for all future requests. */
  | { type: 'replaceContextContent'; toolCallId: string; content: string }
  /** Undo an omission or a replacement by re-editing the entry back to its persisted content. */
  | { type: 'restoreContextEntry'; toolCallId: string }
  /**
   * Rewind the conversation to one user message: everything after it leaves the model's context. Same
   * session file (pi's `navigateTree`), unlike a fork, which is what keeps "Branch from here" a
   * different action with a different result.
   */
  | { type: 'revertToMessage'; text: string; occurrence?: 'newest' | number }
  /** Go back to the leaf the last successful revert abandoned. */
  | { type: 'undoRevert' }
  /**
   * Stop one **executing command** — not the turn.
   *
   * The bridge signals the process group pi spawned for that call, so the command ends, its result comes back
   * non-zero and annotated, and the run goes on with the same conversation and the same warm child. That is the
   * whole difference from {@link abort}, which cancels the run's signal and therefore the turn.
   *
   * `note` is the human's own words, and it is the only text that reaches the model: an empty one is a valid
   * answer, exactly as an empty note on pi-gate's "Abort with reason" still aborts. Addressed by tool call id,
   * which works for a nested (subagent) call too — the child has no session entry, but its command really runs.
   */
  | { type: 'stopToolCall'; toolCallId: string; note?: string }
  /**
   * Stop one running **subagent** — the child, not the turn, and not one command inside it.
   *
   * A subagent is an in-process session, so there is no process for the bridge to signal: the lever belongs to
   * the extension that started the child, and the bridge calls it through the shared stop API. `note` reaches
   * the parent model at the head of the child's report, and the parent's turn goes on with whatever the child
   * managed to write. Addressed by the id of the `subagent` tool call, never by "whichever run is live".
   */
  | { type: 'stopSubagentCall'; toolCallId: string; note?: string }
  | { type: 'exportChat' }
  | { type: 'openInEditor' }
  | { type: 'setAutoCompaction'; enabled: boolean }
  /** Persist the "Uncollapse thinking" preference (`amulet.expandThinking`). */
  | { type: 'setExpandThinking'; enabled: boolean }
  /** Persist the "Uncollapse subagents" preference (`amulet.expandSubagent`). */
  | { type: 'setExpandSubagent'; enabled: boolean }
  /** Persist the "Privacy mode" preference (`amulet.privacyMode`). */
  | { type: 'setPrivacyMode'; enabled: boolean }
  /** Persist the "Line breaks" preference (`amulet.preserveLineBreaks`). */
  | { type: 'setPreserveLineBreaks'; enabled: boolean }
  /** Persist the "Reduced motion" preference (`amulet.reducedMotion`). */
  | { type: 'setReducedMotion'; enabled: boolean }
  /** Persist the "Sticky approval alerts" preference (`amulet.notifySticky`). */
  | { type: 'setNotifySticky'; enabled: boolean }
  /** Persist the "Click to focus" preference (`amulet.notifyClickToFocus`). */
  | { type: 'setNotifyClickToFocus'; enabled: boolean }
  | { type: 'openPiFolder' }
  /** Run `pi update --all --force` against the configured pi binary. */
  | { type: 'updatePi' }
  | { type: 'openSettings' }
  | { type: 'pickFiles' }
  /**
   * Ask the host for the bytes of one image a tool returned, keyed by call and position
   * in its result. Sent only while the requesting card is expanded — a collapsed card
   * never pulls an image across. The type is not asked for: the host reads the file's own
   * signature, so a path cannot be dressed up as something it is not.
   */
  | {
      type: 'loadToolImage';
      toolCallId: string;
      index: number;
      path: string;
    }
  /** Open the file behind a tool image in the VS Code viewer (full size). */
  | { type: 'openToolImage'; toolCallId: string; path: string }
  /**
   * Open one artifact a subagent run wrote — its transcript, its harness run log, or its spilled report —
   * in the workbench's own editor.
   *
   * Addressed by the **parent `subagent` tool call id plus which artifact**, never by a path: the files
   * belong to the child process, so the host is the only party that may name them, and it resolves the pair
   * against the paths it read off the wire itself ({@link ChatBridge.subagentLogs}). A path from this surface
   * would be a request to open whatever a webview asks for — the same rule `prompt-resource.ts` applies to
   * template files.
   */
  | {
      type: 'openSubagentArtifact';
      toolCallId: string;
      kind: SubagentArtifactKind;
    }
  /**
   * Proof that this webview actually painted a forwarded dialog. The host cannot tell by itself:
   * `WebviewView.visible`/`WebviewPanel.visible` start out `false` and are only pushed by
   * `onDidChangeVisibility`, so a surface can be on screen and still report `false` (or the reverse).
   * `visible` therefore comes from the webview's own layout — a detached or `display:none` webview
   * measures 0×0 — and lets the host skip its native fallback.
   */
  | { type: 'extensionUiShown'; id: string; visible: boolean }
  /**
   * Proof that this webview is *holding* a forwarded dialog instead of painting it. A surface renders one
   * question at a time, so a pi-gate approval and a subagent budget dialog can be parked at once and only
   * the first can prove a paint — without this signal the host reads the second one's silence as "nobody
   * showed it" and answers it through VS Code's own dialog, on top of the Amulet dialog still on screen.
   * The host therefore postpones its native fallback until the dialog in front is answered, then gives this
   * one a fresh window to paint — with a ceiling, so a queue that stopped advancing still reaches a human
   * (see `queueUiRequest`).
   */
  | { type: 'extensionUiQueued'; id: string }
  | { type: 'openExternal'; url: string }
  | { type: 'copyText'; text: string }
  | { type: 'requestAuthStatus' }
  | { type: 'openAuthFile' }
  | { type: 'providerLogin'; request: ProviderLoginRequest }
  | { type: 'log'; level: 'info' | 'warn' | 'error'; text: string }
  | { type: 'extensionUiResponse'; response: ExtensionUiResponse }
  /**
   * Ask for the configured pi packages (`packages` HostMessage). The caller owns the id and only
   * accepts the answer that carries it, so a listing that lands after a newer request — or after a
   * workspace folder switch moved the project file — cannot be drawn as the other one's.
   */
  | { type: 'requestPackages'; requestId: number }
  /** Run `pi install <source>` (add `-l` for {@link scope} `project`) and answer `packageOpResult`. */
  | {
      type: 'installPackage';
      opId: number;
      source: string;
      scope: PackageScope;
    }
  /** Run `pi remove <source>` for {@link scope}, which also drops the declaration. */
  | {
      type: 'removePackage';
      opId: number;
      source: string;
      scope: PackageScope;
    }
  /**
   * Flip one declaration between loaded and autoload-disabled by editing the settings file that
   * holds it — no install work, so it is instant and never touches the network. The declaration is
   * picked by {@link index} within {@link scope}, and by source as a cross-check: two spellings of
   * one package can sit in one file, and the row that was clicked must not edit the other.
   */
  | {
      type: 'setPackageEnabled';
      opId: number;
      source: string;
      index: number;
      scope: PackageScope;
      enabled: boolean;
    }
  /** Terminate the `pi install`/`pi remove` child this bridge is waiting on. */
  | { type: 'cancelPackageOperation' }
  /** Restart the pi runtimes so they load what the settings files now declare. */
  | { type: 'reloadPackages'; opId: number }
  /**
   * Ask whether any enabled package has an update available (`packageUpdates` HostMessage).
   * {@link force} skips the host cache and re-runs the network checks; without it a fresh cached
   * answer is posted as-is, so opening the dialog costs nothing when the check already ran.
   */
  | { type: 'requestPackageUpdates'; requestId: number; force?: boolean }
  /**
   * Run `pi update --extension <source>`: move one package's checkout to its update target.
   * No scope, because pi matches the source by package identity across both settings files.
   */
  | { type: 'updatePackage'; opId: number; source: string }
  /**
   * Run `pi update --extensions` — every package at once. The dialog's "Update all" and the
   * topbar icon's right-click share this; the host reloads the runtimes afterwards when idle.
   */
  | { type: 'updateAllPackages'; opId: number }
  /**
   * Ask for the configured MCP servers (`mcpServers` HostMessage), addressed by the same
   * request-id rule as `requestPackages`: the two `mcp.json` files belong to the runtime's
   * folder, and a stale listing must not be drawn as the current one's.
   */
  | { type: 'requestMcpServers'; requestId: number }
  /**
   * Enable or disable one server by editing the `mcp.json` that owns that decision — pi's own
   * rule, and the only route: pi exposes no RPC command and no CLI subcommand for it. With
   * {@link inProject} the write is a **project override** of a global server (pi's "…in this
   * project"), which the host refuses for a project it has not accepted as trusted.
   */
  | {
      type: 'setMcpEnabled';
      opId: number;
      name: string;
      enabled: boolean;
      inProject: boolean;
    }
  /**
   * Change one server's `exposure`, saved to the file that already owns the server — exactly
   * what `/mcp`'s Exposure menu does, and the control that answers "this server put 250 tools in
   * the prompt": nothing about the server is turned off, its tools simply stop being declared.
   */
  | {
      type: 'setMcpExposure';
      opId: number;
      name: string;
      exposure: McpExposure;
    }
  /** Restart the pi runtimes so they connect what the `mcp.json` files now say. */
  | { type: 'reloadMcpServers'; opId: number }
  /**
   * Rewrite the composer draft into a thorough prompt (**Prompt Enhancer**). The host runs the
   * rewrite on a throwaway pi child — Level 1 with no tools, Level 2 with a read-only file toolset
   * — never through the session's child, so a polish cannot queue behind a turn, cannot touch the
   * session's model or thinking level, and cannot cost the conversation's prompt cache. Activity
   * streams back on `enhanceProgress` and the answer on `enhanceResult`, both carrying this
   * {@link requestId}; the surface owns the id and only accepts its own answers.
   */
  | {
      type: 'enhancePrompt';
      requestId: number;
      level: EnhanceLevel;
      text: string;
    }
  /** End the enhancement behind {@link requestId}: the child is killed and the answer says `cancelled`. */
  | { type: 'stopEnhance'; requestId: number };

/** Messages sent from the extension host to the webview. */
export type HostMessage =
  | { type: 'runtimeStatus'; status: RuntimeStatus }
  | { type: 'rpcEvent'; event: RpcEvent }
  | { type: 'state'; state: SessionState }
  | { type: 'models'; models: ModelInfo[] }
  /** Levels the current model supports, per `get_available_thinking_levels`. */
  | { type: 'thinkingLevels'; levels: ThinkingLevel[] }
  | { type: 'history'; messages: HistoryMessage[] }
  | { type: 'config'; config: WebviewConfig }
  | { type: 'focusInput' }
  | { type: 'insertText'; text: string }
  /**
   * One line the host has to say about the transcript, that pi never emitted: a host-side
   * observation the human would otherwise experience as silence. Renders as its own
   * `role: 'system'` row, outside anybody's reply.
   */
  | { type: 'notice'; text: string }
  /**
   * What a Stop button actually did, keyed by the call it was pressed on.
   *
   * The ack exists because the alternative is a button that lies: pi settles a stopped call in milliseconds, so
   * a card cannot tell "the runtime signalled my process" from "the runtime refused, and that command is still
   * hanging" — and a refusal the human only reads in a toast that already disappeared is the experience this
   * feature was reported as broken for.
   */
  | {
      type: 'toolStopResult';
      toolCallId: string;
      /** Which of the two levers was pulled: one command's process, or one subagent run. */
      kind: StopKind;
      ok: boolean;
      /** The bridge's own sentence for why nothing was stopped. */
      error?: string;
    }
  | { type: 'pickedFiles'; files: Attachment[] }
  /**
   * Answer to `loadToolImage`, keyed by the call and position that asked for it. `error`
   * replaces `dataUrl` when the file is gone, unreadable or not a renderable image.
   */
  | {
      type: 'toolImage';
      toolCallId: string;
      index: number;
      path: string;
      mimeType?: string;
      dataUrl?: string;
      size?: number;
      error?: string;
    }
  | { type: 'sessions'; sessions: SessionInfo[] }
  | { type: 'stats'; stats: SessionStats }
  /**
   * Answer to `requestCompactions`: the compactions of the branch the loaded session ends on,
   * newest first, summaries left out. `sessionFile` is the file they came from, so the webview can
   * tell a list of the old session from one of the session it is on now.
   */
  | {
      type: 'compactions';
      requestId: number;
      sessionFile: string | null;
      boundaries: CompactionBoundary[];
    }
  /**
   * Answer to `requestCompactionDetail`. Null when that entry is no longer in the session file —
   * the list was taken before a switch, a fork or a delete — which the dialog says out loud
   * rather than showing an empty summary.
   */
  | { type: 'compactionDetail'; id: string; detail: CompactionDetail | null }
  | { type: 'commands'; commands: CommandInfo[] }
  /**
   * Answer to `requestPromptResource`. Null `resource` with an `error` when the name is not
   * a file-backed command, or the file is gone — the dialog then says so and keeps the
   * invocation it was opened with, because a hand-typed `/name` still works in pi.
   */
  | {
      type: 'promptResource';
      requestId: number;
      name: string;
      resource: PromptResource | null;
      error?: string;
    }
  | { type: 'projectFiles'; result: ProjectFilesResult }
  | { type: 'enterForkMode'; entryId: string; text: string }
  /**
   * What the model may no longer re-read, on the branch the transcript is showing. Pushed with every
   * history snapshot (and after every edit op), because the projected history *loses* an omitted tool
   * result — the badge is the only thing that says the card is not broken.
   */
  | { type: 'contextEdits'; edits: ContextEditView[] }
  /** Outcome of a revert, so the transcript can say what left and offer the way back. */
  | { type: 'revertResult'; result: RevertResult }
  /**
   * Whether the context-surgery bridge is live in this runtime. Capability state, not a setting echo:
   * an old pi, a disabled `amulet.contextEditing` or a missing bundle each end up here, and the menu
   * items are hidden rather than failing when the human clicks.
   */
  | {
      type: 'bridgeStatus';
      available: boolean;
      capabilities?: BridgeCapabilities;
    }
  | { type: 'authStatus'; status: AuthStatus }
  | { type: 'providerLoginResult'; result: ProviderLoginResult }
  | { type: 'extensionUiRequest'; request: ExtensionUiRequest }
  /**
   * Retract a dialog the host already forwarded: another surface (or VS Code's native dialog) answered
   * it, so this copy must disappear without sending a second answer.
   */
  | { type: 'extensionUiDismiss'; id: string }
  /** Answer to `requestPackages`. */
  | { type: 'packages'; result: PackageListResult }
  /** Outcome of an install / remove / enable / disable / reload / update, shown inline in the dialog. */
  | { type: 'packageOpResult'; result: PackageOpResult }
  /**
   * Answer to `requestPackageUpdates`, and the unsolicited push after a successful update —
   * {@link PackageUpdatesResult.requestId} is null on the pushes no surface asked for.
   */
  | { type: 'packageUpdates'; result: PackageUpdatesResult }
  /** Answer to `requestMcpServers`. */
  | { type: 'mcpServers'; result: McpListResult }
  /** Outcome of an enable / disable / exposure / reload, shown inline in the dialog. */
  | { type: 'mcpOpResult'; result: McpOpResult }
  /** One condensed activity event of a running enhancement (tool rows and the live text). */
  | { type: 'enhanceProgress'; requestId: number; event: EnhanceEvent }
  /**
   * Final outcome of an enhancement: on `ok` the text is the cleaned rewrite the dialog offers to
   * Insert or Copy; every failure arrives as a sentence, never as a silence.
   */
  | { type: 'enhanceResult'; requestId: number; result: EnhanceResult };

// ============================================================================
// Context surgery (Omit / Edit context content / Revert)
// ============================================================================

/**
 * One context edit as the webview renders it: the badge on a tool card, plus the original text the
 * transcript must keep showing after a reload (the projection has already dropped or replaced it).
 *
 * {@link ContextEditView.kind} `applying` means the bridge accepted the edit and holds it in memory —
 * it is in effect for the next request, but the durable `context_edit` entry only lands at the next
 * turn boundary, so a reload before that forgets it.
 */
export interface ContextEditView {
  /** Set when the edit is (or was) the output of a tool call — that id is what a card is keyed by. */
  toolCallId?: string;
  /** pi's session entry id. The host never derives one; it only carries it back for identity. */
  entryId: string;
  kind: 'omitted' | 'replaced' | 'applying' | 'failed';
  /** The text the model reads now, for a replacement. */
  replacementText?: string;
  /** What was really persisted, so the transcript can show what the model no longer sees. */
  originalText: string;
  /** Set for {@link kind} `failed`, which is why the badge says "could not" instead of "omitted". */
  error?: string;
  /**
   * The newest compaction already summarised this entry out of the context, so the edit does nothing the
   * model will notice — the badge says "already compacted away" rather than pretending otherwise.
   */
  preCompaction?: boolean;
}

/** What a revert did, as the host reports it. */
export interface RevertResult {
  /** The leaf the conversation moved away from — what `undoRevert` returns to. */
  revertedFrom: string;
  /** Entries the move left behind on this branch. */
  abandonedCount: number;
  ok: boolean;
  /** The sentence for the transcript row: pi's own reason on a refusal. */
  message: string;
}

// ============================================================================
// Pi packages (an npm / git / local unit shipping extensions, skills, prompts, themes)
// ============================================================================

/** Which settings file holds a declaration: `~/.pi/agent/settings.json` or `<cwd>/.pi/settings.json`. */
export type PackageScope = 'user' | 'project';

/** Pi's own taxonomy of a package source string. */
export type PackageSourceKind = 'npm' | 'git' | 'local';

/** What one package can add to pi. Mirrors pi's own `RESOURCE_TYPES`. */
export type PackageResourceKind =
  'extensions' | 'skills' | 'prompts' | 'themes';

/**
 * One `packages` array element, read back as a row. A declaration pi cannot identify is still
 * listed — with {@link PackageEntry.error} — because a hand-edited settings file must never make
 * the whole list disappear.
 */
export interface PackageEntry {
  /** The declaration verbatim, which is also what `pi remove` has to be given. */
  source: string;
  scope: PackageScope;
  /** Position in the settings file's `packages` array, which is what an operation targets. */
  index: number;
  kind: PackageSourceKind;
  /** Short display name (npm package name, git repo, or local directory). */
  name: string;
  /**
   * pi's dedupe key (`npm:<name>`, `git:<host>/<path>`, `local:<resolved path>`): what identifies the
   * package behind the source string, so two spellings of one package are recognised as such here too.
   */
  identity: string;
  /** False for the object form with `autoload: false`, which is how pi disables a package. */
  enabled: boolean;
  /** Object form: pi narrows its resources, and `pi list` marks it `(filtered)`. */
  filtered: boolean;
  /** Object form with explicit `extensions`/`skills`/`prompts`/`themes` arrays worth preserving. */
  hasFilters: boolean;
  /** Where pi loads it from, when the source resolves to a path. */
  installedPath?: string;
  /** {@link installedPath} exists, so pi can actually load the package.
   * False is the "failed to install" state pi itself only warns about at startup. */
  installed: boolean;
  version?: string;
  description?: string;
  author?: string;
  /**
   * What the package on disk offers, discovered from its `pi` manifest or conventional directories.
   * A declaration-level filter (`"extensions": []`) can still hold a kind back, so this describes
   * the package rather than what the current run will load.
   */
  resourceKinds?: PackageResourceKind[];
  /**
   * Set when pi will not act on this declaration: another entry for the same package took
   * precedence (a project declaration replaces a user one, and an earlier one wins in one file), so
   * toggling or removing this row could not change what loads. The reason belongs to the row, because
   * a control that does nothing has to say why.
   */
  shadowed?: string;
  /** Why this row is inert (unreadable settings file, unrecognised source). */
  error?: string;
}

export interface PackageListResult {
  requestId: number;
  /** Runtime working directory, which is what `project` scope means. */
  cwd: string;
  userSettingsFile: string;
  projectSettingsFile: string;
  /** Pi reads the project file only after the folder is trusted; untrusted rows are inert. */
  projectTrusted: boolean;
  packages: PackageEntry[];
  /**
   * The declarations moved since this runtime started, so what pi loaded differs from what the
   * files say and a reload is owed. Content, not mtime: pi itself rewrites settings.json on
   * unrelated changes, which must not read as a pending package change.
   */
  reloadRequired: boolean;
  /** Per-file read/parse failures, listed so a broken file explains its own empty row set. */
  errors: string[];
}

export type PackageOperation =
  'install' | 'remove' | 'enable' | 'disable' | 'reload' | 'update';

export interface PackageOpResult {
  op: PackageOperation;
  /** Id of the request that started this operation, so an answer is matched to the row that asked. */
  opId: number;
  /** Source the op acted on (`reload` has none). */
  source: string;
  ok: boolean;
  /** Killed through `cancelPackageOperation` before finishing. */
  cancelled?: boolean;
  /** `pi` child exit code, or null when it never ran. Only for CLI-backed ops. */
  exitCode?: number | null;
  /** Failure detail or command output tail, so the dialog can say what the registry said. */
  output?: string;
}

/**
 * One enabled package that `pi update` would move. Addressed by {@link PackageEntry.identity}
 * rather than by source, because pi updates one package through every declaration of it, and the
 * row that was listed when the check ran may have been re-spelled since.
 */
export interface PackageUpdateInfo {
  identity: string;
  /** Installed npm version, or the short sha of the git checkout. */
  current: string;
  /** What `pi update` would move it to: npm version, or the short sha of the remote ref. */
  latest: string;
}

export interface PackageUpdatesResult {
  /** The request this answers, or null when the host pushed it on its own. */
  requestId: number | null;
  /** Runtime working directory the check covered, same rule as {@link PackageListResult.cwd}. */
  cwd: string;
  /** `Date.now()` when the check finished, so the dialog can say when it last looked. */
  checkedAt: number;
  /** Only packages an update would actually change; disabled and pinned ones never appear. */
  updates: PackageUpdateInfo[];
}

// ============================================================================
// Pi MCP servers (the global and the project `mcp.json`)
// ============================================================================

/**
 * One round trip of the MCP manager. Rows come from the two `mcp.json` files, never from the running
 * child: pi has no RPC command for MCP state, so a row states what the **files** say, and
 * {@link McpListResult.reloadRequired} is what says whether the running child agrees with them yet.
 */
export interface McpListResult {
  requestId: number;
  /** The runtime's folder, which owns the project file. */
  cwd: string;
  globalFile: string;
  /** Path of the project file whether or not it is read — the dialog names where it would save. */
  projectFile: string;
  /** pi reads the project file only for a trusted project, so an untrusted one has no project scope. */
  projectTrusted: boolean;
  servers: McpServerRow[];
  /**
   * The files' `autoEnableCodemode` (default true, project over global). Read-only here: it is a
   * setting of pi's rather than of this dialog's, but it decides whether a `codemode` server's tools
   * are reachable at all, so a dialog that hid it would explain nothing when they are not.
   */
  autoEnableCodemode: boolean;
  /** The files say something other than what the runtimes loaded. */
  reloadRequired: boolean;
  /** Per-file read/parse/entry failures, so a broken file explains its own missing row. */
  errors: string[];
}

export type McpOperation = 'enable' | 'disable' | 'exposure' | 'reload';

export interface McpOpResult {
  op: McpOperation;
  /** Id of the request that started this operation, so an answer is matched to the row that asked. */
  opId: number;
  /** Server the op acted on (`reload` has none). */
  name: string;
  ok: boolean;
  /** File that was written, so the dialog can name where it saved, as `/mcp` does. */
  savedTo?: string;
  /** The file already said this, so nothing was written: not a failure, and no reload owed. */
  unchanged?: boolean;
  /** Failure detail, in pi's own sentence shape (`Could not update <file>: …`). */
  output?: string;
}

export interface WebviewConfig {
  /** Render reasoning blocks expanded unless the user overrode one locally. */
  expandThinking: boolean;
  /**
   * A subagent card keeps its body open after the child finishes, and its thinking rows are open inside it (menu:
   * **Uncollapse subagents**, `amulet.expandSubagent`). Rendering only: the run, the session file and the child's
   * report are the same bytes either way — one click decides whether you have to ask to read them.
   */
  expandSubagent: boolean;
  /** The chat-view censoring switch (menu: **Privacy mode**, `amulet.privacyMode`). */
  privacyMode: boolean;
  /**
   * Whether a single newline paints as a line break (menu: **Line breaks**,
   * `amulet.preserveLineBreaks`). Rendering only: the message text, the session file and
   * anything sent back into the run keep the author's own bytes.
   */
  preserveLineBreaks: boolean;
  /**
   * Whether the host folds streamed deltas into chunks for this surface (menu: **Reduced motion**,
   * `amulet.reducedMotion`). Unlike the other rendering switches it acts host-side — the bridge is what
   * paces the stream — so this echo is the menu's checkmark, and the same value is what the bridge
   * re-reads on the way out.
   */
  reducedMotion: boolean;
  /**
   * Whether the banner for an unanswered dialog is a `critical` one that the notification centre keeps
   * until it is dismissed (menu: **Sticky approval alerts**, `amulet.notifySticky`). Off — the default —
   * sends it as an ordinary expiring banner, like every other application's. Echoed here purely so the
   * menu can show the switch: the decision itself is made host-side, at delivery time.
   */
  notifySticky: boolean;
  /**
   * Whether a system notification offers a click action that raises this VS Code window (menu:
   * **Click to focus**, `amulet.notifyClickToFocus`). Host-decided — the webview only shows the switch,
   * and the host additionally requires X11 with `xdotool` before offering anything.
   */
  notifyClickToFocus: boolean;
  /**
   * Censoring rules to apply to displayed text: the built-ins plus `amulet.privacyRules`, already
   * checked by the host, so an entry that cannot compile never reaches the webview.
   */
  privacyRules: PrivacyRule[];
  /** Why a declared rule is missing from {@link privacyRules} — logged host-side, never silent. */
  privacyRuleIssues?: string[];
  /**
   * The levels humans have picked per model (`amulet.thinkingByModel`), after the host dropped
   * anything a runtime could not honour. Echoed so the picker can say that the level it shows is
   * one the human asked this model to run on: a level that moves by itself is only confusing when
   * nothing names where it came from. The host applies the map; the webview only reads it.
   */
  thinkingByModel: ThinkingMemory;
  autoExpandEditLineThreshold?: number;
}
