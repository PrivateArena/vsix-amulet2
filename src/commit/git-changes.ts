/**
 * What the repository holds uncommitted, in the words a model can read.
 *
 * The generator must be *shown* the change, never asked to go and find it: the child that writes the
 * message has no tools (see `src/runtime/pi-oneshot.ts`), so this module is the whole of its evidence.
 * The reading follows what Git itself is about to do, which is the difference between a useful message
 * and a description of a change nobody is committing:
 *
 *  - staged changes win. `git commit` takes the index, so when the index is non-empty nothing else is
 *    looked at;
 *  - with an empty index it is the working tree's tracked modifications, which is what VS Code's own
 *    Commit button sends (`git.enableSmartCommit` is on by default), plus the names of untracked files,
 *    which a commit will skip but which explain what the branch is missing;
 *  - generated noise (lockfiles, minified bundles, source maps) is dropped rather than truncated:
 *    a 40 000-line `pnpm-lock.yaml` hunk teaches the model nothing and costs the whole budget.
 *
 * Every Git fact comes from one argv spawn with `shell: false`, and the whole module is
 * `vscode`-free so the parsing is testable. The default runner is injectable for the same reason.
 */

import { spawn } from 'node:child_process';

/**
 * One Git answer: exit status and stdout, never a throw. A failed `git log` is a repository with no
 * commits, which is a fact and not a problem — so `ok: false` is normal here, and only the two flags
 * below name the outcomes the caller cannot recover from by itself.
 */
export interface GitResult {
  ok: boolean;
  out: string;
  /** The program could not be started at all (`git` is not on PATH). Not the same as "no changes". */
  missing?: boolean;
  /** The output was cut short by the reader's own ceiling, so what is in `out` is a prefix. */
  truncated?: boolean;
}

/** Runs `git <args>` in {@link cwd}. Tests substitute their own answers for it. */
export type GitRun = (args: string[], cwd: string) => Promise<GitResult>;

/** A file and the one-letter status Git gave it (`M`, `A`, `??`, …). */
export interface ChangedFile {
  status: string;
  path: string;
}

/** Which of the two readings above produced the facts. */
export type ChangeScope = 'staged' | 'unstaged';

export interface GitChanges {
  /** Current branch, or `detached HEAD`, or empty when Git would not say. */
  branch: string;
  /** `git log --oneline` lines, newest first: the style the message should blend into. */
  recentCommits: string[];
  scope: ChangeScope;
  /** The changed files, in Git's own order, capped to {@link MAX_FILES_LISTED}. */
  files: ChangedFile[];
  /** Per-file diffs, noise-filtered and capped. Untracked files have no entry: they have no diff. */
  diffs: { path: string; text: string }[];
  /** Honest caveats for the model: what was dropped, truncated, or left out. */
  notes: string[];
  /** Nothing to describe — the caller should say so instead of paying for a call. */
  hasChanges: boolean;
}

/** Per-file diff budget. Beyond it a hunk is cut with a marker, so one giant rewrite cannot crowd out the rest. */
export const PER_FILE_DIFF_CAP = 6_000;

/** Total diff budget for one request (roughly 8–10 k tokens of the cheapest context). */
export const TOTAL_DIFF_CAP = 30_000;

/** How many changed paths are named before the list is folded into a count. */
export const MAX_FILES_LISTED = 120;

/** How many `git log` lines are worth the tokens. */
const RECENT_COMMITS = 8;

const GIT_TIMEOUT_MS = 15_000;

/** Files whose content is generated, and whose diff would only describe a tool's output. */
const NOISE_BASENAMES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'pnpm-lock.yaml.orig',
  'yarn.lock',
  'bun.lock',
  'bun.lockb',
  'deno.lock',
  'uv.lock',
  'poetry.lock',
  'Pipfile.lock',
  'requirements.txt.lock',
  'Cargo.lock',
  'composer.lock',
  'Gemfile.lock',
  'pubspec.lock',
  'mix.lock',
  'packages.lock.json',
  'Podfile.lock',
  'go.sum',
]);

const NOISE_SUFFIXES = [
  '.min.js',
  '.min.css',
  '.map',
  '.snap',
  '.pb.go',
  '_pb2.py',
];

const NOISE_DIRS = ['node_modules/', 'vendor/', '.git/'];

/** Whether this path contributes nothing to a human-readable summary of the change. */
export function isNoiseFile(path: string): boolean {
  const clean = path.replace(/\\/g, '/');
  const lower = clean.toLowerCase();
  if (
    NOISE_DIRS.some((dir) => lower.includes(`/${dir}`) || lower.startsWith(dir))
  ) {
    return true;
  }
  const base = lower.slice(lower.lastIndexOf('/') + 1);
  if (NOISE_BASENAMES.has(base)) return true;
  return NOISE_SUFFIXES.some((suffix) => base.endsWith(suffix));
}

/**
 * `git diff --name-status` / `-M` output: `<STATUS>\tpath`, with a third column for a rename or a copy
 * (`R100\told\tnew`) where the *new* name is the one a reader of the commit will look for.
 */
export function parseNameStatus(text: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [status, first, second] = line.split('\t');
    const path = second ?? first;
    if (!status || !path) continue;
    files.push({
      status: status.trim().replace(/\d+$/, ''),
      path: unquotePath(path),
    });
  }
  return files;
}

/**
 * `git status --porcelain` output: `XY path`, where `??` is untracked and a rename reads `old -> new`.
 *
 * Only the worktree column survives the trim, and that is honest for the one caller this has: the
 * reading runs *only* when the index is empty, so `X` is blank or `?` for every line Git can produce
 * here. A future caller that reads the status of a repository with a staged index must keep both
 * columns, because `MM` (staged and then edited again) is a different commit from `M `.
 */
export function parsePorcelain(text: string): ChangedFile[] {
  const files: ChangedFile[] = [];
  for (const line of text.split('\n')) {
    if (line.length < 4) continue;
    const status = line.slice(0, 2).trim();
    if (!status) continue;
    let path = line.slice(3);
    const arrow = path.indexOf(' -> ');
    if (arrow >= 0) path = path.slice(arrow + 4);
    files.push({ status, path: unquotePath(path) });
  }
  return files;
}

/**
 * Git C-quotes a path that contains a quote, a control character, or a byte outside ASCII: the name arrives
 * as `"src/caf\303\251.ts"`. The octal escapes are *bytes*, not characters, so they are collected and
 * decoded as UTF-8 together with the plain text — replacing them one at a time would turn a name into
 * Latin-1 mojibake.
 */
function unquotePath(path: string): string {
  const trimmed = path.trim();
  if (!(
    trimmed.length > 1 &&
    trimmed.startsWith('"') &&
    trimmed.endsWith('"')
  )) {
    return trimmed;
  }
  const inner = trimmed.slice(1, -1);
  const bytes: number[] = [];
  const push = (text: string): void => {
    bytes.push(...Buffer.from(text, 'utf8'));
  };
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i];
    if (char !== '\\' || i + 1 >= inner.length) {
      push(char);
      continue;
    }
    const next = inner[i + 1];
    const control = CONTROL_ESCAPES.get(next);
    const octal = /^[0-7]{3}/.exec(inner.slice(i + 1, i + 4));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
    } else if (control !== undefined) {
      bytes.push(control);
      i += 1;
    } else {
      push(next);
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** The escapes Git writes for characters that cannot be shown raw. */
const CONTROL_ESCAPES = new Map<string, number>([
  ['b', 0x08],
  ['f', 0x0c],
  ['n', 0x0a],
  ['r', 0x0d],
  ['t', 0x09],
  ['v', 0x0b],
]);

const DIFF_HEADER = /^diff --git /;

/**
 * One unified-diff text split into per-file chunks, each tagged with the path a reader cares about.
 *
 * The whole diff arrives from a single `git diff`, because asking per file would spawn one Git process per
 * path (Kilocode does exactly that). The chunk boundary is Git's own `diff --git` header line, and the path
 * is the *new* side of the change: `rename to`, else `+++ b/…`, else `--- a/…` for a deletion, else the
 * header itself.
 */
export function splitDiffChunks(
  text: string,
): { path: string; text: string }[] {
  const chunks: { path: string; text: string }[] = [];
  let current: string[] = [];
  const flush = (): void => {
    // A blank run is the split of an empty diff, not a file: an empty chunk would be counted as a
    // change that exists and then described as nothing.
    const text = current.join('\n');
    current = [];
    if (!text.trim()) return;
    chunks.push({ path: chunkPath(text.split('\n')) ?? '', text });
  };
  for (const line of text.split('\n')) {
    if (DIFF_HEADER.test(line)) flush();
    current.push(line);
  }
  flush();
  return chunks;
}

/**
 * The path a chunk is about, read from its header lines and nowhere else.
 *
 * Three traps, all real Git output. An added line of source `++ x = 1` renders as `+++ x = 1`, and a
 * removed SQL comment renders as `--- drop the temp table`, so a body line can wear a header's prefix: the
 * scan stops at the first hunk marker (`@@`), where the headers always are. A header path is always
 * prefixed (`b/…`, `a/…`), which is what a body line wearing the prefix fails. And a *pure* rename has no
 * `---`/`+++` lines at all, only `rename from`/`rename to`, with names that may contain spaces.
 */
function chunkPath(lines: string[]): string | undefined {
  let added: string | undefined;
  let removed: string | undefined;
  let renameTo: string | undefined;
  for (const line of lines) {
    if (line.startsWith('@@')) break;
    if (line.startsWith('rename to '))
      renameTo = line.slice('rename to '.length);
    if (!added && line.startsWith('+++ ')) {
      const raw = line.slice(4).trim();
      if (raw.startsWith('b/')) added = raw.slice(2);
    } else if (!removed && line.startsWith('--- ')) {
      const raw = line.slice(4).trim();
      if (raw.startsWith('a/')) removed = raw.slice(2);
    }
  }
  // A pure rename has no `+++` line at all — only `rename from` / `rename to` — and it is the new name
  // that a reader of the commit will look for.
  if (renameTo) return unquotePath(renameTo.trim());
  if (added || removed) return unquotePath((added ?? removed) as string);
  const header = lines.find((line) => DIFF_HEADER.test(line));
  // `diff --git a/x b/x`. The left side is taken lazily and the right side greedily, because a *space* in
  // a name would otherwise split it: `a/src/old name.ts b/src/new name.ts` has to come out as two paths.
  const pair = /^diff --git a\/(.*?) b\/(.*)$/.exec(header?.trim() ?? '');
  return pair?.[2] ? unquotePath(pair[2]) : undefined;
}

/** Cut a hunk to {@link cap} and say so, so the model knows the diff it reads is not the whole diff. */
function capText(text: string, cap: number): { text: string; cut: boolean } {
  if (text.length <= cap) return { text, cut: false };
  const head = text.slice(0, cap);
  const lastNewline = head.lastIndexOf('\n');
  const keep = lastNewline > cap * 0.5 ? head.slice(0, lastNewline) : head;
  return { text: `${keep}\n… diff truncated …`, cut: true };
}

/** How much Git output the host will hold before it stops listening (a multiple of the diff budget). */
export const GIT_OUTPUT_CEILING = TOTAL_DIFF_CAP * 6;

/**
 * A Git runner.
 *
 * {@link env} is where the caller's PATH goes: `git` may not be on the extension host's PATH any more
 * than `pi` is (AGENTS.md), so the service hands in `buildSpawnEnv()`. Three rules hold regardless:
 * argv with `shell: false`, no index lock written (`--no-optional-locks`, so a read cannot race a Git
 * operation the user has under way), and **stderr discarded** — a warning per changed file across a
 * huge change would otherwise fill the pipe buffer and block a child nobody is reading.
 */
export function createGitRun(
  env: Record<string, string | undefined> = {},
): GitRun {
  return (args, cwd) =>
    new Promise<GitResult>((resolve) => {
      const child = spawn('git', ['--no-optional-locks', ...args], {
        cwd,
        shell: false,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      let out = '';
      let truncated = false;
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, GIT_TIMEOUT_MS);
      child.stdout.setEncoding('utf-8');
      child.stdout.on('data', (chunk: string) => {
        // Keep reading to the end so the child never blocks, but stop growing the string: the caps in
        // {@link collectGitChanges} would rather see a prefix than the host see a gigabyte.
        if (out.length >= GIT_OUTPUT_CEILING) {
          truncated = true;
          return;
        }
        out += chunk;
      });
      child.on('error', (err: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        // ENOENT is "no git here", which the caller must not confuse with "nothing to commit".
        resolve({ ok: false, out: '', missing: err?.code === 'ENOENT' });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) resolve({ ok: false, out, truncated });
        else resolve({ ok: code === 0, out, truncated });
      });
    });
}

/** The default runner: Git on the host's own PATH. */
export const runGit: GitRun = createGitRun();

/** Raised when the program itself is not there, which is a different sentence than "nothing to do". */
export class GitMissingError extends Error {
  constructor() {
    super(
      '`git` could not be started — is it installed, and on the PATH of this VS Code window?',
    );
    this.name = 'GitMissingError';
  }
}

/** The branch name, or what to call it when Git refuses to name one. */
function describeBranch(res: GitResult): string {
  const name = res.out.trim();
  if (!res.ok || !name) return '';
  return name === 'HEAD' ? 'detached HEAD' : name;
}

/**
 * Read the repository at {@link cwd}.
 *
 * The branch, the recent commits and the staged list are read together, then the status and the diff: a
 * handful of processes for the whole picture, and every one of them a read that cannot fail the feature on
 * its own — a repository whose log cannot be parsed simply gets no log section. The one outcome that *is*
 * fatal is {@link GitMissingError}, because "no Git here" must never be reported as "nothing to commit".
 */
export async function collectGitChanges(
  cwd: string,
  run: GitRun = runGit,
): Promise<GitChanges> {
  const [branchRes, logRes, stagedRes] = await Promise.all([
    run(['rev-parse', '--abbrev-ref', 'HEAD'], cwd),
    run(['log', '--oneline', '--no-color', `-${RECENT_COMMITS}`], cwd),
    run(['diff', '--name-status', '--cached', '-M'], cwd),
  ]);
  if (branchRes.missing || logRes.missing || stagedRes.missing) {
    throw new GitMissingError();
  }
  const branch = describeBranch(branchRes);
  const recentCommits = logRes.ok
    ? logRes.out
        .split('\n')
        .map((l) => l.trimEnd())
        .filter(Boolean)
    : [];

  const staged = stagedRes.ok ? parseNameStatus(stagedRes.out) : [];
  const scope: ChangeScope = staged.length > 0 ? 'staged' : 'unstaged';

  let files = staged;
  let diffArgs = ['diff', '--cached', '-U3', '-M'];
  if (scope === 'unstaged') {
    const status = await run(['status', '--porcelain=v1', '-uall'], cwd);
    files = status.ok ? parsePorcelain(status.out) : [];
    diffArgs = ['diff', '-U3', '-M'];
  }

  const notes: string[] = [];
  if (files.length > MAX_FILES_LISTED) {
    notes.push(
      `${files.length} files changed; only the first ${MAX_FILES_LISTED} are named.`,
    );
    files = files.slice(0, MAX_FILES_LISTED);
  }

  const diffRes = await run(diffArgs, cwd);
  const chunks = diffRes.ok ? splitDiffChunks(diffRes.out) : [];
  if (diffRes.truncated) {
    notes.push(
      'The diff output was longer than this reader would hold and was cut short.',
    );
  }

  const kept: { path: string; text: string }[] = [];
  const dropped: string[] = [];
  let used = 0;
  for (const chunk of chunks) {
    if (isNoiseFile(chunk.path)) {
      dropped.push(chunk.path);
      continue;
    }
    const perFile = capText(chunk.text.trimEnd(), PER_FILE_DIFF_CAP);
    if (used + perFile.text.length > TOTAL_DIFF_CAP) {
      notes.push(
        `Diffs of ${chunk.path} and later files were left out to keep the request small.`,
      );
      break;
    }
    // The caveat is recorded only for text the model actually gets to read.
    if (perFile.cut) notes.push(`Diff of ${chunk.path} was truncated.`);
    used += perFile.text.length;
    kept.push({ path: chunk.path || '(unknown file)', text: perFile.text });
  }
  if (dropped.length > 0) {
    const named = dropped.slice(0, 5).join(', ');
    notes.push(
      `Skipped ${dropped.length} generated file(s) from the diff: ${named}${
        dropped.length > 5 ? ', …' : ''
      }.`,
    );
  }

  return {
    branch,
    recentCommits,
    scope,
    files,
    diffs: kept,
    notes,
    hasChanges: files.length > 0 || kept.length > 0,
  };
}
