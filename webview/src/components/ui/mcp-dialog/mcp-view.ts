/**
 * Pure view rules for the Pi MCP dialog.
 *
 * The rows arrive already folded from the two `mcp.json` files by the host (`src/mcp/`), using the
 * rules in `shared/pi-mcp.ts`; what is left here is the copy — what an empty list says, what a saved
 * row may say about itself, and when an operation deserves an alert at all. No React, no filesystem,
 * no vscode: everything is testable as a function of the listing.
 */

import type { McpOperation, McpOpResult } from '../../../../../shared/protocol';
import type { McpScope, McpServerRow } from '../../../../../shared/pi-mcp';

/** The shape {@link rowIsBusy} reads off the store, kept structural so this module owns no store type. */
export type McpBusyRow = {
  opId: number;
  op: McpOperation;
  name: string;
} | null;

/**
 * pi's own empty sentence, naming both files it would have read — the one it reads anyway and the one
 * it reads for a trusted folder.
 */
export function mcpEmptyText(globalFile: string): string {
  const globalName = globalFile || "pi's global mcp.json";
  return `No MCP servers configured. Add them to ${globalName} or .pi/mcp.json.`;
}

/** What the dialog says before the first listing of the files lands. */
export function mcpLoadingText(): string {
  return 'Reading the mcp.json files…';
}

/** Human text for an operation while it runs or once it is over. */
export function operationLabel(result: {
  op: McpOperation;
  name: string;
}): string {
  switch (result.op) {
    case 'enable':
      return `Enabling ${result.name}`;
    case 'disable':
      return `Disabling ${result.name}`;
    case 'exposure':
      return `Setting the exposure of ${result.name}`;
    case 'reload':
      return 'Reloading pi';
  }
}

/** Text of the row spinner / reload progress line. */
export function mcpSavingText(op: McpOperation): string {
  switch (op) {
    case 'enable':
      return 'Enabling…';
    case 'disable':
      return 'Disabling…';
    case 'exposure':
      return 'Saving exposure…';
    case 'reload':
      return 'Reloading pi…';
  }
}

/**
 * The alert line after an operation, or null when nothing needs saying.
 *
 * An edit that worked is silent on purpose: the row itself re-reads from the file and shows the new
 * state, so an alert would only repeat what the switch already says. A reload is different — it is
 * the one thing whose effect is not visible in this dialog.
 */
export function operationAlert(
  result: McpOpResult | null,
): { level: 'ok' | 'error'; text: string } | null {
  if (!result) return null;
  // No `cancelled` branch, unlike the packages alert: every operation here is a settings-file write
  // or a runtime restart, and neither offers a cancel — there is nothing to interrupt.
  if (result.ok) {
    if (result.op === 'reload') return { level: 'ok', text: 'Pi reloaded.' };
    return null;
  }
  const detail = result.output ? ` — ${lastMeaningfulLine(result.output)}` : '';
  return { level: 'error', text: `${operationLabel(result)} failed${detail}.` };
}

/**
 * The line worth showing from a write that failed.
 *
 * The host formats these as one sentence (`Could not update <file>: …`), and an exception can still
 * carry a stack; the actionable line is the last one that is not blank.
 */
function lastMeaningfulLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return (lines[lines.length - 1] ?? output).replace(/[.\s]+$/, '');
}

/** The scope named the way the dialog's foot names the file that owns it. */
export function scopeChoiceLabel(scope: McpScope): string {
  return scope === 'global' ? 'Global file' : 'Project file';
}

/**
 * Whether an operation in flight belongs to this row. Servers are unique by name across the two files
 * (`mcpNamespaceOf` collisions are errors), so the name is the row's address; `reload` names no
 * server and therefore spins nothing.
 */
export function rowIsBusy(busy: McpBusyRow, row: McpServerRow): boolean {
  return !!busy && busy.op !== 'reload' && busy.name === row.name;
}
