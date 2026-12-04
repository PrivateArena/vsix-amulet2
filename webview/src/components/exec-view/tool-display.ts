/**
 * Display layer for tool calls: label, icon, one-line argument preview and
 * duration formatting.
 *
 * Shared by the tool card header (`tool-call-view.tsx`) and the nested-call rows
 * of a subagent card, so a call made by another tool reads exactly like a
 * top-level one. Lives here rather than in the component file so neither side
 * has to import the other (the card renders these rows).
 */
import type { ComponentType } from 'react';
import {
  LuEye,
  LuFilePen,
  LuFolderOpen,
  LuPencil,
  LuSearch,
  LuTerminal,
} from 'react-icons/lu';
import type { IconBaseProps } from 'react-icons';
import type { ToolExec } from '../../store';
import { SHELL_TOOLS } from '../../../../shared/stop-command';
import { redactText } from '../../stores/privacy-store';

export const TOOL_ICONS: Record<string, ComponentType<IconBaseProps>> = {
  bash: LuTerminal,
  read: LuEye,
  write: LuFilePen,
  edit: LuPencil,
  grep: LuSearch,
  find: LuFolderOpen,
  ls: LuFolderOpen,
};

export const TOOL_LABELS: Record<string, string> = {
  bash: 'Terminal',
  read: 'Read',
  write: 'Write',
  edit: 'Edit',
  grep: 'Search',
  find: 'Find',
  ls: 'List',
};

export const FILE_TOOLS = new Set(['read', 'write', 'edit']);

export function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
}

/** One-line argument preview, keyed by what identifies the call per tool. */
function summarizeValue(name: string, args: Record<string, unknown>): string {
  const first = (...keys: string[]) => {
    for (const k of keys) {
      const v = args[k];
      if (typeof v === 'string' && v.length > 0) return v;
    }
    return '';
  };
  switch (name) {
    case 'bash':
      return first('command', 'cmd');
    case 'read':
    case 'write':
    case 'edit':
      return first('path', 'file', 'filePath', 'file_path');
    case 'grep':
    case 'find':
      return first('pattern', 'query', 'path');
    case 'ls':
      return first('path', 'dir') || '.';
    default:
      // `task` is what a subagent-style call carries, and it is the only argument
      // worth a preview there.
      return first(
        'path',
        'file',
        'command',
        'pattern',
        'query',
        'url',
        'task',
      );
  }
}

/**
 * The identifying argument of a call, with Privacy mode applied. This is the one string a card shows
 * for a path, a command or a task, so censoring it here covers the header, the previews, the tooltips
 * and the Copy button of every tool row at once.
 */
export function summarize(name: string, args: Record<string, unknown>): string {
  return redactText(summarizeValue(name, args));
}

/**
 * The line window a `read` covers, formatted as pi's own read renderer formats it (its
 * `formatReadLineRange`): `:120-161` for an offset plus a line count, `:120` for an offset that
 * runs to the end of the file, and nothing for a whole-file read.
 *
 * Returned as a suffix rather than folded into {@link summarize}, because the path alone is what
 * the card's Copy button hands out and what the code body reads a highlight language from.
 */
export function readLineRange(args: Record<string, unknown>): string {
  // A strict schema represents an omitted optional argument as `null`, which is "not given",
  // not "line 0" — and a model that sends nothing at all must not get a bogus `:1` either.
  const { offset, limit } = args;
  if (offset == null && limit == null) return '';
  const start = offset == null ? 1 : asLineNumber(offset);
  if (start === undefined) return '';
  if (limit == null) return `:${start}`;
  const count = asLineNumber(limit);
  if (count === undefined) return '';
  return `:${start}-${start + count - 1}`;
}

/** A line number the model wrote, as a number or as the numeric string a loose schema allows. */
function asLineNumber(value: unknown): number | undefined {
  const num =
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof num === 'number' && Number.isFinite(num) ? num : undefined;
}

/**
 * What a card names its call by: the argument that identifies it, plus — for a `read` — the
 * lines it covers. A card that read 42 lines of a 900-line file says which 42.
 */
export function toolTarget(
  name: string,
  args: Record<string, unknown>,
): string {
  const target = summarize(name, args);
  return name === 'read' && target ? target + readLineRange(args) : target;
}

export function basename(p: string): string {
  const clean = p.replace(/[/\\]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/** The two halves of a header path — see {@link splitPath}. */
export interface PathLabel {
  /** The directory without its trailing separator; empty for a bare file name. */
  dir: string;
  /** The file name, with the separator it was addressed through and any `:120-161` window. */
  file: string;
}

/**
 * Split a path into the half a card may elide and the half it may not.
 *
 * A card names its call by the full path — it is the answer to "which `store.ts`", and a transcript
 * of a real session is full of files that share a basename. While the row has room, both halves fit.
 * When it does not, the directory takes the ellipsis and the file name survives, which is the opposite
 * of what a single ellipsized span does to an absolute path: that one cuts the name off.
 *
 * The separator travels with the file name, so a squeezed row reads
 * `/home/user/project/webview/src…/store.ts` — the ellipsis sits inside the path instead of eating the
 * name that identifies the call.
 */
export function splitPath(target: string): PathLabel {
  const idx = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
  if (idx < 0) return { dir: '', file: target };
  return { dir: target.slice(0, idx), file: target.slice(idx) };
}

export function statusClass(status: string): string {
  switch (status) {
    case 'running':
      return 'pending';
    case 'done':
      return 'success';
    case 'error':
      return 'error';
    default:
      return 'pending';
  }
}

/**
 * Human duration as used by the tool headers: `formatDuration(640) === '<1s'`,
 * `formatDuration(13000) === '13s'`, `formatDuration(75000) === '1m 15s'`.
 */
export function formatDuration(ms?: number): string {
  if (ms == null || ms < 0) return '';
  if (ms < 1000) return '<1s';
  const seconds = ms / 1000;
  if (seconds < 10) return `${(Math.round(seconds * 10) / 10).toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

/** Under this a call is too fast to be worth a duration badge, live or settled. */
const MIN_BADGED_DURATION_MS = 1000;

/**
 * Duration badge for any tool row — not only the subagent card that introduced it.
 *
 * While the call runs it counts up from `startedAt` (or from the tool's own progress
 * estimate, `elapsedMs`, which is why a caller may pass `preferredMs`); once it
 * settles it is the runtime's measured `durationMs`. Nothing shows under a second,
 * live or settled: nearly every read and edit lands there, and a badge that flashes
 * up and then disappears is worse than none.
 */
export function toolDuration(
  tool: ToolExec | undefined,
  now: number,
  preferredMs?: number,
): string {
  const ms = toolElapsed(tool, now, preferredMs);
  if (ms == null || ms < MIN_BADGED_DURATION_MS) return '';
  return formatDuration(ms);
}

/** How long a call has taken (or took), or undefined when nothing reported it. */
function toolElapsed(
  tool: ToolExec | undefined,
  now: number,
  preferredMs?: number,
): number | undefined {
  if (!tool) return undefined;
  if (tool.status === 'running') {
    if (preferredMs != null) return preferredMs;
    return tool.startedAt == null
      ? undefined
      : Math.max(0, now - tool.startedAt);
  }
  return tool.durationMs ?? preferredMs;
}

/** Collapse a multi-line value to one line; CSS does the ellipsis after that. */
export function oneLine(text: string): string {
  return text.replace(/\s*\n\s*/g, ' ').trim();
}

/** Single-line preview for a row: newlines and indent collapse, CSS does the ellipsis. */
export function toolPreview(name: string, args: unknown): string {
  return oneLine(toolTarget(name, asRecord(args)));
}

/**
 * Untruncated argument text for the hover tooltip — the command or path exactly as
 * the model wrote it, falling back to the compact JSON of the whole argument object.
 */
export function toolFullText(name: string, args: unknown): string {
  const record = asRecord(args);
  // Gated on the uncensored summary: a rule that empties it must not silently hand the hover text
  // over to the whole argument object below.
  const identified = summarizeValue(name, record);
  if (identified) return redactText(identified);
  if (typeof args === 'string') return redactText(args);
  const keys = Object.keys(record);
  if (!keys.length) return '';
  try {
    return redactText(JSON.stringify(record, null, 2) ?? '');
  } catch {
    return keys.join(', ');
  }
}

/** A row's preview plus the reason when pi omitted the arguments from its record. */
export function toolRowPreview(tool: ToolExec): string {
  const preview = toolPreview(tool.toolName, tool.args);
  if (preview) return preview;
  return tool.argsOmittedBytes
    ? `[arguments omitted, ${tool.argsOmittedBytes} bytes]`
    : '';
}

/** One side of an edit as the runtime reported it, which is what a patch view draws. */
export interface ToolEdit {
  oldText: string;
  newText: string;
}

/**
 * The edits an `edit` call carries, in the two shapes the runtime and the model both use.
 *
 * The card body and a subagent's nested row draw the same patch, so the two read one list rather than keep
 * two parsers of the same argument object — one of which would drift the day an argument is renamed.
 */
export function editsOf(args: unknown): ToolEdit[] {
  const record = asRecord(args);
  if (Array.isArray(record.edits)) {
    return (record.edits as Record<string, unknown>[])
      .filter((edit) => edit && typeof edit === 'object')
      .map((edit) => ({
        oldText: String(edit.oldText ?? ''),
        newText: String(edit.newText ?? ''),
      }));
  }
  if (
    typeof record.oldText === 'string' &&
    typeof record.newText === 'string'
  ) {
    return [{ oldText: record.oldText, newText: record.newText }];
  }
  return [];
}

/**
 * The change a file call made, as one list of patches: a `write` is all additions, an `edit` is whatever it
 * replaced. Named here because a nested row and its parent card must not answer "what did the child put on
 * disk?" with two different readings of the same arguments.
 */
export function changesOf(name: string, args: unknown): ToolEdit[] {
  if (name === 'write') {
    const content = asRecord(args).content;
    return typeof content === 'string' && content
      ? [{ oldText: '', newText: content }]
      : [];
  }
  return name === 'edit' ? editsOf(args) : [];
}

/** What a call is producing, and whether more of it is still coming. */
export interface LiveBody {
  text: string;
  /**
   * True while the runtime is sending characters for it. A shell's output arrives in pieces; a `write`'s body does not
   * arrive in pieces at all — pi hands a nested call's arguments over complete at `tool_execution_start` (only a call
   * the model itself issues streams its arguments, and a child's calls are made inside the runtime) — so the window
   * shows the file the child is writing without pretending to watch it being typed.
   */
  grows: boolean;
}

/**
 * The text a call is producing right now, which is the one thing a row can show before the call ends.
 *
 * Two answers, and both are the runtime's own words rather than a reconstruction: a shell's output streams while it
 * runs (docs/pintra-fork.md, and verified against a live child's nested `bash`), and a `write`'s body is known the
 * moment the call starts. Every other tool reports nothing until it returns, so its row shows what it always showed. An
 * `edit` is deliberately absent: half a change is not a text a window can honestly label — and a finished call has its
 * real output behind the disclosure, so this answers for the running one only.
 */
export function liveBodyOf(tool: ToolExec): LiveBody | null {
  if (tool.status !== 'running') return null;
  if (SHELL_TOOLS.includes(tool.toolName)) {
    const text = tool.resultText ?? '';
    return text ? { text, grows: true } : null;
  }
  if (tool.toolName === 'write') {
    const content = asRecord(tool.args).content;
    return typeof content === 'string' && content
      ? { text: content, grows: false }
      : null;
  }
  return null;
}

/**
 * Budgets for hover text. A tooltip surface cannot be scrolled — it is inert, so the
 * pointer reaches whatever it covers instead (see `.sub-call-tip` / `.subagent-prompt-tip`
 * in the cards' SCSS) — so what does not fit is simply not shown, and the line count is
 * what keeps the surface inside the window.
 */
export const TIP_TAIL_LINES = 14;
export const TIP_TAIL_CHARS = 1200;
export const TIP_HEAD_LINES = 14;
export const TIP_HEAD_CHARS = 1200;

/**
 * Tail of a call's output for the hover tooltip: the end is where the error or the
 * result line is, so the head is what gets cut.
 */
export function tipTail(
  text: string,
  maxLines = TIP_TAIL_LINES,
  maxChars = TIP_TAIL_CHARS,
): string {
  const lines = text.split('\n');
  let out = lines.length > maxLines ? lines.slice(-maxLines).join('\n') : text;
  if (out.length > maxChars) out = out.slice(-maxChars);
  if (out.length >= text.length) return text;
  return `… ${text.length - out.length} earlier chars …\n${out}`;
}

/**
 * Head of a command or task, for the same surface. Cutting the end of a command or of a
 * prompt is honest, cutting its start would not be, so this is the mirror of
 * {@link tipTail} — and the card's Copy button is how you get the rest.
 */
export function tipHead(
  text: string,
  maxLines = TIP_HEAD_LINES,
  maxChars = TIP_HEAD_CHARS,
): string {
  const trimmed = text.trim();
  const lines = trimmed.split('\n');
  let out =
    lines.length > maxLines ? lines.slice(0, maxLines).join('\n') : trimmed;
  if (out.length > maxChars) out = out.slice(0, maxChars).trimEnd();
  if (out.length >= trimmed.length) return trimmed;
  return `${out}\n… ${trimmed.length - out.length} more chars …`;
}

/** Rows a call list renders, counting the nested ones: the list's "newest content" signal. */
export function countCallRows(
  calls: ToolExec[],
  tools: Record<string, ToolExec>,
): number {
  return calls.reduce(
    (total, call) => total + 1 + countCallRows(childCalls(call, tools), tools),
    0,
  );
}

/** Direct nested calls of `tool`, in the order they were made. */
export function childCalls(
  tool: ToolExec | undefined,
  tools: Record<string, ToolExec> | undefined,
): ToolExec[] {
  if (!tool?.childIds || !tools) return [];
  return tool.childIds.flatMap((id) => {
    const child = tools[id];
    return child ? [child] : [];
  });
}
