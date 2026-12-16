import { describe, expect, it } from 'vitest';
import { isInsideDir, pickRepository, repositoryRoot } from './git-api';

/**
 * Which repository a click belongs to.
 *
 * The Git extension is a black box, so the only part of this feature worth a test is the *choice*: press
 * the button in one repository's Changes view and the wrong box is a message written into a commit that
 * is not happening.
 */

const repo = (path: string) => ({
  rootUri: { fsPath: path, toString: () => `file://${path}` },
  inputBox: { value: '' },
});

describe('repositoryRoot', () => {
  it('prefers fsPath and falls back to the URI string', () => {
    expect(repositoryRoot(repo('/home/me/proj'))).toBe('/home/me/proj');
    expect(
      repositoryRoot({
        rootUri: { toString: () => 'file:///a/b' },
        inputBox: { value: '' },
      }),
    ).toBe('/a/b');
  });
});

describe('pickRepository', () => {
  const repos = [repo('/w/mono'), repo('/w/mono/apps/one'), repo('/w/other')];

  it('takes the repository the hint names exactly', () => {
    expect(repositoryRoot(pickRepository(repos, ['/w/other'])!)).toBe(
      '/w/other',
    );
  });

  it('takes the deepest repository that contains a hint inside it', () => {
    expect(
      repositoryRoot(pickRepository(repos, ['/w/mono/apps/one/src'])!),
    ).toBe('/w/mono/apps/one');
  });

  it('takes a repository inside a hint that sits above them all', () => {
    // A workspace opened on `/w` with two repositories under it: the first claim wins, and the hint order
    // is the caller's way of saying which one the user meant.
    expect(repositoryRoot(pickRepository(repos, ['/w'])!)).toBe('/w/mono');
  });

  it('answers the first hint that matches, then the next', () => {
    expect(
      repositoryRoot(pickRepository(repos, [undefined, '', '/w/other'])!),
    ).toBe('/w/other');
  });

  it('says nothing when no repository is related to any hint', () => {
    expect(pickRepository(repos, ['/somewhere/else'])).toBeUndefined();
  });

  it('copes with a Windows path and a file:// scheme on both sides', () => {
    const win = [repo('C:\\w\\proj')];
    expect(repositoryRoot(pickRepository(win, ['file:///C:/w/proj'])!)).toBe(
      'C:/w/proj',
    );
  });

  it('matches a hint that arrives percent-encoded against a root that did not', () => {
    // `toString()` on a URI percent-encodes what `fsPath` leaves alone; the two must still meet.
    const repos = [repo('/w/a proj'), repo('/w/café')];
    expect(repositoryRoot(pickRepository(repos, ['/w/a%20proj'])!)).toBe(
      '/w/a proj',
    );
    expect(repositoryRoot(pickRepository(repos, ['/w/caf%C3%A9'])!)).toBe(
      '/w/café',
    );
  });
});

describe('isInsideDir', () => {
  it('is about containment, not prefix typing', () => {
    expect(isInsideDir('/w/mono/src', '/w/mono')).toBe(true);
    expect(isInsideDir('/w/monolith', '/w/mono')).toBe(false);
    expect(isInsideDir('/w/mono', '/w/mono')).toBe(false);
  });
});
