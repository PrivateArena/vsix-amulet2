import { homedir } from 'node:os';
import * as vscode from 'vscode';
import { PiRuntime, type Logger } from '../runtime/pi-runtime';
import { readConfig } from '../config';

/**
 * Owns pi runtimes keyed by working directory (one per workspace folder).
 * For the single sidebar view we mostly use the active runtime, but the pool
 * keeps the door open for per-folder or editor-tab sessions later.
 */
export class SessionManager implements vscode.Disposable {
  private readonly runtimes = new Map<string, PiRuntime>();

  constructor(
    private readonly log: Logger,
    /** Where the bridge bundle ships from; see {@link PiRuntime}'s `extensionDir`. */
    private readonly extensionDir = '',
  ) {}

  /** The cwd for the active workspace (first folder), falling back to home. */
  activeCwd(): string {
    const folder = vscode.workspace.workspaceFolders?.[0];
    if (folder && folder.uri.scheme === 'file') {
      return folder.uri.fsPath;
    }
    return homedir();
  }

  /** Get (creating if needed) the runtime for a given cwd. */
  getRuntime(cwd: string): PiRuntime {
    let runtime = this.runtimes.get(cwd);
    if (!runtime) {
      runtime = new PiRuntime(
        cwd,
        () => readConfig(),
        this.log,
        this.extensionDir,
      );
      this.runtimes.set(cwd, runtime);
    }
    return runtime;
  }

  getActiveRuntime(): PiRuntime {
    return this.getRuntime(this.activeCwd());
  }

  /**
   * The runtime for {@link cwd} only if one already exists, and never a new one.
   *
   * {@link getRuntime} creates the object on a miss, which is right for the chat surfaces and wrong for a
   * caller that only wants to *ask* something of a child that is already up. A question that must not
   * start a runtime — "which model is this folder on" — asks with this instead, so a feature cannot
   * accidentally spawn pi, load every package, and create a session file for a folder the user never
   * opened the chat on.
   */
  peekRuntime(cwd: string): PiRuntime | undefined {
    return this.runtimes.get(cwd);
  }

  async restartAll(): Promise<void> {
    await Promise.all(
      [...this.runtimes.values()].map((r) =>
        r.restart().catch(() => undefined),
      ),
    );
  }

  /** Forget every cached `pi --version` (after an in-place pi update). */
  invalidateAgentVersions(): void {
    for (const r of this.runtimes.values()) r.invalidateAgentVersion();
  }

  async dispose(): Promise<void> {
    await Promise.all(
      [...this.runtimes.values()].map((r) =>
        r.dispose().catch(() => undefined),
      ),
    );
    this.runtimes.clear();
  }
}
