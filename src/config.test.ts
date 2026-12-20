import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLastModel } from './config';

const vscodeMock = vi.hoisted(() => ({
  inspect: vi.fn(),
  update: vi.fn(),
}));

vi.mock('vscode', () => ({
  workspace: {
    getConfiguration: () => ({
      inspect: vscodeMock.inspect,
      update: vscodeMock.update,
    }),
  },
  ConfigurationTarget: { Global: 'global' },
}));

describe('setLastModel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vscodeMock.inspect.mockReturnValue({ globalValue: undefined });
    vscodeMock.update.mockResolvedValue(undefined);
  });

  it('writes the picked model to the global application setting', async () => {
    await expect(setLastModel(' local/qwen3.8-flash-next ')).resolves.toBe(
      true,
    );

    expect(vscodeMock.update).toHaveBeenCalledWith(
      'lastModel',
      'local/qwen3.8-flash-next',
      'global',
    );
  });

  it('does not rewrite an unchanged global value', async () => {
    vscodeMock.inspect.mockReturnValue({
      globalValue: 'local/qwen3.8-flash-next',
    });

    await expect(setLastModel('local/qwen3.8-flash-next')).resolves.toBe(false);
    expect(vscodeMock.update).not.toHaveBeenCalled();
  });

  it('does not write an empty model identity', async () => {
    await expect(setLastModel('  ')).resolves.toBe(false);
    expect(vscodeMock.update).not.toHaveBeenCalled();
  });
});
