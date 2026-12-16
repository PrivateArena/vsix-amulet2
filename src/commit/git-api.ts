/**
 * The slice of the built-in Git extension's API that Amulet needs, declared rather than imported.
 *
 * VS Code publishes no type package for `vscode.git`, so every consumer of it writes down the interface
 * it actually touches — the same move as `pi-bridge/pi-extension-api.ts` makes for pi. Three members are
 * named because three are used: the repository list, a repository's root, and the commit message input
 * box of the Source Control view Git owns. `getAPI(1)` is the version the Git extension has answered to
 * since it existed, and nothing here holds a promise: the Git extension's exports are synchronous once
 * the extension is active (the service activates it before asking).
 *
 * Repository *selection* lives here as a pure function over these shapes, so "which repo did this click
 * belong to" is a testable question rather than a side effect of the command handler.
 */

export interface GitInputBoxLike {
  /** The commit message draft. Reading it is as supported as writing it. */
  value: string;
}

export interface GitUriLike {
  fsPath?: string;
  path?: string;
  toString(): string;
}

export interface GitRepositoryLike {
  rootUri: GitUriLike;
  inputBox: GitInputBoxLike;
}

export interface GitApiLike {
  repositories: GitRepositoryLike[];
  /** Present in newer Git APIs; unused here, declared so a version bump is not a type error. */
  onDidRepositoryChange?: (
    listener: (repo: GitRepositoryLike) => void,
  ) => unknown;
}

/** The on-disk root of a repository, from whichever of the two URI shapes Git handed us. */
export function repositoryRoot(repo: GitRepositoryLike): string {
  const fsPath = repo.rootUri?.fsPath ?? repo.rootUri?.path;
  return normalizeRoot(fsPath ?? repo.rootUri?.toString() ?? '');
}

/**
 * A path both sides can be compared on: no scheme, forward slashes, no trailing separator. Case is kept
 * except on Windows, where a path compare that respects case loses to a user who typed `C:\`.
 */
export function normalizeRoot(value: string): string {
  let out = (value ?? '').trim().replace(/\\/g, '/');
  if (/^file:\/\//i.test(out)) {
    out = out.replace(/^file:\/\/(localhost)?/i, '');
    // A URI string is percent-encoded and an `fsPath` is not, so the two cannot compare until one is
    // brought to the other. A malformed escape is left alone rather than throwing over a path.
    try {
      out = decodeURIComponent(out);
    } catch {
      out = out.replace(/%3A/gi, ':');
    }
    // `file:///c:/w` is a Windows absolute path carrying one slash too many.
    out = out.replace(/^\/([a-zA-Z]:)/, '$1');
  }
  out = out.replace(/\/{2,}/g, '/');
  out = out.replace(/\/+$/, '');
  if (!out) return '';
  return process.platform === 'win32' ? out.toLowerCase() : out;
}

function isSame(a: string, b: string): boolean {
  return a !== '' && a === b;
}

function isInside(child: string, parent: string): boolean {
  return parent !== '' && child.startsWith(`${parent}/`);
}

/** Whether {@link child} is inside {@link parent} (both already normalized, or both raw paths). */
export function isInsideDir(child: string, parent: string): boolean {
  return isInside(normalizeRoot(child), normalizeRoot(parent));
}

/**
 * The ways one path can be written at this API boundary: `Uri.fsPath` is decoded, `Uri.path` and
 * `Uri.toString()` are percent-encoded, and a repository root reached through one of them has to match a
 * hint reached through another.
 */
function spellings(value: string): string[] {
  const out = new Set<string>();
  const asIs = normalizeRoot(value);
  if (asIs) out.add(asIs);
  if (value.includes('%')) {
    try {
      const decoded = normalizeRoot(decodeURIComponent(value));
      if (decoded) out.add(decoded);
    } catch {
      // A stray `%` is a legal character in a file name; the first spelling still stands.
    }
  }
  return [...out];
}

/**
 * Which repository a click was about.
 *
 * {@link hints} is an ordered list of paths, most specific claim first: the Source Control view the
 * button was pressed in, then the folder of the active file, then every workspace folder. For each hint
 * the answer is the repository it names, else the repository that *contains* it (a workspace opened on a
 * subdirectory of a monorepo), else a repository *inside* it (a workspace opened above the repos).
 *
 * Returns `undefined` when nothing matches, which is the caller's cue to say so out loud rather than to
 * write a message into some other repository's box.
 */
export function pickRepository(
  repos: GitRepositoryLike[],
  hints: (string | undefined)[],
): GitRepositoryLike | undefined {
  const roots = repos.map((repo) => spellings(repositoryRoot(repo)));
  for (const raw of hints) {
    for (const hint of spellings(raw ?? '')) {
      const exact = roots.findIndex((list) =>
        list.some((root) => isSame(root, hint)),
      );
      if (exact >= 0) return repos[exact];
      // The deepest repository that contains the hint (two repos nested is legal Git).
      let best = -1;
      let bestLength = -1;
      roots.forEach((list, i) => {
        for (const root of list) {
          if (isInside(hint, root) && root.length > bestLength) {
            best = i;
            bestLength = root.length;
          }
        }
      });
      if (best >= 0) return repos[best];
      const child = roots.findIndex((list) =>
        list.some((root) => isInside(root, hint)),
      );
      if (child >= 0) return repos[child];
    }
  }
  return undefined;
}
