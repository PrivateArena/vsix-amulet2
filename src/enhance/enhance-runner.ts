/**
 * One enhancement request in, one rewritten prompt out, with the child's activity on the way.
 *
 * The commit feature's `runOneShot` cannot serve the Prompt Enhancer because of one flag pair:
 * `-p` writes only the *final* assistant text and nothing else, while the enhancer dialog promises
 * to show what the child is doing (and Level 2 really does do something — it reads files).
 * `--mode json` is the switch that fits: verified against a live pi 1.10.0 child, a one-shot
 * invocation runs the full agent loop, streams every session event as a JSON line, and exits by
 * itself — reading the prompt from **stdin** exactly like `-p` does, so the draft never lands in
 * `ps`. The same no-side-effect guarantees apply as for a commit message — `--no-session` leaves no
 * session file, `--no-extensions` means no permission gate to park the run, and nothing about the
 * live child or its prompt cache is touched.
 *
 * Level 2 is the reason the allowlist flag matters: `--tools read,grep,find,ls` replaces pi's
 * defaults (`read`, `bash`, `edit`, `write`), so the child can ground the rewrite in real files
 * and still cannot run a command or touch a byte. `--no-mcp` rides along because the allowlist
 * documentation is explicit that MCP tools survive an allowlist unless an `mcp__` entry names it —
 * a prompt polish must not open somebody's MCP connections.
 *
 * This file only forwards what the child itself reported: the raw events are condensed here into
 * `shared/enhance.ts`'s `EnhanceEvent`s, so the webview never parses a `tool_execution_*` payload,
 * and full tool results (a whole file body) stop at the host.
 */

import { spawn } from 'node:child_process';
import { normalizeContent } from '../../shared/blocks';
import type { EnhanceLevel, EnhanceResult } from '../../shared/enhance';
import type { EnhanceEvent } from '../../shared/enhance';
import type { ThinkingLevel } from '../../shared/protocol';
import { attachJsonlLineReader } from '../rpc/jsonl';
import type { ModelRef } from '../runtime/pi-oneshot';

/** Options for {@link buildEnhanceArgs} — the argv half, kept separate so it can be pinned. */
export interface EnhanceArgsOptions {
  /** The rewrite instructions for this level, sent as the system prompt. */
  systemPrompt: string;
  /** A model exactly as a live runtime reported it (`--provider p --model id`). */
  model?: ModelRef;
  /** Free-text model pattern from `amulet.enhanceModel`, handed to `--model` verbatim. */
  modelPattern?: string;
  /** Thinking level for this one request; pi clamps it to what the model maps. */
  thinking?: ThinkingLevel;
  /** Level 2 trades `--no-tools` for a read-only file toolset. */
  level: EnhanceLevel;
  /** Load the user's pi packages anyway (`amulet.enhanceLoadExtensions`). */
  loadExtensions?: boolean;
}

/** The read-only toolset Level 2 may use. No `bash`: a polish must not run the project's code. */
export const ENHANCE_L2_TOOLS = 'read,grep,find,ls';

/** The argv (after the binary) for one enhancement request. Exported so it can be pinned. */
export function buildEnhanceArgs(options: EnhanceArgsOptions): string[] {
  const args = ['--mode', 'json', '--no-session'];
  if (!options.loadExtensions) args.push('--no-extensions');
  if (options.level === 2) {
    args.push('--tools', ENHANCE_L2_TOOLS);
  } else {
    args.push('--no-tools');
  }
  // MCP tools survive a `--tools` allowlist unless `mcp__` is named: cut them at the source.
  args.push(
    '--no-mcp',
    '--no-skills',
    '--no-prompt-templates',
    '--no-context-files',
  );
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

/** How long each level gets before its child is killed — a cancel is always available before that. */
export const ENHANCE_TIMEOUT_MS: Record<EnhanceLevel, number> = {
  1: 120_000,
  2: 300_000,
};

/** How long a SIGTERM gets before the child is killed outright. */
const KILL_GRACE_MS = 2_000;

/** How much of the tail of stderr is kept for the sentence the human sees. */
const STDERR_TAIL = 400;

/** How often buffered text deltas are handed over — one postMessage per token would be a flood. */
const TEXT_FLUSH_MS = 120;

/**
 * One line naming what a call is about: a path, a pattern (with its path), a command. Condensed
 * host-side so the dialog never sees arguments, and so a long `grep` pattern cannot stretch a row.
 */
export function condenseToolTarget(
  args: Record<string, unknown> | undefined,
): string {
  const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
  const pattern = text(args?.pattern) || text(args?.query);
  const path = text(args?.path);
  let out = pattern && path ? `${pattern} in ${path}` : pattern || path;
  if (!out) {
    for (const v of Object.values(args ?? {})) {
      out = text(v);
      if (out) break;
    }
  }
  out = out.replace(/\s*\n\s*/g, ' ');
  return out.length > 120 ? `${out.slice(0, 117)}…` : out;
}

export interface EnhanceRunRequest {
  /** Resolved pi executable (or, in a test, any program that prints session-shaped JSON lines). */
  command: string;
  args: string[];
  cwd: string;
  /** The labelled draft, written to stdin — never argv, so `ps` never shows a private prompt. */
  prompt: string;
  /** Merged over `process.env`, exactly like `RpcProcess`. */
  env?: Record<string, string | undefined>;
  /** Ceiling on the whole run. Default: {@link ENHANCE_TIMEOUT_MS} for the level. */
  timeoutMs?: number;
  /** Abandon the child: the dialog's Stop button, a closed dialog, a disposed surface. */
  signal?: AbortSignal;
  /** Which level ran, used only for the default timeout. */
  level: EnhanceLevel;
  /** Condensed activity, in order. Text deltas arrive batched; tool rows are upserted by call id. */
  onEvent: (event: EnhanceEvent) => void;
}

/** The joined text blocks of a message payload, via the shared normalizer (never raw `content`). */
function textOf(message: unknown): string {
  const msg = (message ?? {}) as { role?: string; content?: unknown };
  if (msg.role !== 'assistant') return '';
  return normalizeContent(msg.content)
    .flatMap((b) => (b.type === 'text' ? [b.text] : []))
    .join('');
}

/**
 * Run one enhancement child and answer like `runOneShot`: never rejecting, every failure a
 * tagged reason. The child is killed by pid and never by process group — it is spawned attached,
 * so a group signal would reach the extension host itself (AGENTS.md: `pgid === pid`).
 */
export function runEnhance(request: EnhanceRunRequest): Promise<EnhanceResult> {
  return new Promise((resolve) => {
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

    const timeoutMs =
      request.timeoutMs ?? ENHANCE_TIMEOUT_MS[request.level] ?? 120_000;
    let stderr = '';
    let settled = false;
    /** Why the child was killed, if it was: the close handler names the outcome from it. */
    let killed: { reason: 'timeout' | 'cancelled' } | undefined;
    /** Text of the message currently streaming, so `text-end` and `message_end` agree. */
    let openText: string | null = null;
    /** The newest assistant message's text — the answer, if the run ever got one. */
    let lastText = '';
    let pendingDelta = '';
    let flushTimer: ReturnType<typeof setTimeout> | undefined;

    const flushText = (): void => {
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      if (pendingDelta) {
        const delta = pendingDelta;
        pendingDelta = '';
        request.onEvent({ kind: 'text-delta', delta });
      }
    };

    const finish = (result: EnhanceResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (flushTimer) clearTimeout(flushTimer);
      if (request.signal && onAbort)
        request.signal.removeEventListener('abort', onAbort);
      resolve(result);
    };

    // SIGTERM first: pi handles it and can exit cleanly. The pid only, never `-pid`.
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

    const timer = setTimeout(() => {
      killed = { reason: 'timeout' };
      kill();
    }, timeoutMs);

    const onAbort = (): void => {
      killed = { reason: 'cancelled' };
      kill();
    };
    if (request.signal) {
      if (request.signal.aborted) onAbort();
      else request.signal.addEventListener('abort', onAbort);
    }

    const noteEvent = (event: EnhanceEvent): void => {
      try {
        request.onEvent(event);
      } catch {
        // A dead surface must not orphan a child: the run continues to its own timeout/cancel path.
      }
    };

    const handleLine = (line: string): void => {
      let event: {
        type?: string;
        role?: string;
        message?: unknown;
        assistantMessageEvent?: { type?: string; delta?: unknown };
        toolCallId?: string;
        toolName?: string;
        args?: Record<string, unknown>;
        durationMs?: number;
        isError?: boolean;
      };
      try {
        event = JSON.parse(line);
      } catch {
        return; // A non-JSON stdout line (a stray log) is not an event.
      }
      switch (event.type) {
        case 'message_start': {
          // No row is opened here: a tool-call-only message would paint an empty one. The first
          // `text_delta` opens the row (the delta branch below emits the paired `text-start`).
          break;
        }
        case 'message_update': {
          const aev = event.assistantMessageEvent;
          if (aev?.type === 'text_delta' && typeof aev.delta === 'string') {
            if (openText === null) {
              openText = '';
              noteEvent({ kind: 'text-start' });
            }
            openText += aev.delta;
            pendingDelta += aev.delta;
            if (!flushTimer) {
              flushTimer = setTimeout(flushText, TEXT_FLUSH_MS);
              flushTimer.unref?.();
            }
          }
          break;
        }
        case 'message_end': {
          const text = textOf(event.message);
          if (openText !== null) {
            flushText();
            openText = null;
            noteEvent({ kind: 'text-end' });
          }
          // `message_end` is the authoritative payload: prefer it over the accumulated deltas.
          if (text) lastText = text;
          break;
        }
        case 'tool_execution_start': {
          if (openText !== null) {
            flushText();
            openText = null;
            noteEvent({ kind: 'text-end' });
          }
          noteEvent({
            kind: 'tool',
            callId: event.toolCallId ?? '?',
            name: event.toolName ?? 'tool',
            target: condenseToolTarget(event.args),
            state: 'running',
          });
          break;
        }
        case 'tool_execution_end': {
          noteEvent({
            kind: 'tool',
            callId: event.toolCallId ?? '?',
            name: event.toolName ?? 'tool',
            target: '',
            state: event.isError ? 'error' : 'done',
            endedAt: Date.now(),
            durationMs: event.durationMs,
          });
          break;
        }
        default:
          break;
      }
    };

    const detachReader = attachJsonlLineReader(child.stdout!, handleLine);
    child.stderr?.setEncoding('utf-8');
    child.stderr?.on('data', (chunk: string) => {
      if (stderr.length < 64 * 1024) stderr += chunk;
    });
    // A child that dies before the write lands answers with EPIPE; the exit handler names the reason.
    child.stdin?.on('error', () => {});
    child.on('error', (err: Error) => {
      detachReader();
      finish({ ok: false, reason: 'spawn', detail: err.message });
    });
    child.on('close', (code) => {
      detachReader();
      flushText();
      if (killed) {
        finish({
          ok: false,
          reason: killed.reason,
          detail:
            killed.reason === 'timeout'
              ? `No answer within ${Math.round(timeoutMs / 1000)} s.`
              : 'Cancelled.',
        });
        return;
      }
      const tail = stderr
        .trim()
        .slice(-STDERR_TAIL)
        .replace(/\s*\n\s*/g, ' · ');
      if (!lastText) {
        if (code !== 0) {
          finish({
            ok: false,
            reason: 'exit',
            detail: tail || `pi exited with code ${code}`,
          });
          return;
        }
        finish({
          ok: false,
          reason: 'empty',
          detail: tail || 'pi answered with nothing.',
        });
        return;
      }
      finish({ ok: true, text: lastText });
    });

    child.stdin?.write(request.prompt);
    child.stdin?.end();
  });
}
