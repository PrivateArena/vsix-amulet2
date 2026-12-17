/**
 * The Prompt Enhancer's shared vocabulary.
 *
 * A click on **Level 1** or **Level 2** in the composer asks a throwaway pi child to rewrite the
 * draft into a thorough prompt — Level 1 from the text alone, Level 2 after letting the child read
 * project files with read-only tools. Everything both sides of the wire need to agree on (which
 * level ran, what activity the dialog is shown, how the answer comes back) lives here; the host
 * condenses the child's raw JSON-lines events into {@link EnhanceEvent}s so the webview never has
 * to parse a `tool_execution_*` payload.
 */

/** 1 = rewrite from the draft text only; 2 = read project files first, then rewrite. */
export type EnhanceLevel = 1 | 2;

export const ENHANCE_LEVELS: readonly EnhanceLevel[] = [1, 2];

/** Human name of a level: the menu entry, the dialog title, and the log line all say this. */
export function enhanceLevelLabel(level: EnhanceLevel): string {
  return level === 2
    ? 'Level 2 — read project files first'
    : 'Level 1 — rewrite from text only';
}

/** One condensed activity line the dialog shows: a tool call, or the text being written. */
export type EnhanceEvent =
  /** A new assistant message began: the live text goes into a fresh row. */
  | { kind: 'text-start' }
  /** A delta of the message currently being written. */
  | { kind: 'text-delta'; delta: string }
  /** The message currently being written ended (it may not be the final one). */
  | { kind: 'text-end' }
  /** One tool call of the child, upserted by `callId`: a `start` carries no `endedAt`. */
  | {
      kind: 'tool';
      callId: string;
      name: string;
      /** The call's subject, already condensed to one line (a path, a pattern). */
      target: string;
      state: 'running' | 'done' | 'error';
      endedAt?: number;
      durationMs?: number;
    };

export type EnhanceFailure =
  'config' | 'spawn' | 'exit' | 'empty' | 'timeout' | 'cancelled';

/** How one enhancement request ended. Never a reject: the dialog renders each branch verbatim. */
export type EnhanceResult =
  | { ok: true; text: string }
  | { ok: false; reason: EnhanceFailure; detail: string };

/** One line naming a failure the way the dialog and the log both print it. */
export function describeEnhanceFailure(result: EnhanceResult): string {
  if (result.ok) return '';
  switch (result.reason) {
    case 'config':
      return result.detail || 'the enhancer cannot start';
    case 'spawn':
      return `cannot start pi: ${result.detail || 'spawn failed'}`;
    case 'timeout':
      return result.detail || 'the model never answered';
    case 'empty':
      return 'the model answered with nothing';
    case 'cancelled':
      return 'Cancelled.';
    default:
      return result.detail || 'the model call failed';
  }
}
