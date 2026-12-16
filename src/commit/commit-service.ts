/**
 * The Git view's **Generate Commit Message** button, end to end.
 *
 * One click does four things, in this order, and each one can honestly fail on its own: it finds the
 * repository the click belongs to, reads what is uncommitted, asks a throwaway pi for one sentence about
 * it, and puts the answer in that repository's commit box without throwing away what was already typed.
 *
 * Two decisions are load-bearing:
 *
 *  - *Nothing here goes through the chat's child.* The generation gets its own `pi --print` process
 *    (`src/runtime/pi-oneshot.ts`), so a click cannot queue behind a running turn, cannot change the
 *    session's model or thinking level, and cannot cost the provider prompt cache that the whole context
 *    of the conversation sits in. The live child is asked one question only — "which model are you on" —
 *    only when one is already running for that folder, and only for a moment: a wedged child must not make
 *    the button look broken, so the question has its own budget.
 *  - *The draft belongs to the human.* The message is appended below whatever is in the box, never written
 *    over it, and the box written into is the one whose button was pressed.
 *
 * The Git facts and the argv are built by `vscode`-free modules so they can be tested; this file is the
 * glue that touches the workbench and therefore has no test of its own.
 */

import * as vscode from 'vscode';
import {
  commitSettings,
  readConfig,
  type CommitSettings,
  type PiConfig,
} from '../config';
import { resolveBinaryPath, buildSpawnEnv } from '../runtime/bootstrap';
import {
  buildOneShotArgs,
  runOneShot,
  type OneShotResult,
} from '../runtime/pi-oneshot';
import type { Logger } from '../runtime/pi-runtime';
import type { SessionManager } from '../session/session-manager';
import {
  isInsideDir,
  normalizeRoot,
  pickRepository,
  repositoryRoot,
  type GitApiLike,
  type GitRepositoryLike,
} from './git-api';
import {
  GitMissingError,
  collectGitChanges,
  createGitRun,
  type GitChanges,
  type GitRun,
} from './git-changes';
import {
  buildCommitRequest,
  buildCommitSystemPrompt,
  cleanCommitMessage,
  mergeIntoDraft,
} from './commit-prompt';
import {
  resolveCommitTarget,
  type CommitTarget,
  type LiveModelState,
} from './commit-target';

/** The command id, as contributed in `package.json`. */
export const GENERATE_COMMIT_COMMAND = 'amulet.generateCommitMessage';

/** What VS Code hands a `scm/title` command: the Source Control view that owns the button. */
export interface ScmTitleArgument {
  rootUri?: { fsPath?: string; path?: string; toString(): string };
}

/**
 * How long the running child gets to answer "which model are you", in ms. A `get_state` costs one round
 * trip on a healthy child; anything slower means the child is busy with something else, and the answer is
 * not worth waiting for when pi can choose a model by itself.
 */
const LIVE_STATE_BUDGET_MS = 1_500;

/**
 * The message each repository's box was last filled with by *this* button, so a second press replaces its
 * own text instead of stacking a second subject under the first. In memory on purpose: after a window
 * reload there is nothing to tell the two apart.
 */
const lastWrittenByRoot = new Map<string, string>();

/**
 * The request each repository has in flight, so a second click *replaces* the first rather than racing
 * it. Without this, two children can answer in the wrong order and the older message lands below the
 * newer one — the stacked subjects the append rule exists to prevent.
 */
const inFlightByRoot = new Map<string, AbortController>();

/** The built-in Git extension's API, activating it first: without it there is no box to write into. */
async function gitApi(): Promise<GitApiLike | undefined> {
  const extension = vscode.extensions.getExtension<{
    getAPI?(version: number): GitApiLike;
  }>('vscode.git');
  if (!extension) return undefined;
  if (!extension.isActive) {
    await extension.activate().then(
      () => undefined,
      () => undefined,
    );
  }
  return extension.exports?.getAPI?.(1);
}

/** Repository the click belongs to: the view it came from, then the folder of the file under the cursor. */
function pickRepo(
  api: GitApiLike,
  argument: ScmTitleArgument | undefined,
): GitRepositoryLike | undefined {
  const hints: (string | undefined)[] = [
    argument?.rootUri?.fsPath ?? argument?.rootUri?.path,
    vscode.window.activeTextEditor?.document.uri.fsPath,
    ...(vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
  ];
  return pickRepository(api.repositories, hints);
}

/**
 * The folders whose runtime could be the one the repository belongs to, most likely first: a workspace
 * folder that contains (or is contained by) the repository root, then the root itself, which is what a
 * runtime is keyed by when the folder *is* the repository.
 */
function candidateRuntimes(root: string): string[] {
  const norm = normalizeRoot(root);
  const out: string[] = [];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (folder.uri.scheme !== 'file') continue;
    const fsPath = folder.uri.fsPath;
    const other = normalizeRoot(fsPath);
    if (
      other === norm ||
      isInsideDir(norm, other) ||
      isInsideDir(other, norm)
    ) {
      out.push(fsPath);
    }
  }
  if (!out.includes(root)) out.push(root);
  return out;
}

/** Resolves {@link value} after {@link ms}, never before. */
function later<T>(ms: number, value: T): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(value), ms);
    timer.unref?.();
  });
}

/**
 * What the running child says it is: its model and its level. Never starts or resumes anything, and gives
 * up after {@link LIVE_STATE_BUDGET_MS} — an inherited model is a nicety, a hung button is not.
 */
async function liveModelState(
  sessions: SessionManager,
  root: string,
): Promise<LiveModelState | undefined> {
  for (const cwd of candidateRuntimes(root)) {
    const runtime = sessions.peekRuntime(cwd);
    if (!runtime?.isReady) continue;
    const state = await Promise.race([
      runtime.getState().catch(() => undefined),
      later(LIVE_STATE_BUDGET_MS, undefined),
    ]);
    if (state)
      return { model: state.model, thinkingLevel: state.thinkingLevel };
  }
  return undefined;
}

/** The log line that names what the request will run on, including when nothing does. */
function describeTarget(target: CommitTarget): string {
  const model =
    target.model?.provider && target.model.id
      ? `${target.model.provider}/${target.model.id}`
      : target.modelPattern || 'pi default';
  return `${model} (from ${target.modelSource}), thinking ${
    target.thinking ?? 'left to pi'
  } (from ${target.thinkingSource})`;
}

/** One line for a failure the user is told about; the log holds the rest. */
function describeFailure(result: OneShotResult): string {
  if (result.ok) return '';
  switch (result.reason) {
    case 'spawn':
      return `cannot start pi: ${result.detail || 'spawn failed'}`;
    case 'timeout':
      return result.detail || 'the model never answered';
    case 'empty':
      return 'the model answered with nothing';
    default:
      return result.detail || 'the model call failed';
  }
}

/** What the progress task worked out, so the reporting happens once, outside the spinner. */
type Outcome =
  | { kind: 'nothing' }
  | { kind: 'cancelled' }
  | { kind: 'failed'; message: string; log?: string }
  | { kind: 'message'; text: string };

/** The slow half, inside the progress bar and under its cancel: facts, target, ask. */
async function writeCommitMessage(
  root: string,
  config: PiConfig,
  settings: CommitSettings,
  sessions: SessionManager,
  log: Logger,
  signal: AbortSignal,
): Promise<Outcome> {
  const gitRun: GitRun = createGitRun(buildSpawnEnv(config));
  const binary = resolveBinaryPath(config.binaryPath);
  if (!binary.resolved) {
    return {
      kind: 'failed',
      message: `cannot find \`${config.binaryPath}\` to ask for a commit message (check amulet.binaryPath).`,
    };
  }

  let changes: GitChanges;
  try {
    changes = await collectGitChanges(root, gitRun);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (err instanceof GitMissingError) {
      return { kind: 'failed', message: detail, log: detail };
    }
    return {
      kind: 'failed',
      message: `the repository could not be read: ${detail}`,
      log: `cannot read the repository at ${root}: ${detail}`,
    };
  }
  if (signal.aborted) return { kind: 'cancelled' };
  if (!changes.hasChanges) return { kind: 'nothing' };

  const target = resolveCommitTarget({
    configuredModel: settings.model,
    configuredThinking: settings.thinking,
    live: await liveModelState(sessions, root),
  });
  const args = buildOneShotArgs({
    systemPrompt: buildCommitSystemPrompt(settings.instructions),
    model: target.model,
    modelPattern: target.modelPattern,
    thinking: target.thinking,
    loadExtensions: settings.loadExtensions,
  });
  log.info(
    `Commit message: ${changes.files.length} changed file(s) in ${root}; ${describeTarget(
      target,
    )}.`,
  );

  const result = await runOneShot({
    command: binary.command,
    args,
    cwd: root,
    input: buildCommitRequest(changes),
    env: buildSpawnEnv(config),
    signal,
  });
  if (!result.ok) {
    if (result.reason === 'cancelled') return { kind: 'cancelled' };
    return {
      kind: 'failed',
      message: describeFailure(result),
      log: `${result.reason}: ${result.detail}`,
    };
  }
  return { kind: 'message', text: result.text };
}

/**
 * The `amulet.generateCommitMessage` handler.
 *
 * Every early exit says why in the workbench rather than doing nothing: a button that fails silently is
 * how a user ends up committing an empty message with no idea the generator was refused.
 */
export async function generateCommitMessage(
  argument: ScmTitleArgument | undefined,
  sessions: SessionManager,
  log: Logger,
): Promise<void> {
  const api = await gitApi();
  if (!api) {
    void vscode.window.showErrorMessage(
      'Amulet: the built-in Git extension is not available, so there is no commit box to write into.',
    );
    return;
  }
  const repo = pickRepo(api, argument);
  if (!repo) {
    void vscode.window.showErrorMessage(
      'Amulet: no Git repository found for this workspace.',
    );
    return;
  }
  const root = repositoryRoot(repo);
  const config = readConfig();
  const settings = commitSettings();

  // A newer click on the same repository wins: the older child is killed rather than left to answer into
  // a box it no longer describes.
  inFlightByRoot.get(root)?.abort();
  const controller = new AbortController();
  inFlightByRoot.set(root, controller);

  let outcome: Outcome;
  try {
    outcome = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.SourceControl,
        title: 'Amulet: writing commit message…',
        cancellable: true,
      },
      async (_progress, token) => {
        const cancelled = token.onCancellationRequested(() =>
          controller.abort(),
        );
        try {
          return await writeCommitMessage(
            root,
            config,
            settings,
            sessions,
            log,
            controller.signal,
          );
        } finally {
          cancelled.dispose();
        }
      },
    );
  } finally {
    if (inFlightByRoot.get(root) === controller) inFlightByRoot.delete(root);
  }

  switch (outcome.kind) {
    case 'nothing':
      void vscode.window.showInformationMessage(
        'Amulet: nothing uncommitted to describe.',
      );
      return;
    case 'cancelled':
      log.info(`Commit message cancelled for ${root}.`);
      return;
    case 'failed':
      if (outcome.log) log.error(`Commit message ${outcome.log}`);
      void vscode.window.showErrorMessage(`Amulet: ${outcome.message}`);
      return;
    case 'message':
      break;
  }

  const message = cleanCommitMessage(outcome.text);
  if (!message) {
    log.warn(`Commit message came back empty after cleaning: ${outcome.text}`);
    void vscode.window.showErrorMessage(
      'Amulet: no commit message — the model answered with only decoration.',
    );
    return;
  }
  try {
    repo.inputBox.value = mergeIntoDraft(
      repo.inputBox.value,
      message,
      lastWrittenByRoot.get(root),
    );
    lastWrittenByRoot.set(root, message);
  } catch (err) {
    // The repository can close between the answer and the write; that is the one failure the human needs.
    const detail = err instanceof Error ? err.message : String(err);
    log.error(`Commit message could not be written into the box: ${detail}`);
    log.info(`The message that did not land: ${message}`);
    void vscode.window.showErrorMessage(
      'Amulet: the commit box would not take the message — it is in the Amulet output log.',
    );
    return;
  }
  log.info(`Commit message written into the box for ${root}: ${message}`);
}
