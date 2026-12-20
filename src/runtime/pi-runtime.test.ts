import { describe, expect, it } from 'vitest';
import type { PiConfig } from '../config';
import type { ModelInfo, SessionState } from '../../shared/protocol';
import { PiRuntime, type Logger } from './pi-runtime';

function config(lastModel: string): PiConfig {
  return {
    binaryPath: 'pi',
    agentDir: '',
    defaultModel: '',
    lastModel,
    thinkingLevel: 'disabled',
    autoCompact: true,
    autoRetry: true,
    expandThinking: false,
    expandSubagent: false,
    preserveLineBreaks: true,
    privacyMode: false,
    privacyRules: [],
    thinkingByModel: {},
    contextEditing: true,
    extraArgs: [],
  };
}

function model(provider: string, id: string): ModelInfo {
  return { provider, id, name: id };
}

function state(current: ModelInfo): SessionState {
  return {
    model: current,
    isStreaming: false,
    isCompacting: false,
    steeringMode: 'off',
    followUpMode: 'off',
    autoCompactionEnabled: true,
    messageCount: 0,
    pendingMessageCount: 0,
  };
}

const logger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  show: () => undefined,
};

function runtimeWith(client: object, lastModel: string): PiRuntime {
  const runtime = new PiRuntime(process.cwd(), () => config(lastModel), logger);
  Object.assign(runtime, { client });
  return runtime;
}

function fakeClient(
  cliModel: ModelInfo,
  remembered: ModelInfo,
  cancelled = false,
) {
  let current = cliModel;
  const calls: string[] = [];
  const client = {
    running: true,
    newSession: async () => {
      calls.push('newSession');
      current = cliModel;
      return { cancelled };
    },
    getState: async () => state(current),
    getAvailableModels: async () => {
      calls.push('getAvailableModels');
      return [remembered];
    },
    setModel: async (provider: string, id: string) => {
      calls.push(`setModel:${provider}/${id}`);
      current = model(provider, id);
      return current;
    },
  };
  return { client, calls, current: () => current };
}

describe('PiRuntime newSession model memory', () => {
  it('reapplies a remembered pick made after the child started', async () => {
    const remembered = model('local', 'remembered');
    const fake = fakeClient(model('local', 'cli-default'), remembered);
    const runtime = runtimeWith(fake.client, 'local/remembered');

    await runtime.newSession();

    expect(fake.calls).toContain('setModel:local/remembered');
    expect(fake.current().id).toBe('remembered');
  });

  it('does not send another model change when the new session already has it', async () => {
    const remembered = model('local', 'remembered');
    const fake = fakeClient(remembered, remembered);
    const runtime = runtimeWith(fake.client, 'local/remembered');

    await runtime.newSession();

    expect(fake.calls).not.toContain('getAvailableModels');
    expect(fake.calls.some((call) => call.startsWith('setModel:'))).toBe(false);
  });

  it('leaves a cancelled session replacement alone', async () => {
    const remembered = model('local', 'remembered');
    const fake = fakeClient(model('local', 'cli-default'), remembered, true);
    const runtime = runtimeWith(fake.client, 'local/remembered');

    await runtime.newSession();

    expect(fake.calls.some((call) => call.startsWith('setModel:'))).toBe(false);
  });
});
