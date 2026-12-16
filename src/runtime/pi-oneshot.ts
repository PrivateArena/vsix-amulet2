/**
 * One prompt in, one answer out, nothing left behind.
 *
 * A commit message needs a provider call on the model the chat is already using, and resolving a
 * credential is pi's job, not the extension host's: pi owns `~/.pi/agent/auth.json`, `models.json`,
 * OAuth refresh and every provider dialect. So the host asks pi to do the call by starting a *second*,
 * throwaway pi — `--print`, which runs one prompt, writes the final assistant text to stdout, and exits.
 * The switches are the whole design (verified against pi 1.10.0):
 *
 *  - `--no-session` — no session file is created, so a click cannot branch a live session off a stale
 *    leaf and cannot leave a folder full of empty sessions behind;
 *  - `--no-tools` — the child cannot touch the repository it was only asked to describe;
 *  - `--no-extensions` — no permission gate to answer, no MCP connect, no package load, so nothing can
 *    park a commit message behind a dialog nobody is watching (the chat's own child has them all);
 *  - `--no-context-files` — `AGENTS.md` and friends are *editing* rules; a commit prompt is
 *    self-contained, and repo-specific commit conventions belong to `amulet.commitInstructions`;
 *  - `--system-prompt` — replaces pi's coding-assistant preamble, so the child is not asked to be an
 *    agent at all.
 *
 * The live rpc child is never involved: its model, thinking level and provider prompt cache are not
 * what a click on a commit button should cost. What it does give is its identity — the caller reads
 * `get_state` and hands the same model here, which is what "inherited" means (see
 * `src/commit/commit-target.ts`).
 *
 * Like every other spawn in this repo, argv is an array and `shell` is false: the diff being described
 * is somebody else's text and must never be parsed by a shell.
 */

import { spawn } from 'node:child_process';
import type { ThinkingLevel } from '../../shared/protocol';

/** A model named exactly the way a running runtime reported it. */
export interface ModelRef {
  provider: string;
  id: string;
}

export interface OneShotArgsOptions {
  /** The commit instructions, sent as the system prompt. */
  systemPrompt: string;
  /**
   * The model a live runtime reported. It goes in as `--provider <p> --model <id>` rather than as the
   * `provider/id:thinking` pattern, because a real model id may itself contain a slash (`meta/muse-…`)
   * or a colon (`…:free`), both of which a pattern parser would eat.
   */
  model?: ModelRef;
  /** Free-text model pattern from `amulet.commitModel`, handed to `--model` verbatim. */
  modelPattern?: string;
  /** Thinking level for this one request. pi clamps it to what the model actually maps. */
  thinking?: ThinkingLevel;
  /**
   * Load the user's pi packages anyway (`amulet.commitLoadExtensions`). Off by default, and on for the
   * one case the switch exists for: a provider that only exists because an extension registered it, in
   * which case a child that loads nothing cannot authenticate to it.
   */
  loadExtensions?: boolean;
}

/** The argv (after the binary) that runs one commit-message request. Exported so it can be pinned. */
export function buildOneShotArgs(options: OneShotArgsOptions): string[] {
  const args = ['-p', '--no-session', '--no-tools'];
  if (!options.loadExtensions) args.push('--no-extensions');
  args.push('--no-context-files');
  if (options.model?.provider && options.model.id) {
    args.push(
      '--provider',
      options.model.provider,
      '--model',
      options.model.id,
    );
  } else if (options.modelPattern) {
    args.push('--model', options.modelPattern);
  }
  if (options.thinking) args.push('--thinking', options.thinking);
  args.push('--system-prompt', options.systemPrompt);
  return args;
}

export interface OneShotRequest {
  /** Resolved pi executable (or, in a test, any program that reads stdin and prints an answer). */
  command: string;
  args: string[];
  cwd: string;
  /** Written to stdin, after which stdin is closed. */
  input: string;
  /** Merged over `process.env`, exactly like `RpcProcess`. */
  env?: Record<string, string | undefined>;
  /** Ceiling on the whole request. Default {@link DEFAULT_ONE_SHOT_TIMEOUT_MS}. */
  timeoutMs?: number;
  /** Abandon the child: a progress cancel, or a newer click replacing this request. */
  signal?: AbortSignal;
}

export type OneShotFailure =
  'spawn' | 'exit' | 'empty' | 'timeout' | 'cancelled';

export type OneShotResult =
  | { ok: true; text: string; stderr: string }
  | { ok: false; reason: OneShotFailure; detail: string };

/** A local model with thinking on can be slow to first token; a cancel is always available. */
export const DEFAULT_ONE_SHOT_TIMEOUT_MS = 90_000;

/** How long a SIGTERM gets before the child is killed outright. */
const KILL_GRACE_MS = 2_000;

/** How much of the tail of stderr is kept for the message a human sees. */
const STDERR_TAIL = 400;

/**
 * How much output a child may accumulate in the extension host before the rest is discarded. A commit
 * message is a paragraph; anything past this is a model that will not stop, and the workbench is not the
 * place it should be read. The stream is still drained, so the child never blocks on a full pipe.
 */
const OUTPUT_CEILING = 512 * 1024;

/** Last {@link limit} characters of {@link text}, on one line. */
function tail(text: string, limit: number): string {
  return text
    .trim()
    .slice(-limit)
    .replace(/\s*\n\s*/g, ' · ');
}

/**
 * Run one request and read the answer off stdout.
 *
 * Never rejects: every outcome — a missing binary, a non-zero exit, a ceiling reached, a cancel — comes
 * back as a tagged {@link OneShotResult}, because the caller's only move in each case is the same one
 * (a message naming why). The child is killed by pid and never by process group: it is spawned attached,
 * so a group signal would reach the extension host itself (AGENTS.md: signal a group only when
 * `pgid === pid`).
 */
export function runOneShot(request: OneShotRequest): Promise<OneShotResult> {
  return new Promise((resolve) => {
    // An already-cancelled request never costs a process at all — a second click arrives after the first
    // was aborted, and the replaced request should not spawn on its way out.
    if (request.signal?.aborted) {
      resolve({ ok: false, reason: 'cancelled', detail: 'Cancelled.' });
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(request.command, request.args, {
        cwd: request.cwd,
        env: { ...process.env, ...request.env },
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({
        ok: false,
        reason: 'spawn',
        detail: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    let stdout = '';
    let stderr = '';
    let settled = false;
    let abandoned: 'timeout' | 'cancelled' | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let onAbort: () => void;

    const finish = (result: OneShotResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (onAbort) request.signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };

    // SIGTERM first: pi handles it and can exit cleanly. The pid only, never `-pid`, because this child
    // is attached to the extension host's own group.
    const kill = (): void => {
      try {
        child.kill('SIGTERM');
      } catch {
        return;
      }
      const harder = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Already gone.
        }
      }, KILL_GRACE_MS);
      harder.unref?.();
    };

    timer = setTimeout(() => {
      abandoned = 'timeout';
      kill();
    }, request.timeoutMs ?? DEFAULT_ONE_SHOT_TIMEOUT_MS);

    onAbort = (): void => {
      abandoned = 'cancelled';
      kill();
    };
    if (request.signal) {
      if (request.signal.aborted) onAbort();
      else request.signal.addEventListener('abort', onAbort);
    }

    child.stdout?.setEncoding('utf-8');
    child.stderr?.setEncoding('utf-8');
    child.stdout?.on('data', (chunk: string) => {
      if (stdout.length < OUTPUT_CEILING) stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < OUTPUT_CEILING) stderr += chunk;
    });
    // A child that dies before the write lands answers with EPIPE; the exit handler names the reason.
    child.stdin?.on('error', () => {});
    child.on('error', (err: Error) => {
      finish({ ok: false, reason: 'spawn', detail: err.message });
    });
    child.on('close', (code) => {
      if (abandoned === 'timeout') {
        finish({
          ok: false,
          reason: 'timeout',
          detail: `No answer within ${Math.round(
            (request.timeoutMs ?? DEFAULT_ONE_SHOT_TIMEOUT_MS) / 1000,
          )} s.`,
        });
        return;
      }
      if (abandoned === 'cancelled') {
        finish({ ok: false, reason: 'cancelled', detail: 'Cancelled.' });
        return;
      }
      const text = stdout.trim();
      if (code !== 0 && !text) {
        finish({
          ok: false,
          reason: 'exit',
          detail: tail(stderr, STDERR_TAIL) || `pi exited with code ${code}`,
        });
        return;
      }
      if (!text) {
        finish({
          ok: false,
          reason: 'empty',
          detail: tail(stderr, STDERR_TAIL) || 'pi answered with nothing.',
        });
        return;
      }
      finish({ ok: true, text, stderr });
    });

    child.stdin?.write(request.input);
    child.stdin?.end();
  });
}
