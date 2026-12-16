import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../../test/temp-sandbox';
import {
  PER_FILE_DIFF_CAP,
  collectGitChanges,
  isNoiseFile,
  parseNameStatus,
  parsePorcelain,
  runGit,
  splitDiffChunks,
  type GitRun,
} from './git-changes';

/**
 * The reading of a repository that a commit message is built from.
 *
 * The parsers and the two rules that decide *what counts as the change* are asserted against injected Git
 * answers, so a rule is pinned to the exact argv that produced it. Collection is then run against a
 * **real** repository, because the value of this module is that its parsers meet what Git really prints:
 * a rename, a name with a space in it, a name Git C-quotes, and a body line that wears a header's `+++`.
 */

/** A Git that answers from a table keyed by the argv it was called with. */
function fakeGit(answers: Record<string, string>): {
  run: GitRun;
  calls: string[][];
} {
  const calls: string[][] = [];
  const run: GitRun = async (args) => {
    calls.push(args);
    const out = answers[args.join(' ')];
    if (out === undefined) return { ok: false, out: '' };
    return { ok: true, out };
  };
  return { run, calls };
}

const STAGED_TWO = ['M\tsrc/a.ts', 'A\tsrc/b.ts'].join('\n');
const WORKTREE_STATUS = ['M  src/a.ts', '?? notes.md'].join('\n');
const DIFF_TWO_FILES = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 111..222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1 +1 @@',
  '-old',
  '+new',
  'diff --git a/src/b.ts b/src/b.ts',
  'index 333..444 100644',
  '--- a/src/b.ts',
  '+++ b/src/b.ts',
  '@@ -0,0 +1 @@',
  '+first line',
].join('\n');

describe('parseNameStatus', () => {
  it('reads status and path, and keeps the new name of a rename', () => {
    expect(parseNameStatus('M\tsrc/a.ts\nA\tsrc/b.ts\n')).toEqual([
      { status: 'M', path: 'src/a.ts' },
      { status: 'A', path: 'src/b.ts' },
    ]);
    expect(parseNameStatus('R100\told/name.ts\tnew/name.ts')).toEqual([
      { status: 'R', path: 'new/name.ts' },
    ]);
  });

  it('unquotes a path Git quoted', () => {
    expect(parseNameStatus('M\t"a dir/a file.ts"')).toEqual([
      { status: 'M', path: 'a dir/a file.ts' },
    ]);
  });
});

describe('parsePorcelain', () => {
  it('keeps both status columns and the new name after an arrow', () => {
    expect(parsePorcelain(WORKTREE_STATUS)).toEqual([
      { status: 'M', path: 'src/a.ts' },
      { status: '??', path: 'notes.md' },
    ]);
    expect(parsePorcelain('R  old/x.ts -> new/y.ts')).toEqual([
      { status: 'R', path: 'new/y.ts' },
    ]);
  });

  it('names an untracked file with the two-character status Git gave it', () => {
    expect(parsePorcelain('?? brand/new/file.ts')).toEqual([
      { status: '??', path: 'brand/new/file.ts' },
    ]);
  });

  it('decodes the octal bytes Git C-quotes a non-ASCII name into', () => {
    // What `git status --porcelain` says about `src/café.ts` with core.quotePath at its default.
    expect(parsePorcelain('A  "src/caf\\303\\251.ts"')).toEqual([
      { status: 'A', path: 'src/café.ts' },
    ]);
  });
});

describe('splitDiffChunks', () => {
  it('cuts on Git own header and names the new-side path', () => {
    const chunks = splitDiffChunks(DIFF_TWO_FILES);
    expect(chunks.map((c) => c.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(chunks[1].text).toContain('+first line');
  });

  it('names a deletion by the file that is gone', () => {
    const chunks = splitDiffChunks(
      [
        'diff --git a/gone.ts b/gone.ts',
        'deleted file mode 100644',
        '--- a/gone.ts',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-x',
      ].join('\n'),
    );
    expect(chunks[0].path).toBe('gone.ts');
  });

  it('is not fooled by a body line that wears a header prefix', () => {
    // An added line whose content is `++ i = 1;` prints as `+++ i = 1;`, and a removed SQL comment
    // prints as `--- drop the temp table`. Reading those as headers would name the chunk `i = 1;` and let
    // a lockfile dodge the noise filter by containing one such line.
    const chunks = splitDiffChunks(
      [
        'diff --git a/loop.c b/loop.c',
        '--- a/loop.c',
        '+++ b/loop.c',
        '@@ -1 +1,2 @@',
        ' i = 0;',
        '++ i = 1;',
      ].join('\n'),
    );
    expect(chunks.map((c) => c.path)).toEqual(['loop.c']);
  });

  it('names a pure rename by its new path, spaces included', () => {
    // A rename with no content change prints no `---`/`+++` lines at all, and a name may contain a space,
    // which is what splitting the header on whitespace gets wrong.
    const chunks = splitDiffChunks(
      [
        'diff --git a/src/old name.ts b/src/new name.ts',
        'similarity index 100%',
        'rename from src/old name.ts',
        'rename to src/new name.ts',
      ].join('\n'),
    );
    expect(chunks.map((c) => c.path)).toEqual(['src/new name.ts']);
  });

  it('ignores a whitespace-only remainder of an empty diff', () => {
    expect(splitDiffChunks('')).toEqual([]);
    expect(splitDiffChunks('\n\n')).toEqual([]);
  });
});

describe('isNoiseFile', () => {
  it('drops generated content', () => {
    for (const path of [
      'pnpm-lock.yaml',
      'web/package-lock.json',
      'dist/app.min.js',
      'src/app.js.map',
      'node_modules/left-pad/index.js',
      'vendor/github.com/x/y.go',
    ]) {
      expect(isNoiseFile(path)).toBe(true);
    }
  });

  it('keeps a source file that merely sounds generated', () => {
    for (const path of ['src/lock.ts', 'docs/summary.md', 'go.mod']) {
      expect(isNoiseFile(path)).toBe(false);
    }
  });
});

describe('collectGitChanges — staged wins', () => {
  it('describes the index and never reads the working tree when something is staged', async () => {
    const { run, calls } = fakeGit({
      'rev-parse --abbrev-ref HEAD': 'main\n',
      'log --oneline --no-color -8': 'abc123 feat: earlier thing\n',
      'diff --name-status --cached -M': STAGED_TWO,
      'diff --cached -U3 -M': DIFF_TWO_FILES,
    });
    const changes = await collectGitChanges('/repo', run);
    expect(changes.scope).toBe('staged');
    expect(changes.branch).toBe('main');
    expect(changes.recentCommits).toEqual(['abc123 feat: earlier thing']);
    expect(changes.files).toEqual([
      { status: 'M', path: 'src/a.ts' },
      { status: 'A', path: 'src/b.ts' },
    ]);
    expect(changes.hasChanges).toBe(true);
    // No `git status`, and the diff is the staged one: a message about a second set of changes would
    // describe something `git commit` is not about to take.
    expect(calls.some((c) => c[0] === 'status')).toBe(false);
    expect(calls).toContainEqual(['diff', '--cached', '-U3', '-M']);
  });

  it('calls the status of a repository whose index is empty', async () => {
    const { run, calls } = fakeGit({
      'rev-parse --abbrev-ref HEAD': 'main\n',
      'diff --name-status --cached -M': '',
      'status --porcelain=v1 -uall': WORKTREE_STATUS,
      'diff -U3 -M': DIFF_TWO_FILES,
    });
    const changes = await collectGitChanges('/repo', run);
    expect(changes.scope).toBe('unstaged');
    expect(changes.files.map((f) => f.path)).toEqual(['src/a.ts', 'notes.md']);
    expect(calls).toContainEqual(['status', '--porcelain=v1', '-uall']);
  });

  it('reports no change when Git names no file at all', async () => {
    const { run } = fakeGit({
      'rev-parse --abbrev-ref HEAD': 'main\n',
      'diff --name-status --cached -M': '',
      'status --porcelain=v1 -uall': '',
      'diff -U3 -M': '',
    });
    expect((await collectGitChanges('/repo', run)).hasChanges).toBe(false);
  });

  it('throws when Git is not there, rather than claiming an empty tree', async () => {
    const missing: GitRun = async (args) =>
      args[0] === 'rev-parse'
        ? { ok: false, out: '', missing: true }
        : { ok: false, out: '' };
    await expect(collectGitChanges('/repo', missing)).rejects.toThrow(
      /could not be started/,
    );
  });

  it('survives a detached head and a repository with no commits', async () => {
    const { run } = fakeGit({
      'rev-parse --abbrev-ref HEAD': 'HEAD\n',
      'log --oneline --no-color -8': '',
      'diff --name-status --cached -M': 'A\tnew.ts\n',
      'diff --cached -U3 -M': '',
    });
    const changes = await collectGitChanges('/repo', run);
    expect(changes.branch).toBe('detached HEAD');
    expect(changes.recentCommits).toEqual([]);
  });
});

describe('collectGitChanges — budget and honesty', () => {
  it('drops a lockfile from the diff and says it did', async () => {
    const { run } = fakeGit({
      'rev-parse --abbrev-ref HEAD': 'main\n',
      'diff --name-status --cached -M': 'M\tpnpm-lock.yaml\nM\tsrc/a.ts\n',
      'diff --cached -U3 -M': [
        'diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml',
        '--- a/pnpm-lock.yaml',
        '+++ b/pnpm-lock.yaml',
        '@@ -1 +1 @@',
        '-lock: 1',
        '+lock: 2',
        DIFF_TWO_FILES,
      ].join('\n'),
    });
    const changes = await collectGitChanges('/repo', run);
    expect(changes.diffs.map((d) => d.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(changes.notes.join(' ')).toContain('pnpm-lock.yaml');
  });

  it('truncates one enormous file rather than letting it crowd out the others', async () => {
    const huge = [
      'diff --git a/big.ts b/big.ts',
      '--- a/big.ts',
      '+++ b/big.ts',
      '@@ -1 +1 @@',
      `+${'x'.repeat(PER_FILE_DIFF_CAP * 2)}`,
      'tail line that must not survive',
    ].join('\n');
    const { run } = fakeGit({
      'rev-parse --abbrev-ref HEAD': 'main\n',
      'diff --name-status --cached -M': 'M\tbig.ts\nM\tsrc/a.ts\n',
      'diff --cached -U3 -M': `${huge}\n${DIFF_TWO_FILES}`,
    });
    const changes = await collectGitChanges('/repo', run);
    const big = changes.diffs.find((d) => d.path === 'big.ts');
    expect(big?.text).toContain('diff truncated');
    expect(big?.text).not.toContain('tail line');
    expect(changes.diffs.map((d) => d.path)).toContain('src/a.ts');
    expect(changes.notes.join(' ')).toContain('big.ts was truncated');
  });

  it('stops adding diffs once the request would be too large', async () => {
    const many: string[] = [];
    for (let i = 0; i < 12; i++) {
      many.push(
        [
          `diff --git a/f${i}.ts b/f${i}.ts`,
          `--- a/f${i}.ts`,
          `+++ b/f${i}.ts`,
          '@@ -1 +1 @@',
          `+${'y'.repeat(4_000)}`,
        ].join('\n'),
      );
    }
    const { run } = fakeGit({
      'rev-parse --abbrev-ref HEAD': 'main\n',
      'diff --name-status --cached -M': 'M\tf0.ts\n',
      'diff --cached -U3 -M': many.join('\n'),
    });
    const changes = await collectGitChanges('/repo', run);
    expect(changes.diffs.length).toBeLessThan(12);
    expect(changes.notes.join(' ')).toContain('left out');
  });

  it('does not promise a truncated diff the model never received', async () => {
    // Five ordinary files fill most of the request budget, and the sixth is enormous. It is dropped for
    // size, so the per-file truncation caveat must not be filed against text the model never sees.
    const chunks: string[] = [];
    for (let i = 0; i < 5; i++) {
      chunks.push(
        [
          `diff --git a/ok${i}.ts b/ok${i}.ts`,
          `--- a/ok${i}.ts`,
          `+++ b/ok${i}.ts`,
          '@@ -1 +1 @@',
          `+${'q'.repeat(5_400)}`,
        ].join('\n'),
      );
    }
    chunks.push(
      [
        'diff --git a/honkle.ts b/honkle.ts',
        '--- a/honkle.ts',
        '+++ b/honkle.ts',
        '@@ -1 +1 @@',
        `+${'z'.repeat(PER_FILE_DIFF_CAP * 3)}`,
      ].join('\n'),
    );
    const { run } = fakeGit({
      'rev-parse --abbrev-ref HEAD': 'main\n',
      'diff --name-status --cached -M': 'M\tok0.ts\nM\thonkle.ts\n',
      'diff --cached -U3 -M': chunks.join('\n'),
    });
    const changes = await collectGitChanges('/repo', run);
    expect(changes.diffs.map((d) => d.path)).toEqual([
      'ok0.ts',
      'ok1.ts',
      'ok2.ts',
      'ok3.ts',
      'ok4.ts',
    ]);
    expect(changes.notes.join(' ')).toContain('left out');
    expect(changes.notes.join(' ')).not.toContain('truncated');
    // The change is still real: the files are named, so a message is still worth asking for.
    expect(changes.hasChanges).toBe(true);
  });
});

describe('collectGitChanges against a real repository', () => {
  /** A repository, built the way a human would: a commit, then a mess. */
  function fixture(): { dir: string; git: (...args: string[]) => void } {
    const dir = tempDir('git-changes');
    const git = (...args: string[]): void => {
      const r = spawnSync('git', args, {
        cwd: dir,
        encoding: 'utf-8',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    };
    git('init', '-b', 'main', '.');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test Sandbox');
    writeFileSync(join(dir, 'keep.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 1\n');
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(dir, 'src', 'old name.ts'), 'export const old = 1;\n');
    git('add', '.');
    git('commit', '-m', 'feat: initial import');
    return { dir, git };
  }

  const read = (dir: string) =>
    collectGitChanges(dir, (args, cwd) => runGit(args, cwd));

  it('describes unstaged work, an untracked name with a space, and a C-quoted name', async () => {
    const { dir } = fixture();
    writeFileSync(
      join(dir, 'src', 'a.ts'),
      'export const a = 2;\nexport const b = 3;\n',
    );
    writeFileSync(
      join(dir, 'src', 'brand new.ts'),
      'export const brandNew = true;\n',
    );
    // A name Git will C-quote on the way back out.
    writeFileSync(join(dir, 'src', 'café.ts'), 'export const cafe = true;\n');

    const changes = await read(dir);
    expect(changes.branch).toBe('main');
    expect(changes.scope).toBe('unstaged');
    expect(changes.files.map((f) => f.path)).toEqual(
      expect.arrayContaining(['src/a.ts', 'src/brand new.ts', 'src/café.ts']),
    );
    // Only the tracked edit has a diff, and it is named by its real path.
    expect(changes.diffs.map((d) => d.path)).toEqual(['src/a.ts']);
    expect(changes.diffs[0].text).toMatch(/\+export const b = 3;/);
    expect(changes.recentCommits[0]).toContain('feat: initial import');
  });

  it('describes the index when the lockfile and a rename are staged', async () => {
    const { dir, git } = fixture();
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 2;\n');
    git('mv', 'src/old name.ts', 'src/new name.ts');
    writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 2\n');
    git('add', 'src/a.ts', 'pnpm-lock.yaml');

    const changes = await read(dir);
    expect(changes.scope).toBe('staged');
    const paths = changes.files.map((f) => f.path);
    expect(paths).toContain('src/new name.ts');
    expect(paths).toContain('pnpm-lock.yaml');
    expect(paths).not.toContain('src/old name.ts');
    // The lockfile is in the list Git gave and out of the text the model reads.
    expect(changes.diffs.map((d) => d.path)).toEqual([
      'src/a.ts',
      'src/new name.ts',
    ]);
    expect(changes.notes.join(' ')).toContain('pnpm-lock.yaml');
  });
});
