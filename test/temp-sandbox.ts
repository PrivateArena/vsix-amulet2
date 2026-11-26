import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll } from 'vitest';
import { makeSandbox, reclaimSandboxes } from './sandbox-folders';

/**
 * The one place a test is allowed to make a directory on disk — mirrored in `../pi-disciple/test/temp-sandbox.ts`,
 * because the two repos are one suite loaded by one `pi`.
 *
 * A test that reads `settings.json`, `mcp.json` or a session file needs a *real* folder — a mock cannot prove what
 * pi would actually load — and `/tmp` on the development machine is a ramdisk, so every folder a test forgets is RAM
 * until the next reboot. Three layers of disposal, because one is not enough:
 *
 * 1. **one sandbox root per test file**, made on first use, every helper directory a child of it, and the root
 *    released when that file ends (`afterAll`). This is what frees the space *during* a run, and it is the only hook
 *    a worker is guaranteed to reach. The leakers it replaced were helpers that made a folder per test and left
 *    deleting to nobody — `freshDirs()` in `mcp-service.test.ts` alone had left 640 of them;
 * 2. **`process.on('exit')`**, which is a formality under vitest (the pool terminates a worker rather than letting it
 *    exit) but is real disposal for a run that ends on `process.exit()` and for anything under plain node, and a
 *    second removal of a root a late writer recreated;
 * 3. **`reclaimSandboxes()`** at the start of a run and, through `globalSetup`, at the end of one — the folders this
 *    suite named whose owner is gone, plus its own once its workers are. A late async writer is the case that needs
 *    it: a host or an extension can `mkdir -p` a folder back into existence after the file that owned it released it.
 *
 * `PI_TEST_TMP` relocates the whole thing to a disk-backed folder; see `./sandbox-folders.ts` for the naming.
 */

/** Process-wide registry key: one worker runs several test files. */
const OWED_KEY = 'amuletTestSandboxes';

/** The sandbox of the file that imported this module, made on first use. */
let ownRoot: string | undefined;

/** A run reclaims once, not once per file. */
let reclaimed = false;

/** The roots this process has made — every file a worker ran, so the exit sweep sees them all. */
function owedRoots(): Set<string> {
  const holder = globalThis as unknown as Record<string, Set<string> | undefined>;
  const existing = holder[OWED_KEY];
  if (existing) return existing;
  const roots = new Set<string>();
  holder[OWED_KEY] = roots;
  process.once('exit', () => {
    for (const root of [...roots]) {
      rmSync(root, { recursive: true, force: true });
    }
    roots.clear();
  });
  return roots;
}

function release(root: string): void {
  // No `delete` from the registry: the exit handler removes the root a second time, and `force: true` makes removing
  // a folder that is already gone free.
  rmSync(root, { recursive: true, force: true });
}

/** This file's sandbox, created on demand. The path is real, so nothing has to be `realpath`ed. */
function sandbox(): string {
  if (!ownRoot) {
    if (!reclaimed) {
      reclaimed = true;
      reclaimSandboxes();
    }
    ownRoot = makeSandbox();
    owedRoots().add(ownRoot);
  }
  return ownRoot;
}

/**
 * A fresh, empty directory belonging to this test file, named `<prefix>-<random>`, gone when the file ends — so a
 * test states what it needs and never what it owes.
 */
export function tempDir(prefix: string): string {
  return mkdtempSync(join(sandbox(), `${prefix}-`));
}

try {
  afterAll(() => {
    if (ownRoot) release(ownRoot);
  });
} catch {
  // Imported outside a test-file collection context: the sweeps own this sandbox instead.
}
