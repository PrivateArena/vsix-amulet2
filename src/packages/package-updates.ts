/**
 * Which enabled, installed packages `pi update` would actually move.
 *
 * The checker mirrors pi 1.10's own update check
 * (`DefaultPackageManager.checkForAvailableUpdates`): the same two probes (`npm view <spec>
 * version --json` against the registry, `git rev-parse HEAD` against `git ls-remote`), the same
 * skip rules (local, pinned npm, uninstalled, disabled, errored, dedupe losers, autoload-delta
 * projects), and the same budget (10 s per command, four in flight). One deliberate widening:
 * pi's *notifier* skips git sources with a declared ref, but `pi update` does move them
 * (`updateGit` re-fetches `origin <ref>`, `package-manager.js:1731`), and this question is
 * "what would an update change" — so a ref-pinned git row is checked against its ref exactly
 * like an unpinned row is checked against its upstream branch.
 *
 * Nothing here imports `vscode`, and no command ever runs through a shell string: every probe
 * goes through {@link CaptureCommand}, injectable so the tests need no network, and the default
 * capture spawns argv arrays the way `rpc-process.ts` does.
 */

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { PackageEntry, PackageUpdateInfo } from '../../shared/protocol';
import type { PiConfig } from '../config';
import { buildSpawnEnv, resolveAgentDir } from '../runtime/bootstrap';
import {
  npmPackageName,
  parseGitSource,
  type PackageDirs,
} from './package-catalog';
import { userSettingsFile } from './package-settings';

/**
 * Runs argv with `shell: false`, resolves with trimmed stdout, rejects on a non-zero exit, a
 * timeout, or a spawn error. The whole outside world the checker has.
 */
export type CaptureCommand = (
  command: string,
  args: string[],
  opts: {
    cwd: string;
    timeoutMs: number;
    env?: Record<string, string | undefined>;
  },
) => Promise<string>;

export interface PackageUpdateCheckOptions {
  dirs: PackageDirs;
  /** Rows from the current listing (already shadow-marked by `markShadowed`). */
  packages: PackageEntry[];
  /** Used only for the spawn env PATH of the default capture. */
  config: PiConfig;
  capture?: CaptureCommand;
  /** Overrides the `PI_OFFLINE` default; offline means "answer `[]` without spawning". */
  offline?: boolean;
  /** Per-command budget. Default 10 000 ms — pi's `NETWORK_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Probes in flight. Default 4 — pi's `UPDATE_CHECK_CONCURRENCY`. */
  concurrency?: number;
}

/** pi's `NETWORK_TIMEOUT_MS`. */
const DEFAULT_TIMEOUT_MS = 10_000;
/** pi's `UPDATE_CHECK_CONCURRENCY`. */
const DEFAULT_CONCURRENCY = 4;
/** How long one finished check answers for, before the network is asked again. */
export const PACKAGE_UPDATE_TTL_MS = 6 * 60 * 60 * 1000;

/**
 * The candidate rule: which rows a check may probe.
 *
 * A row is a candidate iff pi would load it (`enabled`, `installed`, no `error`), it has an
 * update target at all (not `local`, not an exact-version npm pin), it is not the declaration
 * that only narrows another one (a `project` object-form row whose identity also exists in
 * `user` scope — pi loads that from the user install and updates *that* base), it is not a row
 * pi will ignore anyway (`shadowed`), and it is the first surviving row for its identity.
 * Input order is kept.
 */
export function updateCandidates(packages: PackageEntry[]): PackageEntry[] {
  const userIdentities = new Set(
    packages
      .filter((entry) => entry.scope === 'user')
      .map((entry) => entry.identity),
  );
  // Identities where a project row is a filter/autoload delta over the user declaration: the
  // delta itself never moves, its user base does — even though `markShadowed` flags that base
  // with "narrows", because `pi update` reconciles the base checkout.
  const deltaIdentities = new Set(
    packages
      .filter(
        (entry) =>
          entry.scope === 'project' &&
          entry.filtered &&
          userIdentities.has(entry.identity),
      )
      .map((entry) => entry.identity),
  );

  const candidates: PackageEntry[] = [];
  const seen = new Set<string>();
  for (const entry of packages) {
    if (entry.error || !entry.installed || !entry.enabled) continue;
    // A local path is the workspace's own tree; `pi update` has nothing to fetch for it.
    if (entry.kind === 'local') continue;
    if (entry.kind === 'npm' && isPinnedNpmSource(entry.source)) continue;
    // The delta row itself: its base is the candidate, this row is not.
    if (
      entry.scope === 'project' &&
      entry.filtered &&
      userIdentities.has(entry.identity)
    ) {
      continue;
    }
    if (entry.shadowed) {
      const isDeltaBase =
        entry.scope === 'user' && deltaIdentities.has(entry.identity);
      if (!isDeltaBase) continue;
    }
    if (seen.has(entry.identity)) continue;
    seen.add(entry.identity);
    candidates.push(entry);
  }
  return candidates;
}

/**
 * pi's `isExactNpmVersion`: `npm:foo@1.2.3` pins the checkout, so `pi update` would not move it
 * and there is nothing to report. A range (`^1.2.3`, `~1`, `>=1`) is not a pin.
 */
function isPinnedNpmSource(source: string): boolean {
  const version = npmSpecOf(source).version;
  return version !== undefined && parseSemver(version) !== null;
}

/** The `npm:` declaration split into the bare name and the declared version text, if any. */
function npmSpecOf(source: string): {
  name: string;
  spec: string;
  version?: string;
} {
  const spec = source.slice('npm:'.length).trim();
  const name = npmPackageName(spec);
  if (spec.length > name.length && spec[name.length] === '@') {
    return { name, spec, version: spec.slice(name.length + 1) };
  }
  return { name, spec };
}

/**
 * semver §11 precedence as a three-way comparison: numeric `major.minor.patch`, then
 * prerelease identifiers (numeric identifiers compare numerically and rank below alphanumeric
 * ones; fewer identifiers of an equal prefix ranks lower); build metadata is ignored. So
 * `1.10.0 > 1.9.0`, which a lexicographic compare gets wrong.
 *
 * Unparseable input ⇒ 0, meaning "no update": a dead registry's answer or a hand-edited
 * `package.json` version must not yellow the badge.
 */
export function semverCompare(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  // A release outranks every prerelease of itself; two prerelease lists compare identifier
  // by identifier, and the longer one of an equal prefix ranks higher.
  if (pa.pre.length === 0 || pb.pre.length === 0) {
    if (pa.pre.length !== pb.pre.length) return pa.pre.length === 0 ? 1 : -1;
    return 0;
  }
  const shared = Math.min(pa.pre.length, pb.pre.length);
  for (let i = 0; i < shared; i += 1) {
    const cmp = comparePrereleaseId(pa.pre[i], pb.pre[i]);
    if (cmp !== 0) return cmp;
  }
  if (pa.pre.length !== pb.pre.length)
    return pa.pre.length < pb.pre.length ? -1 : 1;
  return 0;
}

function comparePrereleaseId(a: string, b: string): number {
  const aNumeric = /^\d+$/.test(a);
  const bNumeric = /^\d+$/.test(b);
  if (aNumeric && bNumeric) {
    const diff = Number(a) - Number(b);
    return diff < 0 ? -1 : diff > 0 ? 1 : 0;
  }
  // Numeric identifiers always have lower precedence than alphanumeric ones.
  if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

interface Semver {
  major: number;
  minor: number;
  patch: number;
  /** Dot-delimited prerelease identifiers; build metadata is dropped (§11 ignores it). */
  pre: string[];
}

/**
 * The strict version parse semver's `valid()` accepts: optional `v`/`=`, `X.Y.Z`, optional
 * `-prerelease` and `+build`. `^1.2` and `latest` are not versions and return null.
 */
function parseSemver(text: string): Semver | null {
  const match =
    /^[vV]?=?\s*(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?\s*$/.exec(
      text,
    );
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] ? match[4].split('.') : [],
  };
}

/**
 * Check every candidate, four at a time. Never throws for a per-package failure: a probe that
 * fails (dead registry, unreachable host, sandbox with no git) is simply not an entry, because
 * "could not ask" must not read as "update available".
 */
export async function checkForPackageUpdates(
  options: PackageUpdateCheckOptions,
): Promise<PackageUpdateInfo[]> {
  if (options.offline ?? offlineByEnv()) return [];

  const candidates = updateCandidates(options.packages);
  if (candidates.length === 0) return [];

  const capture = options.capture ?? defaultCapture(options.config);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const spawnEnv = buildSpawnEnv(options.config);
  const npmCommand = candidates.some((entry) => entry.kind === 'npm')
    ? readNpmCommand(options.dirs)
    : undefined;

  const results: (PackageUpdateInfo | undefined)[] = new Array(
    candidates.length,
  ).fill(undefined);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= candidates.length) return;
      const entry = candidates[index];
      try {
        results[index] =
          entry.kind === 'npm'
            ? await checkNpmUpdate(
                entry,
                options.dirs,
                npmCommand!,
                capture,
                timeoutMs,
                spawnEnv,
              )
            : await checkGitUpdate(entry, capture, timeoutMs, spawnEnv);
      } catch {
        results[index] = undefined;
      }
    }
  };
  const workers = Math.max(
    1,
    Math.min(options.concurrency ?? DEFAULT_CONCURRENCY, candidates.length),
  );
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return results.filter((update): update is PackageUpdateInfo => !!update);
}

/** pi's offline switch (`package-manager.js:53`): `PI_OFFLINE` as `1`, `true`, or `yes`. */
export function isUpdateCheckOffline(): boolean {
  return offlineByEnv();
}

function offlineByEnv(): boolean {
  const value = process.env.PI_OFFLINE;
  if (!value) return false;
  return (
    value === '1' ||
    value.toLowerCase() === 'true' ||
    value.toLowerCase() === 'yes'
  );
}

interface NpmCommand {
  command: string;
  args: string[];
}

/**
 * pi's `getNpmCommand` (`package-manager.js:1593`): the user settings file's `npmCommand` is
 * `[command, ...prefix]`; a missing, malformed, or empty field falls back to plain `npm`.
 */
function readNpmCommand(dirs: PackageDirs): NpmCommand {
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(userSettingsFile(dirs), 'utf8'),
    );
    const value =
      parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>).npmCommand
        : undefined;
    if (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((part) => typeof part === 'string' && part.length > 0)
    ) {
      const [command, ...args] = value as string[];
      return { command, args };
    }
  } catch {
    // An unreadable or broken settings file is pi's own "no npmCommand" state: use plain npm.
  }
  return { command: 'npm', args: [] };
}

/**
 * The npm probe: `npm view <target> version --json`, update iff the answer is greater than the
 * version the checkout's `package.json` reports. The probe target is pi's rule
 * (`source.version ? source.spec : source.name`, `package-manager.js:1354`): a declaration that
 * carries a version asks through the full spec — the registry resolves the range to its newest
 * satisfying version — and a bare one asks the bare name, which answers the dist-tag latest.
 */
async function checkNpmUpdate(
  entry: PackageEntry,
  dirs: PackageDirs,
  npm: NpmCommand,
  capture: CaptureCommand,
  timeoutMs: number,
  env: Record<string, string | undefined>,
): Promise<PackageUpdateInfo | undefined> {
  // The installed version comes off the checkout's package.json (the catalog read it); with no
  // version there is nothing to compare the registry's answer against.
  const installed = entry.version;
  if (!installed) return undefined;

  const spec = npmSpecOf(entry.source);
  const target = parseNpmView(
    await capture(
      npm.command,
      [
        ...npm.args,
        'view',
        spec.version ? spec.spec : spec.name,
        'version',
        '--json',
      ],
      { cwd: dirs.cwd, timeoutMs, env },
    ),
  );
  if (!target || semverCompare(target, installed) <= 0) return undefined;
  return { identity: entry.identity, current: installed, latest: target };
}

/**
 * What `npm view <spec> version --json` answers: one quoted string for an exact spec, a
 * registry-ordered array of the versions matching a range. Anything else is the registry not
 * answering the question, which is "no update", not an error.
 */
function parseNpmView(stdout: string): string | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    return undefined;
  }
  if (typeof parsed === 'string') return parsed.length > 0 ? parsed : undefined;
  if (Array.isArray(parsed)) {
    let greatest: string | undefined;
    for (const value of parsed) {
      if (typeof value !== 'string' || value.length === 0) continue;
      if (!greatest || semverCompare(value, greatest) > 0) greatest = value;
    }
    return greatest;
  }
  return undefined;
}

/**
 * The git probe: the checkout's HEAD against what `origin` reports for the target branch. The
 * short (7-char) shas are what the badge shows, because a human compares them against `git
 * log --oneline`, not against a 40-character blob.
 */
async function checkGitUpdate(
  entry: PackageEntry,
  capture: CaptureCommand,
  timeoutMs: number,
  env: Record<string, string | undefined>,
): Promise<PackageUpdateInfo | undefined> {
  const cwd = entry.installedPath;
  if (!cwd) return undefined;
  const local = (
    await capture('git', ['rev-parse', 'HEAD'], { cwd, timeoutMs, env })
  ).trim();
  const remote = await remoteHead(entry.source, cwd, capture, timeoutMs, env);
  if (!local || !remote || local === remote) return undefined;
  return {
    identity: entry.identity,
    current: local.slice(0, 7),
    latest: remote.slice(0, 7),
  };
}

/** The first ls-remote line's sha, or null when the answer holds none. */
const LS_REMOTE_SHA_LINE = /^([0-9a-f]{40})\s/m;

/**
 * Where `origin` says the target branch is. A declared ref is asked by name — the widening
 * toward `pi update`, which re-fetches `origin <ref>` and resets onto it, rather than toward
 * pi's notifier, which skips the row. Without a ref it is the upstream branch, falling back to
 * the remote's HEAD (pi's `getGitUpstreamRef` order).
 */
async function remoteHead(
  source: string,
  cwd: string,
  capture: CaptureCommand,
  timeoutMs: number,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  // A remote command must never park on a credentials prompt a captured child cannot answer.
  const remoteEnv = { GIT_TERMINAL_PROMPT: '0', ...env };
  const ref = parseGitSource(source)?.ref;
  if (ref) {
    const out = await capture('git', ['ls-remote', 'origin', ref], {
      cwd,
      timeoutMs,
      env: remoteEnv,
    });
    return LS_REMOTE_SHA_LINE.exec(out)?.[1];
  }
  const upstream = await upstreamRef(cwd, capture, timeoutMs, env).catch(
    () => undefined,
  );
  if (upstream) {
    const out = await capture('git', ['ls-remote', 'origin', upstream], {
      cwd,
      timeoutMs,
      env: remoteEnv,
    });
    const sha = LS_REMOTE_SHA_LINE.exec(out)?.[1];
    if (sha) return sha;
  }
  const out = await capture('git', ['ls-remote', 'origin', 'HEAD'], {
    cwd,
    timeoutMs,
    env: remoteEnv,
  });
  return /^([0-9a-f]{40})\s+HEAD$/m.exec(out)?.[1];
}

/** pi's `getGitUpstreamRef`: `refs/heads/<branch>` of the checkout's `origin/…` upstream. */
async function upstreamRef(
  cwd: string,
  capture: CaptureCommand,
  timeoutMs: number,
  env: Record<string, string | undefined>,
): Promise<string | undefined> {
  const upstream = (
    await capture('git', ['rev-parse', '--abbrev-ref', '@{upstream}'], {
      cwd,
      timeoutMs,
      env,
    })
  ).trim();
  if (!upstream.startsWith('origin/')) return undefined;
  const branch = upstream.slice('origin/'.length);
  return branch ? `refs/heads/${branch}` : undefined;
}

/**
 * The default capture: argv in, trimmed stdout out, no shell anywhere (AGENTS.md: a spawn is
 * argv with `shell: false`, never a command line a setting could turn into one). Non-zero exit,
 * timeout, or spawn failure all reject — the caller treats every rejection as "no update".
 */
function defaultCapture(config: PiConfig): CaptureCommand {
  return (command, args, opts) =>
    new Promise<string>((resolvePromise, rejectPromise) => {
      // The PATH from `buildSpawnEnv` is the whole point: a thin VS Code PATH still finds npm.
      const env = {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        ...buildSpawnEnv(config),
        ...opts.env,
      };
      // One state object per attempt, and a `current` pointer: the failed first child on
      // Windows still emits its own `close` after the `.cmd` retry has started, and an
      // attempt that is no longer current must not settle the promise the retry is working for.
      let current: Attempt | undefined;
      interface Attempt {
        settled: boolean;
      }
      const attempt = (cmd: string, mayRetryAsCmd: boolean): void => {
        const state: Attempt = { settled: false };
        current = state;
        let child: ReturnType<typeof spawn>;
        try {
          child = spawn(cmd, args, {
            shell: false,
            stdio: ['ignore', 'pipe', 'pipe'],
            cwd: opts.cwd,
            env,
          });
        } catch (err) {
          state.settled = true;
          if (mayRetryAsCmd && plainNameOnWindows(cmd)) {
            return attempt(`${cmd}.cmd`, false);
          }
          rejectPromise(err instanceof Error ? err : new Error(String(err)));
          return;
        }
        let stdout = '';
        let timedOut = false;
        const finish = (code: number | null): void => {
          if (state.settled || current !== state) return;
          state.settled = true;
          clearTimeout(timer);
          if (timedOut) {
            rejectPromise(
              new Error(`${cmd} timed out after ${opts.timeoutMs} ms`),
            );
          } else if (code !== 0) {
            rejectPromise(
              new Error(`${cmd} ${args.join(' ')} exited with code ${code}`),
            );
          } else {
            resolvePromise(stdout.trim());
          }
        };
        const timer = setTimeout(() => {
          timedOut = true;
          child.kill();
          // A child that ignores SIGTERM must not keep the probe, and through it the whole
          // check, alive: the escalation is unref'd so it can never hold the host open.
          setTimeout(() => child.kill('SIGKILL'), 2000).unref?.();
        }, opts.timeoutMs);
        child.stdout?.setEncoding('utf8');
        child.stdout?.on('data', (chunk: string) => {
          stdout += chunk;
        });
        // Drain stderr so the child never blocks on a full pipe; the verdict is stdout's.
        child.stderr?.on('data', () => {});
        child.on('error', (err: Error) => {
          if (state.settled || current !== state) return;
          state.settled = true;
          clearTimeout(timer);
          // Windows ships npm as `npm.cmd`, which `shell: false` will not resolve on a bare
          // name. pi leans on cross-spawn for that; Amulet has no dependency that quotes a
          // command line, so the answer here is the one suffix that needs no quoting at all.
          // If even that fails, npm updates are simply unavailable on this Windows setup —
          // never a reason to fall back to a shell.
          if (mayRetryAsCmd && plainNameOnWindows(cmd)) {
            return attempt(`${cmd}.cmd`, false);
          }
          rejectPromise(err);
        });
        // `exit` on the short fuse: `close` waits for the pipes to drain, and a daemonised
        // grandchild (npm's, or a git credential helper's) holding them would otherwise leave
        // this probe — and everything waiting on the cache entry — unsettled forever. One
        // settled path wins; `close` still answers first in the normal case.
        child.on('exit', (code) => {
          setTimeout(() => finish(code), 250).unref?.();
        });
        child.on('close', (code) => finish(code));
      };
      attempt(command, true);
    });
}

/** A bare command name (no path, no extension) — the only thing a `.cmd` retry may append to. */
function plainNameOnWindows(command: string): boolean {
  return (
    process.platform === 'win32' &&
    !command.includes('/') &&
    !command.includes('\\') &&
    !command.includes('.')
  );
}

interface UpdateCacheEntry {
  checkedAt: number;
  promise: Promise<PackageUpdateInfo[]>;
}

/** One entry per agent-dir + cwd pair, the same key the package commands claim on. */
const updateCache = new Map<string, UpdateCacheEntry>();

/**
 * The cached wrapper the chat bridge calls: in-flight dedup (two surfaces asking at once share
 * one round of probes) and a {@link PACKAGE_UPDATE_TTL_MS} answer window, measured from when a
 * check *resolved* — a slow registry must not spend the window while the answer was still in
 * flight. `force` re-runs regardless of the window; a run that rejected is dropped from the
 * cache so the next attempt retries instead of sharing the failure forever.
 */
export async function checkPackageUpdatesCached(
  options: PackageUpdateCheckOptions & {
    force?: boolean;
    now?: () => number;
  },
): Promise<{
  checkedAt: number;
  updates: PackageUpdateInfo[];
  fromCache: boolean;
}> {
  const now = options.now ?? Date.now;
  // Offline is not an answer about the packages, so it never enters the cache: a window that
  // started without network must not spend the TTL claiming "up to date" after it gets one.
  if (options.offline ?? isUpdateCheckOffline()) {
    return { checkedAt: 0, updates: [], fromCache: false };
  }
  const key = updateCacheKey(options.dirs);
  const existing = updateCache.get(key);
  if (
    existing &&
    !options.force &&
    now() - existing.checkedAt < PACKAGE_UPDATE_TTL_MS
  ) {
    // Covers the in-flight case too: a second surface while the first check still runs shares
    // its promise instead of starting a second round of the same probes.
    const updates = await existing.promise;
    return { checkedAt: existing.checkedAt, updates, fromCache: true };
  }

  const entry: UpdateCacheEntry = {
    checkedAt: now(),
    promise: Promise.resolve([]),
  };
  const running = checkForPackageUpdates(options).then(
    (updates) => {
      entry.checkedAt = now();
      return updates;
    },
    (err: unknown) => {
      if (updateCache.get(key) === entry) updateCache.delete(key);
      throw err;
    },
  );
  entry.promise = running;
  updateCache.set(key, entry);

  const updates = await running;
  return { checkedAt: entry.checkedAt, updates, fromCache: false };
}

/** The cache is claimed on the same key the package commands claim their roots on. */
function updateCacheKey(dirs: PackageDirs): string {
  return `${resolveAgentDir(dirs.agentDir, dirs.cwd)}\u0000${dirs.cwd}`;
}

/**
 * Forget this folder's cached answer, so the next check reads the candidate set the way the
 * caller just changed it. Install, remove and the enable toggle move rows in and out of what
 * a check may answer for; an update re-checks outright instead of merely invalidating.
 */
export function invalidatePackageUpdateCache(dirs: PackageDirs): void {
  updateCache.delete(updateCacheKey(dirs));
}

/** Test hook: forget every cached check. */
export function clearPackageUpdateCache(): void {
  updateCache.clear();
}
