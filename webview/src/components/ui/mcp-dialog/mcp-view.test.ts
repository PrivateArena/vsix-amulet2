import { describe, expect, it } from 'vitest';
import type { McpOpResult } from '../../../../../shared/protocol';
import type { McpServerRow } from '../../../../../shared/pi-mcp';
import {
  mcpEmptyText,
  mcpLoadingText,
  mcpSavingText,
  operationAlert,
  rowIsBusy,
  scopeChoiceLabel,
} from './mcp-view';

function row(overrides: Partial<McpServerRow> = {}): McpServerRow {
  return {
    name: 'demo',
    scope: 'global',
    source: '/home/u/.pi/agent/mcp.json',
    enabled: true,
    exposure: 'codemode',
    toolOverrides: 0,
    transport: 'npx demo-mcp',
    ...overrides,
  };
}

function result(overrides: Partial<McpOpResult> = {}): McpOpResult {
  return {
    op: 'enable',
    opId: 1,
    name: 'demo',
    ok: true,
    ...overrides,
  };
}

describe('mcpEmptyText / mcpLoadingText', () => {
  it('names the file pi would have read, and the project one', () => {
    expect(mcpEmptyText('/home/u/.pi/agent/mcp.json')).toBe(
      'No MCP servers configured. Add them to /home/u/.pi/agent/mcp.json or .pi/mcp.json.',
    );
    // A listing that could not even resolve the agent dir must not print an empty slot.
    expect(mcpEmptyText('')).toContain('global mcp.json');
  });

  it('says the files are being read before the first listing', () => {
    expect(mcpLoadingText()).toContain('Reading');
  });
});

describe('operationAlert', () => {
  it('says nothing about a file edit that worked — the row shows the new state', () => {
    expect(operationAlert(result())).toBeNull();
    expect(
      operationAlert(
        result({ op: 'disable', ok: true, savedTo: '/x/mcp.json' }),
      ),
    ).toBeNull();
    expect(
      operationAlert(result({ op: 'exposure', ok: true, unchanged: true })),
    ).toBeNull();
  });

  it('reports the one operation whose effect the rows cannot show', () => {
    expect(
      operationAlert(result({ op: 'reload', name: '', ok: true })),
    ).toEqual({ level: 'ok', text: 'Pi reloaded.' });
  });

  it('quotes the host sentence when a write failed', () => {
    const alert = operationAlert(
      result({
        op: 'disable',
        ok: false,
        output:
          'Could not update /home/u/.pi/agent/mcp.json: EACCES: permission denied\n',
      }),
    );
    expect(alert?.level).toBe('error');
    expect(alert?.text).toBe(
      'Disabling demo failed — Could not update /home/u/.pi/agent/mcp.json: EACCES: permission denied.',
    );
  });

  it('keeps a failure readable when the host had nothing to say', () => {
    expect(operationAlert(result({ ok: false }))?.text).toBe(
      'Enabling demo failed.',
    );
  });

  it('names the operation it is talking about', () => {
    expect(
      operationAlert(result({ op: 'exposure', ok: false, output: 'read-only' }))
        ?.text,
    ).toBe('Setting the exposure of demo failed — read-only.');
  });
});

describe('mcpSavingText', () => {
  it('has a text for every operation, and never a bare verb for reload', () => {
    expect(mcpSavingText('enable')).toBe('Enabling…');
    expect(mcpSavingText('disable')).toBe('Disabling…');
    expect(mcpSavingText('exposure')).toBe('Saving exposure…');
    expect(mcpSavingText('reload')).toBe('Reloading pi…');
  });
});

describe('scopeChoiceLabel', () => {
  it('names each of the two files the foot shows', () => {
    expect(scopeChoiceLabel('global')).toBe('Global file');
    expect(scopeChoiceLabel('project')).toBe('Project file');
  });
});

describe('rowIsBusy', () => {
  it('spins only the row whose server was named', () => {
    const busy = { opId: 7, op: 'disable' as const, name: 'demo' };
    expect(rowIsBusy(busy, row())).toBe(true);
    expect(rowIsBusy(busy, row({ name: 'other' }))).toBe(false);
    expect(rowIsBusy(null, row())).toBe(false);
  });

  it('spins nothing for a reload, which names no server', () => {
    expect(
      rowIsBusy({ opId: 8, op: 'reload', name: '' }, row({ name: '' })),
    ).toBe(false);
  });
});
