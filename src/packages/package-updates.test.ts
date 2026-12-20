import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../test/temp-sandbox';
import type { PackageEntry } from '../../shared/protocol';
import type { PiConfig } from '../config';
import type { PackageDirs } from './package-catalog';
import { markShadowed } from './package-service';
import {
  PACKAGE_UPDATE_TTL_MS,
  checkForPackageUpdates,
  checkPackageUpdatesCached,
  clearPackageUpdateCache,
  invalidatePackageUpdateCache,
  semverCompare,
  updateCandidates,
  type CaptureCommand,
} from './package-updates';

/**
 * The update checker, on an injected capture: every probe here is a recorded argv line, so
 * the parity rules (what counts as a candidate, what the probes are asked, what answer makes
 * an update) are asserted without a network, a registry, or a git remote. The candidate and
 * compare rules are the ones copied from pi 1.10's `checkForAvailableUpdates`; the one
 * deliberate widening (a ref-pinned git source IS a candidate, checked against `origin <ref>`)
 * has its own test.
 */

const config = (): PiConfig => ({
  binaryPath: 'pi',
  agentDir: '',
  defaultModel: '',
  lastModel: '',
  thinkingLevel: 'medium',
  autoCompact: true,
  autoRetry: true,
  expandThinking: false,
  expandSubagent: false,
  preserveLineBreaks: true,
  privacyMode: false,
  privacyRules: [],
  thinkingByModel: {},
  contextEditing: true,
  extraArgs: [],
});

function freshDirs(): PackageDirs {
  return { agentDir: tempDir('updates-agent'), cwd: tempDir('updates-cwd') };
}

/** A loaded, installed npm row; the check itself never touches the disk, so the path is decorative. */
function npmRow(over: Partial<PackageEntry> = {}): PackageEntry {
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
    installedPath: '/agent/npm/node_modules/demo',
    version: '1.0.0',
    ...over,
  };
}

function gitRow(over: Partial<PackageEntry> = {}): PackageEntry {
  return {
    source: 'git:github.com/o/r',
    scope: 'user',
    index: 0,
    kind: 'git',
    name: 'r',
    identity: 'git:github.com/o/r',
    enabled: true,
    filtered: false,
    hasFilters: false,
    installed: true,
    installedPath: '/agent/git/github.com/o/r',
    ...over,
  };
}

const LOCAL_SHA = '0123456789abcdef0123456789abcdef01234567';
const REMOTE_SHA = '00112233445566778899aabbccddeeff00112233';

interface Call {
  command: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  env?: Record<string, string | undefined>;
}

/** A capture that records every call and answers by `args.join(' ')`; a thrown reply rejects. */
function scriptedCapture(
  responses: Record<string, string>,
  opts: { fail?: string[] } = {},
): { calls: Call[]; capture: CaptureCommand } {
  const calls: Call[] = [];
  const capture: CaptureCommand = async (command, args, o) => {
    calls.push({
      command,
      args,
      cwd: o.cwd,
      timeoutMs: o.timeoutMs,
      env: o.env,
    });
    const key = args.join(' ');
    if (opts.fail?.includes(key)) throw new Error(`capture refused: ${key}`);
    const answer = responses[key];
    if (answer === undefined) {
      throw new Error(`unexpected call: ${command} ${key}`);
    }
    return answer;
  };
  return { calls, capture };
}

/** A capture that always answers with the same stdout. */
function captureOf(stdout: string): { calls: Call[]; capture: CaptureCommand } {
  return scriptedCapture({ 'view demo version --json': stdout });
}

describe('updateCandidates', () => {
  it('keeps only rows pi both loads and can move', () => {
    const rows = [
      npmRow(),
      npmRow({
        source: 'npm:localish',
        identity: 'npm:localish',
        kind: 'local',
      }),
      npmRow({ source: 'npm:off', identity: 'npm:off', enabled: false }),
      npmRow({ source: 'npm:gone', identity: 'npm:gone', installed: false }),
      npmRow({ source: 'npm:bad', identity: 'npm:bad', error: 'nope' }),
      gitRow(),
    ];
    const candidates = updateCandidates(rows);
    expect(candidates.map((row) => row.identity)).toEqual([
      'npm:demo',
      'git:github.com/o/r',
    ]);
  });

  it('skips an exact-version npm pin but keeps a range', () => {
    const rows = [
      npmRow({ source: 'npm:exact@1.2.3', identity: 'npm:exact' }),
      npmRow({ source: 'npm:vex@v1.2.3', identity: 'npm:vex' }),
      npmRow({ source: 'npm:@scoped/pkg@1.0.0', identity: 'npm:@scoped/pkg' }),
      npmRow({ source: 'npm:range@^1.2', identity: 'npm:range' }),
      npmRow({ source: 'npm:tilde@~1', identity: 'npm:tilde' }),
    ];
    const candidates = updateCandidates(rows);
    expect(candidates.map((row) => row.identity)).toEqual([
      'npm:range',
      'npm:tilde',
    ]);
  });

  it('skips a project delta row and keeps its user base despite the shadow mark', () => {
    const rows = markShadowed([
      npmRow(),
      npmRow({
        scope: 'project',
        filtered: true,
        enabled: false,
      }),
    ]);
    // markShadowed flags the user row ("narrows"); pi still loads and updates that base.
    expect(rows[0].shadowed).toContain('narrows');
    const candidates = updateCandidates(rows);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].scope).toBe('user');
  });

  it('skips a shadowed row that is not a delta base', () => {
    const rows = markShadowed([
      npmRow(),
      npmRow({ source: 'npm:demo@^2.0.0', index: 1 }),
    ]);
    expect(rows[1].shadowed).toBeDefined();
    const candidates = updateCandidates(rows);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].source).toBe('npm:demo');
  });

  it('probes one row per identity, the first in array order', () => {
    const rows = [
      npmRow({ source: 'npm:demo@^2.0.0' }),
      npmRow({ source: 'npm:demo@^3.0.0', index: 1 }),
    ];
    const candidates = updateCandidates(rows);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].source).toBe('npm:demo@^2.0.0');
  });
});

describe('semverCompare', () => {
  it('compares numerically, not lexicographically', () => {
    expect(semverCompare('1.10.0', '1.9.0')).toBe(1);
    expect(semverCompare('1.9.0', '1.10.0')).toBe(-1);
    expect(semverCompare('1.0.0', '1.0.0')).toBe(0);
    expect(semverCompare('v2.0.0', '10.0.0')).toBe(-1);
  });

  it('orders prereleases by semver §11', () => {
    expect(semverCompare('1.0.0-beta', '1.0.0')).toBe(-1);
    expect(semverCompare('1.0.0', '1.0.0-beta')).toBe(1);
    expect(semverCompare('1.0.0-alpha.1', '1.0.0-alpha.2')).toBe(-1);
    expect(semverCompare('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    // Numeric identifiers rank below alphanumeric ones.
    expect(semverCompare('1.0.0-1', '1.0.0-alpha')).toBe(-1);
    expect(semverCompare('1.0.0-2', '1.0.0-10')).toBe(-1);
  });

  it('ignores build metadata', () => {
    expect(semverCompare('1.0.0+b1', '1.0.0')).toBe(0);
    expect(semverCompare('1.0.0+b2', '1.0.0+b1')).toBe(0);
  });

  it('treats unparseable input as "no update" (0)', () => {
    expect(semverCompare('garbage', '1.0.0')).toBe(0);
    expect(semverCompare('1.0.0', 'latest')).toBe(0);
    expect(semverCompare('^1.2', '1.0.0')).toBe(0);
  });
});

describe('checkForPackageUpdates npm probe', () => {
  it('reports an update when the registry answer is newer', async () => {
    const dirs = freshDirs();
    const { calls, capture } = captureOf('"2.0.0"');
    const updates = await checkForPackageUpdates({
      dirs,
      packages: [npmRow()],
      config: config(),
      capture,
    });
    expect(updates).toEqual([
      { identity: 'npm:demo', current: '1.0.0', latest: '2.0.0' },
    ]);
    expect(calls[0].cwd).toBe(dirs.cwd);
    expect(calls[0].timeoutMs).toBe(10_000);
  });

  it('reports nothing when the answer is equal or older', async () => {
    const dirs = freshDirs();
    for (const answer of ['"1.0.0"', '"0.9.0"']) {
      const { capture } = captureOf(answer);
      const updates = await checkForPackageUpdates({
        dirs,
        packages: [npmRow()],
        config: config(),
        capture,
      });
      expect(updates).toEqual([]);
    }
  });

  it('picks the greatest version out of an array answer, numerically', async () => {
    const dirs = freshDirs();
    const { capture } = scriptedCapture({
      'view demo@^1.0.0 version --json': '["1.0.0","1.9.0","1.10.0"]',
    });
    const updates = await checkForPackageUpdates({
      dirs,
      packages: [npmRow({ source: 'npm:demo@^1.0.0' })],
      config: config(),
      capture,
    });
    expect(updates).toEqual([
      { identity: 'npm:demo', current: '1.0.0', latest: '1.10.0' },
    ]);
  });

  it('asks the bare name for a bare declaration and the full spec for a range', async () => {
    const dirs = freshDirs();
    const { calls, capture } = scriptedCapture({
      'view demo version --json': '"2.0.0"',
      'view other@^1.2 version --json': '"2.0.0"',
    });
    await checkForPackageUpdates({
      dirs,
      packages: [
        npmRow(),
        npmRow({ source: 'npm:other@^1.2', identity: 'npm:other' }),
      ],
      config: config(),
      capture,
    });
    expect(calls.map((call) => call.args)).toEqual([
      ['view', 'demo', 'version', '--json'],
      ['view', 'other@^1.2', 'version', '--json'],
    ]);
  });

  it('skips the probe when the checkout reports no version', async () => {
    const dirs = freshDirs();
    const { calls, capture } = captureOf('"2.0.0"');
    const updates = await checkForPackageUpdates({
      dirs,
      packages: [npmRow({ version: undefined })],
      config: config(),
      capture,
    });
    expect(updates).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('treats a refused probe as no update, not as an error', async () => {
    const dirs = freshDirs();
    const { capture } = scriptedCapture(
      {},
      { fail: ['view demo version --json'] },
    );
    await expect(
      checkForPackageUpdates({
        dirs,
        packages: [npmRow()],
        config: config(),
        capture,
      }),
    ).resolves.toEqual([]);
  });

  it('honors the npmCommand setting from the user settings file', async () => {
    const dirs = freshDirs();
    writeFileSync(
      join(dirs.agentDir, 'settings.json'),
      JSON.stringify({ npmCommand: ['/bin/echo', '-n'] }),
      'utf8',
    );
    const { calls, capture } = scriptedCapture({
      '-n view demo version --json': '"2.0.0"',
    });
    await checkForPackageUpdates({
      dirs,
      packages: [npmRow()],
      config: config(),
      capture,
    });
    expect(calls[0].command).toBe('/bin/echo');
    expect(calls[0].args).toEqual(['-n', 'view', 'demo', 'version', '--json']);
  });

  it('falls back to plain npm when the settings file or the field is broken', async () => {
    const dirs = freshDirs();
    writeFileSync(join(dirs.agentDir, 'settings.json'), '{ not json', 'utf8');
    const { calls, capture } = captureOf('"2.0.0"');
    await checkForPackageUpdates({
      dirs,
      packages: [npmRow()],
      config: config(),
      capture,
    });
    expect(calls[0].command).toBe('npm');
  });
});

describe('checkForPackageUpdates git probe', () => {
  it('checks a declared ref against origin <ref> (pi update moves it, so the badge counts it)', async () => {
    const dirs = freshDirs();
    const row = gitRow({ source: 'git:github.com/o/r@main' });
    const { calls, capture } = scriptedCapture({
      'rev-parse HEAD': LOCAL_SHA,
      'ls-remote origin main': `${REMOTE_SHA}\trefs/heads/main\n`,
    });
    const updates = await checkForPackageUpdates({
      dirs,
      packages: [row],
      config: config(),
      capture,
    });
    expect(calls.map((call) => call.args)).toEqual([
      ['rev-parse', 'HEAD'],
      ['ls-remote', 'origin', 'main'],
    ]);
    expect(calls[0].cwd).toBe(row.installedPath);
    expect(calls[1].env?.GIT_TERMINAL_PROMPT).toBe('0');
    expect(updates).toEqual([
      {
        identity: 'git:github.com/o/r',
        current: LOCAL_SHA.slice(0, 7),
        latest: REMOTE_SHA.slice(0, 7),
      },
    ]);
  });

  it('checks an unpinned source against the upstream branch', async () => {
    const dirs = freshDirs();
    const { capture } = scriptedCapture({
      'rev-parse HEAD': LOCAL_SHA,
      'rev-parse --abbrev-ref @{upstream}': 'origin/main\n',
      'ls-remote origin refs/heads/main': `${REMOTE_SHA}\trefs/heads/main\n`,
    });
    const updates = await checkForPackageUpdates({
      dirs,
      packages: [gitRow()],
      config: config(),
      capture,
    });
    expect(updates).toHaveLength(1);
    expect(updates[0].latest).toBe(REMOTE_SHA.slice(0, 7));
  });

  it('falls back to origin HEAD when the checkout has no upstream', async () => {
    const dirs = freshDirs();
    const { calls, capture } = scriptedCapture(
      {
        'rev-parse HEAD': LOCAL_SHA,
        'ls-remote origin HEAD': `${REMOTE_SHA}\tHEAD\n`,
      },
      { fail: ['rev-parse --abbrev-ref @{upstream}'] },
    );
    const updates = await checkForPackageUpdates({
      dirs,
      packages: [gitRow()],
      config: config(),
      capture,
    });
    expect(calls.map((call) => call.args.join(' '))).toEqual([
      'rev-parse HEAD',
      'rev-parse --abbrev-ref @{upstream}',
      'ls-remote origin HEAD',
    ]);
    expect(updates).toHaveLength(1);
  });

  it('reports nothing when HEAD already matches the remote', async () => {
    const dirs = freshDirs();
    const { capture } = scriptedCapture({
      'rev-parse HEAD': LOCAL_SHA,
      'ls-remote origin main': `${LOCAL_SHA}\trefs/heads/main\n`,
    });
    const updates = await checkForPackageUpdates({
      dirs,
      packages: [gitRow({ source: 'git:github.com/o/r@main' })],
      config: config(),
      capture,
    });
    expect(updates).toEqual([]);
  });

  it('reports nothing when the checkout cannot be read', async () => {
    const dirs = freshDirs();
    const { calls, capture } = scriptedCapture(
      {},
      { fail: ['rev-parse HEAD'] },
    );
    const updates = await checkForPackageUpdates({
      dirs,
      packages: [gitRow()],
      config: config(),
      capture,
    });
    expect(updates).toEqual([]);
    // The remote is never asked about a checkout whose HEAD is unknown.
    expect(calls.map((call) => call.args.join(' '))).toEqual([
      'rev-parse HEAD',
    ]);
  });
});

describe('checkForPackageUpdates offline', () => {
  it('answers nothing without spawning when told offline', async () => {
    const dirs = freshDirs();
    let probes = 0;
    const capture: CaptureCommand = async () => {
      probes += 1;
      return '';
    };
    const updates = await checkForPackageUpdates({
      dirs,
      packages: [npmRow()],
      config: config(),
      capture,
      offline: true,
    });
    expect(updates).toEqual([]);
    expect(probes).toBe(0);
  });

  it('follows PI_OFFLINE the way pi does (1/true/yes, case-insensitive)', async () => {
    const dirs = freshDirs();
    const saved = process.env.PI_OFFLINE;
    try {
      for (const value of ['1', 'TRUE', 'yes']) {
        process.env.PI_OFFLINE = value;
        const { calls, capture } = captureOf('"2.0.0"');
        await expect(
          checkForPackageUpdates({
            dirs,
            packages: [npmRow()],
            config: config(),
            capture,
          }),
        ).resolves.toEqual([]);
        expect(calls).toHaveLength(0);
      }
      // An explicit false is the caller's override; "0" is not offline to pi either.
      process.env.PI_OFFLINE = '0';
      const { capture } = captureOf('"2.0.0"');
      const updates = await checkForPackageUpdates({
        dirs,
        packages: [npmRow()],
        config: config(),
        capture,
      });
      expect(updates).toHaveLength(1);
    } finally {
      if (saved === undefined) delete process.env.PI_OFFLINE;
      else process.env.PI_OFFLINE = saved;
    }
  });
});

describe('checkForPackageUpdates concurrency', () => {
  it('returns results in listing order even when the probes finish out of order', async () => {
    const dirs = freshDirs();
    const rows = [1, 2, 3, 4, 5].map((i) =>
      npmRow({
        source: `npm:pkg${i}`,
        name: `pkg${i}`,
        identity: `npm:pkg${i}`,
      }),
    );
    const capture: CaptureCommand = async (_command, args) => {
      // Later rows answer faster, so completion order is the reverse of listing order.
      const n = Number(args[1]!.slice(3));
      await new Promise((resolve) => setTimeout(resolve, (6 - n) * 5));
      return `"1.0.${n}"`;
    };
    const updates = await checkForPackageUpdates({
      dirs,
      packages: rows,
      config: config(),
      capture,
      concurrency: 1,
    });
    expect(updates.map((update) => update.identity)).toEqual(
      rows.map((row) => row.identity),
    );
    expect(updates.map((update) => update.latest)).toEqual([
      '1.0.1',
      '1.0.2',
      '1.0.3',
      '1.0.4',
      '1.0.5',
    ]);
  });
});

describe('checkPackageUpdatesCached', () => {
  beforeEach(() => clearPackageUpdateCache());

  it('answers from the cache within the TTL and re-runs on force', async () => {
    const dirs = freshDirs();
    let clock = 5_000;
    const now = () => clock;
    const ask = (
      over: { force?: boolean; capture: CaptureCommand } = {
        capture: captureOf('"2.0.0"').capture,
      },
    ) =>
      checkPackageUpdatesCached({
        dirs,
        packages: [npmRow()],
        config: config(),
        now,
        ...over,
      });

    const first = await ask();
    expect(first.fromCache).toBe(false);
    expect(first.updates).toHaveLength(1);

    clock += PACKAGE_UPDATE_TTL_MS - 1;
    const second = await ask();
    expect(second.fromCache).toBe(true);
    expect(second.checkedAt).toBe(5_000);

    const forced = await ask({
      force: true,
      capture: captureOf('"3.0.0"').capture,
    });
    expect(forced.fromCache).toBe(false);
    expect(forced.updates[0].latest).toBe('3.0.0');
  });

  it('measures the TTL from when the check resolved, not when it started', async () => {
    const dirs = freshDirs();
    let clock = 0;
    const now = () => clock;
    // The probe itself advances the clock by most of the TTL.
    const capture: CaptureCommand = async () => {
      clock += PACKAGE_UPDATE_TTL_MS - 1_000;
      return '"2.0.0"';
    };
    const first = await checkPackageUpdatesCached({
      dirs,
      packages: [npmRow()],
      config: config(),
      capture,
      now,
    });
    expect(first.checkedAt).toBe(PACKAGE_UPDATE_TTL_MS - 1_000);

    // Within the window measured from *resolution* (but far past the one that would be measured
    // from the start, which was clock 0): the answer must still come from the cache.
    clock = first.checkedAt + PACKAGE_UPDATE_TTL_MS - 1;
    let again = 0;
    const counting = async (): Promise<string> => {
      again += 1;
      return '"2.0.0"';
    };
    const kept = await checkPackageUpdatesCached({
      dirs,
      packages: [npmRow()],
      config: config(),
      capture: counting,
      now,
    });
    expect(kept.fromCache).toBe(true);
    expect(again).toBe(0);

    // One tick past the window measured from resolution: due for a re-run.
    clock = first.checkedAt + PACKAGE_UPDATE_TTL_MS;
    const second = await checkPackageUpdatesCached({
      dirs,
      packages: [npmRow()],
      config: config(),
      capture: counting,
      now,
    });
    expect(again).toBe(1);
    expect(second.fromCache).toBe(false);
  });

  it('shares one in-flight run between concurrent callers on the same key', async () => {
    const dirs = freshDirs();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let running = 0;
    const capture: CaptureCommand = async () => {
      running += 1;
      await gate;
      return '"2.0.0"';
    };
    const ask = () =>
      checkPackageUpdatesCached({
        dirs,
        packages: [npmRow()],
        config: config(),
        capture,
      });

    const first = ask();
    for (let i = 0; i < 20 && running === 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const second = ask();
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(running).toBe(1);
    expect(a.fromCache).toBe(false);
    expect(b.fromCache).toBe(true);
    expect(b.updates).toEqual(a.updates);
  });

  it('drops a rejected run so the next attempt retries', async () => {
    const dirs = freshDirs();
    // A run that throws outright — not a probe failure, which is swallowed per package — is
    // forced here by a config the spawn env cannot be built from.
    await expect(
      checkPackageUpdatesCached({
        dirs,
        packages: [npmRow()],
        config: null as unknown as PiConfig,
        capture: captureOf('"2.0.0"').capture,
      }),
    ).rejects.toThrow();

    const { capture } = captureOf('"2.0.0"');
    const retry = await checkPackageUpdatesCached({
      dirs,
      packages: [npmRow()],
      config: config(),
      capture,
    });
    expect(retry.fromCache).toBe(false);
    expect(retry.updates).toHaveLength(1);
  });

  it('answers nothing at all after the cache is cleared', async () => {
    const dirs = freshDirs();
    const { calls, capture } = captureOf('"2.0.0"');
    const ask = () =>
      checkPackageUpdatesCached({
        dirs,
        packages: [npmRow()],
        config: config(),
        capture,
      });
    await ask();
    await ask();
    expect(calls).toHaveLength(1);
    clearPackageUpdateCache();
    await ask();
    expect(calls).toHaveLength(2);
  });

  it('re-runs after the operation that moved the candidate set invalidates the answer', async () => {
    const dirs = freshDirs();
    const { calls, capture } = captureOf('"2.0.0"');
    const ask = () =>
      checkPackageUpdatesCached({
        dirs,
        packages: [npmRow()],
        config: config(),
        capture,
      });
    await ask();
    await ask(); // cached
    invalidatePackageUpdateCache(dirs); // an install/remove/toggle just changed the rows
    await ask();
    expect(calls).toHaveLength(2);
  });

  it('does not spend the TTL window on an offline round', async () => {
    const dirs = freshDirs();
    const offline = await checkPackageUpdatesCached({
      dirs,
      packages: [npmRow()],
      config: config(),
      offline: true,
      capture: async () => {
        throw new Error('offline must not probe');
      },
    });
    expect(offline.checkedAt).toBe(0);
    expect(offline.updates).toEqual([]);

    // The same key online now: the offline non-answer must not have been cached.
    const { capture } = captureOf('"2.0.0"');
    const online = await checkPackageUpdatesCached({
      dirs,
      packages: [npmRow()],
      config: config(),
      capture,
    });
    expect(online.fromCache).toBe(false);
    expect(online.updates).toHaveLength(1);
  });
});
