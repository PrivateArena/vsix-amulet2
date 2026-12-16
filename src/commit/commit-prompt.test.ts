import { describe, expect, it } from 'vitest';
import type { GitChanges } from './git-changes';
import {
  COMMIT_SYSTEM_PROMPT,
  buildCommitRequest,
  buildCommitSystemPrompt,
  cleanCommitMessage,
  mergeIntoDraft,
} from './commit-prompt';

/**
 * The request that goes out and the answer that comes back.
 *
 * The prompt is a contract with a model that can see nothing else, so the sections it needs are pinned;
 * the cleaner is a contract with a model that cannot be trusted to be terse, so the decoration it adds
 * is removed. The append rule is a contract with a *human* who already typed something.
 */

const changes = (over: Partial<GitChanges> = {}): GitChanges => ({
  branch: 'main',
  recentCommits: ['abc123 feat: previous thing'],
  scope: 'staged',
  files: [
    { status: 'M', path: 'src/a.ts' },
    { status: '??', path: 'docs/x.md' },
  ],
  diffs: [
    {
      path: 'src/a.ts',
      text: '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n+hello',
    },
  ],
  notes: ['Diff of src/a.ts was truncated.'],
  hasChanges: true,
  ...over,
});

describe('buildCommitSystemPrompt', () => {
  it('keeps the format contract when no extra rules are given', () => {
    expect(buildCommitSystemPrompt('')).toBe(COMMIT_SYSTEM_PROMPT);
    expect(COMMIT_SYSTEM_PROMPT).toContain('Conventional Commits');
    expect(COMMIT_SYSTEM_PROMPT).toContain('no code fences');
  });

  it('appends the repository rules without discarding the format', () => {
    const built = buildCommitSystemPrompt('Use Chinese for the body.');
    expect(built).toContain(COMMIT_SYSTEM_PROMPT);
    expect(built).toContain('Use Chinese for the body.');
  });
});

describe('buildCommitRequest', () => {
  it('shows the branch, the history, the files, the caveats and the diff', () => {
    const text = buildCommitRequest(changes());
    expect(text).toContain('Branch: main');
    expect(text).toContain('abc123 feat: previous thing');
    expect(text).toContain('Staged changes:');
    expect(text).toContain('M\tsrc/a.ts');
    expect(text).toContain('??\tdocs/x.md');
    expect(text).toContain('Note: Diff of src/a.ts was truncated.');
    expect(text).toContain('+hello');
    expect(
      text.trimEnd().endsWith('Write the commit message for these changes.'),
    ).toBe(true);
  });

  it('says so when nothing is staged, because that changes what a commit will take', () => {
    const text = buildCommitRequest(
      changes({ scope: 'unstaged', recentCommits: [] }),
    );
    expect(text).toContain('nothing is staged');
    expect(text).not.toContain('Recent commits:');
  });

  it('admits that a new file has no diff to show', () => {
    const text = buildCommitRequest(changes({ diffs: [], notes: [] }));
    expect(text).toContain('No textual diff is available');
    expect(text).not.toContain('Note:');
  });
});

describe('cleanCommitMessage', () => {
  it('strips the fence a model likes to wrap an answer in', () => {
    expect(cleanCommitMessage('```text\nfeat: add b\n```')).toBe('feat: add b');
    expect(cleanCommitMessage('```\nfeat: add b\n\nand a body\n```')).toBe(
      'feat: add b\n\nand a body',
    );
  });

  it('strips a labelling first line and keeps the subject it introduced', () => {
    expect(cleanCommitMessage('Commit message: feat: add b')).toBe(
      'feat: add b',
    );
    expect(cleanCommitMessage('Here is the message:\n\nfeat: add b')).toBe(
      'feat: add b',
    );
  });

  it('strips quotes around the whole answer only', () => {
    expect(cleanCommitMessage('"feat: add b"')).toBe('feat: add b');
    expect(cleanCommitMessage('feat: "quoted" thing')).toBe(
      'feat: "quoted" thing',
    );
  });

  it('never touches a body line that legitimately starts with a dash', () => {
    const text = cleanCommitMessage('feat: add b\n\n- one\n- two\n');
    expect(text).toBe('feat: add b\n\n- one\n- two');
  });

  it('collapses the blank-line spray and trailing spaces', () => {
    expect(cleanCommitMessage('feat: a   \n\n\n\nbody  ')).toBe(
      'feat: a\n\nbody',
    );
  });

  it('answers with nothing when there was nothing to keep', () => {
    expect(cleanCommitMessage('\n```\n\n```\n')).toBe('');
  });
});

describe('mergeIntoDraft', () => {
  it('writes into an empty box as-is', () => {
    expect(mergeIntoDraft('', 'feat: a')).toBe('feat: a');
    expect(mergeIntoDraft('   \n', 'feat: a')).toBe('feat: a');
  });

  it('appends below a draft the human wrote, separated by a blank line', () => {
    expect(mergeIntoDraft('WIP: my own note', 'feat: a')).toBe(
      'WIP: my own note\n\nfeat: a',
    );
  });

  it('replaces the text its own previous click wrote instead of stacking a second subject', () => {
    expect(
      mergeIntoDraft('feat: first try', 'feat: better try', 'feat: first try'),
    ).toBe('feat: better try');
    // A draft above the generated text keeps the draft and swaps only the tail.
    expect(
      mergeIntoDraft(
        'mine\n\nfeat: first try',
        'feat: better try',
        'feat: first try',
      ),
    ).toBe('mine\n\nfeat: better try');
  });

  it('appends again when the human edited the generated text away', () => {
    expect(
      mergeIntoDraft(
        'feat: first try, edited by hand',
        'feat: two',
        'feat: first try',
      ),
    ).toBe('feat: first try, edited by hand\n\nfeat: two');
  });
});
