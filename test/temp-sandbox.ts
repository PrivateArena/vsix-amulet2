import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

/**
 * The one place a test is allowed to make a directory on disk.
 *
 * A test that reads `settings.json`, `mcp.json` or a session file needs a *real* folder — a mock
 * cannot prove what pi would actually load — and `/tmp` on the development machine is a ramdisk, so
 * every folder a test forgets is RAM until the next reboot. The rules this module owns:
 *
 * - **one sandbox root per test file**, made on first use, and every helper directory is a child of
 *   it, so a file's whole footprint is a single removal;
 * - **the root dies with the file**: `afterAll` on the normal path, `process.on('exit')` for the
 *   others — a thrown `beforeAll`, a `--bail`, a failed run, an interrupted watch. A test cannot
 *   leave a folder behind by forgetting to, which is the whole point;
 * - **`AMULET_TEST_TMP`** moves the sandboxes off the ramdisk entirely (created if missing), without
 *   repointing `TMPDIR` for every other tool of the shell.
 *
 * This is deliberately not a sweeper: nothing scans for stale directories, because a sandbox that
 * cannot outlive its own file needs no scavenger.
 */

/** Process-wide registry key: one worker runs many test files, sequentially. */
const OWED_KEY = 'amuletTestSandboxRoots';

/** The sandbox of the file that imported this module, made on first use. */
let ownRoot: string | undefined;

/**
 * The roots this process still owes. One worker runs several test files, so the registry lives on
 * `globalThis` and the exit handler is armed once, no matter how many files import this module.
 */
function owedRoots(): Set<string> {
  const holder = globalThis as unknown as Record<
    string,
    Set<string> | undefined
  >;
  const existing = holder[OWED_KEY];
  if (existing) return existing;
  const roots = new Set<string>();
  holder[OWED_KEY] = roots;
  // afterAll is the normal route; this is the one for a run that never reaches it.
  process.once('exit', () => {
    for (const root of [...roots]) {
      rmSync(root, { recursive: true, force: true });
    }
    roots.clear();
  });
  return roots;
}

function remove(root: string): void {
  owedRoots().delete(root);
  rmSync(root, { recursive: true, force: true });
}

/** This file's sandbox, created on demand. The path is real, so nothing has to be `realpath`ed. */
function sandbox(): string {
  if (!ownRoot) {
    // The OS temp dir is the default; AMULET_TEST_TMP moves it to a disk-backed folder instead.
    const base = process.env.AMULET_TEST_TMP || tmpdir();
    mkdirSync(base, { recursive: true });
    ownRoot = mkdtempSync(join(base, 'amulet-test-'));
    owedRoots().add(ownRoot);
  }
  return ownRoot;
}

/**
 * A fresh, empty directory belonging to this test file, named `<prefix>-<random>`, gone when the
 * file ends — so a test states what it needs and never what it owes.
 */
export function tempDir(prefix: string): string {
  return mkdtempSync(join(sandbox(), `${prefix}-`));
}

try {
  afterAll(() => {
    if (ownRoot) remove(ownRoot);
  });
} catch {
  // Imported outside a test-file collection context: the exit handler still owns the sandbox.
}
