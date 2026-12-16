import { describe, expect, it } from 'vitest';
import type {
  PackageEntry,
  PackageUpdatesResult,
} from '../../../../../shared/protocol';
import {
  emptyStateText,
  filterPackages,
  kindCounts,
  operationAlert,
  operationLabel,
  toneOf,
  updateSummary,
  updateVersionLabel,
  updatesByIdentity,
} from './packages-view';

function entry(overrides: Partial<PackageEntry> = {}): PackageEntry {
  return {
    source: 'npm:demo',
    scope: 'user',
    index: 0,
    kind: 'npm',
    name: 'demo',
    identity: 'npm:demo',
    enabled: true,
    filtered: false,
    hasFilters: false,
    installed: true,
    ...overrides,
  };
}

const rows = [
  entry({ source: 'npm:one', name: 'one', description: 'MCP transport' }),
  entry({
    source: 'npm:two',
    name: 'two',
    resourceKinds: ['skills'],
    author: 'nicopreme',
  }),
  entry({
    source: 'git:github.com/o/three',
    name: 'three',
    scope: 'project',
    enabled: false,
    resourceKinds: ['extensions', 'themes'],
  }),
];

describe('update helpers', () => {
  it('labels npm versions with v and git shas without', () => {
    expect(
      updateVersionLabel(entry(), {
        identity: 'npm:demo',
        current: '1.0.0',
        latest: '1.1.0',
      }),
    ).toBe('v1.0.0 → v1.1.0');
    expect(
      updateVersionLabel(entry({ kind: 'git', source: 'git:github.com/o/r' }), {
        identity: 'git:github.com/o/r',
        current: 'a1b2c3d',
        latest: 'e4f5a6b',
      }),
    ).toBe('a1b2c3d → e4f5a6b');
  });

  it('keys the answer by identity, so any spelling of the row finds it', () => {
    const result: PackageUpdatesResult = {
      requestId: 1,
      cwd: '/w',
      checkedAt: 5,
      updates: [{ identity: 'npm:demo', current: '1.0.0', latest: '1.1.0' }],
    };
    expect(
      updatesByIdentity(result).get(entry({ source: 'npm:demo@^1' }).identity)
        ?.latest,
    ).toBe('1.1.0');
    expect(updatesByIdentity(null).size).toBe(0);
  });

  it('says checking, offline, up to date, or counts — and nothing before the first check', () => {
    expect(updateSummary(null, false)).toBeNull();
    expect(updateSummary(null, true)).toBe('Checking for updates…');
    expect(
      updateSummary(
        { requestId: null, cwd: '/w', checkedAt: 0, updates: [] },
        false,
      ),
    ).toBe('Update check unavailable.');
    expect(
      updateSummary(
        { requestId: null, cwd: '/w', checkedAt: 9, updates: [] },
        false,
      ),
    ).toBe('All packages are up to date.');
    expect(
      updateSummary(
        {
          requestId: null,
          cwd: '/w',
          checkedAt: 9,
          updates: [{ identity: 'a', current: '1', latest: '2' }],
        },
        false,
      ),
    ).toBe('1 package has an update available.');
    expect(
      updateSummary(
        {
          requestId: null,
          cwd: '/w',
          checkedAt: 9,
          updates: [
            { identity: 'a', current: '1', latest: '2' },
            { identity: 'b', current: '1', latest: '2' },
          ],
        },
        false,
      ),
    ).toBe('2 packages have updates available.');
  });

  it('names an all-packages update without a source', () => {
    expect(
      operationLabel({ op: 'update', opId: 1, source: '', ok: true }),
    ).toBe('Updating all packages');
    expect(
      operationLabel({
        op: 'update',
        opId: 1,
        source: 'npm:demo',
        ok: true,
      }),
    ).toBe('Updating npm:demo');
  });

  it('stays silent about a successful update — the re-check is the receipt', () => {
    expect(
      operationAlert({ op: 'update', opId: 1, source: '', ok: true }),
    ).toBeNull();
  });
});

describe('filterPackages', () => {
  it('keeps everything on an empty filter', () => {
    expect(filterPackages(rows, { text: '', kind: 'all' })).toHaveLength(3);
  });

  it('matches name, source, description and author, case-insensitively', () => {
    expect(
      filterPackages(rows, { text: ' MCP ', kind: 'all' }).map((r) => r.name),
    ).toEqual(['one']);
    expect(
      filterPackages(rows, { text: 'GIT:', kind: 'all' }).map((r) => r.name),
    ).toEqual(['three']);
    expect(
      filterPackages(rows, { text: 'nicopreme', kind: 'all' }).map(
        (r) => r.name,
      ),
    ).toEqual(['two']);
  });

  it('applies the kind chip on top of the text', () => {
    expect(
      filterPackages(rows, { text: '', kind: 'extensions' }).map((r) => r.name),
    ).toEqual(['three']);
    expect(
      filterPackages(rows, { text: 'e', kind: 'skills' }).map((r) => r.name),
    ).toEqual(['two']);
    // A row with no resources on disk is in no chip at all.
    expect(filterPackages(rows, { text: '', kind: 'prompts' })).toEqual([]);
  });
});

describe('kindCounts', () => {
  it('counts the unfiltered list, so a chip never contradicts itself', () => {
    expect(kindCounts(rows)).toEqual({
      all: 3,
      extensions: 1,
      skills: 1,
      prompts: 0,
      themes: 1,
    });
  });
});

describe('operationAlert', () => {
  it('says nothing about an instant toggle that worked', () => {
    expect(
      operationAlert({ op: 'enable', opId: 1, source: 'npm:demo', ok: true }),
    ).toBeNull();
  });

  it('reports a slow operation that worked', () => {
    expect(
      operationAlert({ op: 'install', opId: 1, source: 'npm:demo', ok: true })
        ?.text,
    ).toBe('Installed npm:demo.');
  });

  it('quotes the verdict line of a failed command, not its log', () => {
    const alert = operationAlert({
      op: 'install',
      opId: 1,
      source: 'npm:nope',
      ok: false,
      exitCode: 1,
      output:
        'npm WARN deprecated x\nnpm ERR! code E404\nError: npm install failed',
    });
    expect(alert?.level).toBe('error');
    expect(alert?.text).toBe(
      'Installing npm:nope failed — Error: npm install failed.',
    );
  });

  it('calls a cancelled command cancelled', () => {
    expect(
      operationAlert({
        op: 'remove',
        opId: 1,
        source: 'npm:demo',
        ok: false,
        cancelled: true,
      })?.text,
    ).toBe('Removing npm:demo cancelled.');
  });
});

describe('emptyStateText', () => {
  it('distinguishes "nothing installed" from "nothing matched"', () => {
    expect(emptyStateText(null, { text: '', kind: 'all' })).toContain(
      'Reading',
    );
    expect(
      emptyStateText({ packages: [], errors: [] } as never, {
        text: '',
        kind: 'all',
      }),
    ).toContain('No pi packages');
    expect(
      emptyStateText({ packages: rows } as never, { text: 'zzz', kind: 'all' }),
    ).toContain('No package matches');
  });
});

describe('toneOf', () => {
  it('is stable and in range', () => {
    expect(toneOf('demo')).toBe(toneOf('demo'));
    for (const name of ['a', 'demo', 'pi-mcp-extension', '@scope/name']) {
      expect(toneOf(name)).toBeGreaterThanOrEqual(0);
      expect(toneOf(name)).toBeLessThan(6);
    }
  });
});
