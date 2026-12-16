import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ONE_SHOT_TIMEOUT_MS,
  buildOneShotArgs,
  runOneShot,
  type OneShotRequest,
} from './pi-oneshot';

/**
 * The argv of a throwaway request, and the behaviour of a real child asked to answer like one.
 *
 * The switches are the safety property of the whole feature — no session file, no tools, no extensions,
 * no project context — so they are pinned as text. The runner is tested against real `node` children
 * rather than a mock, because what has to be true is that a hang becomes a timeout, a cancel becomes a
 * dead child, and a child that dies before the write lands does not reject the caller's promise.
 */

/** A `node -e` child: reads stdin, prints an answer, exits. */
const ECHO =
  'let s="";process.stdin.on("data",(c)=>s+=c);process.stdin.on("end",()=>{' +
  'console.log("feat: " + s.trim())});';

const request = (over: Partial<OneShotRequest> = {}): OneShotRequest => ({
  command: process.execPath,
  args: ['-e', ECHO],
  cwd: process.cwd(),
  input: 'the change',
  ...over,
});

describe('buildOneShotArgs', () => {
  it('asks for one answer and takes away every way the child could misbehave', () => {
    const args = buildOneShotArgs({ systemPrompt: 'be terse' });
    expect(args).toContain('-p');
    expect(args).toContain('--no-session');
    expect(args).toContain('--no-tools');
    expect(args).toContain('--no-extensions');
    expect(args).toContain('--no-context-files');
    expect(args).not.toContain('--mode');
  });

  it('leaves the packages off unless the user switched them on', () => {
    expect(buildOneShotArgs({ systemPrompt: 's' })).toContain(
      '--no-extensions',
    );
    const on = buildOneShotArgs({ systemPrompt: 's', loadExtensions: true });
    expect(on).not.toContain('--no-extensions');
    expect(on).toContain('--no-context-files');
  });

  it('names a live runtime model as a provider/id pair, never as a pattern', () => {
    const args = buildOneShotArgs({
      systemPrompt: 's',
      model: { provider: 'kilo', id: 'meta/muse-ember-1.1:free' },
    });
    expect(args).toEqual(
      expect.arrayContaining([
        '--provider',
        'kilo',
        '--model',
        'meta/muse-ember-1.1:free',
      ]),
    );
  });

  it('passes a configured pattern through untouched', () => {
    const args = buildOneShotArgs({
      systemPrompt: 's',
      modelPattern: 'openai/gpt-mini',
    });
    const index = args.indexOf('--model');
    expect(args[index + 1]).toBe('openai/gpt-mini');
    expect(args).not.toContain('--provider');
  });

  it('sets the thinking level and the system prompt', () => {
    const args = buildOneShotArgs({
      systemPrompt: 'the rules',
      thinking: 'low',
    });
    expect(args).toEqual(expect.arrayContaining(['--thinking', 'low']));
    expect(args[args.indexOf('--system-prompt') + 1]).toBe('the rules');
  });
});

describe('runOneShot', () => {
  it('answers with the child stdout, trimmed', async () => {
    const result = await runOneShot(request());
    expect(result).toMatchObject({ ok: true, text: 'feat: the change' });
  });

  it('names a child that could not be started', async () => {
    const result = await runOneShot(
      request({ command: '/nonexistent/pi-binary-that-is-not-here' }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('spawn');
  });

  it('reports a failure with the tail of stderr', async () => {
    const result = await runOneShot(
      request({
        args: [
          '-e',
          'process.stdin.resume();console.error("no credentials for provider");process.exit(1);',
        ],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('exit');
      expect(result.detail).toContain('no credentials');
    }
  });

  it('gives up on a child that never answers', async () => {
    const started = Date.now();
    const result = await runOneShot(
      request({
        args: ['-e', 'process.stdin.resume();setTimeout(() => {}, 30_000);'],
        timeoutMs: 200,
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('timeout');
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('kills the child when the caller aborts, and says so', async () => {
    const controller = new AbortController();
    const running = runOneShot(
      request({
        args: ['-e', 'process.stdin.resume();setTimeout(() => {}, 30_000);'],
        timeoutMs: DEFAULT_ONE_SHOT_TIMEOUT_MS,
        signal: controller.signal,
      }),
    );
    controller.abort();
    const result = await running;
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('cancelled');
  });

  it('never starts work for a signal that was already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runOneShot(
      request({
        args: ['-e', 'process.stdin.resume();setTimeout(() => {}, 30_000);'],
        signal: controller.signal,
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe('cancelled');
  });

  it('survives a child that dies before the prompt is written', async () => {
    const result = await runOneShot(
      request({ args: ['-e', 'process.exit(0);'] }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(['empty', 'exit']).toContain(result.reason);
  });
});
