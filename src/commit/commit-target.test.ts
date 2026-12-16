import { describe, expect, it } from 'vitest';
import { isThinkingLevel, resolveCommitTarget } from './commit-target';

/**
 * What "inherited model" resolves to, in the four states a click can happen in: a setting that names a
 * model, a live child, both (the setting wins — a human asked for a specific model), and neither (pi
 * decides, and the extension says nothing on the command line).
 */

const live = {
  model: { provider: 'local', id: 'qwen3.8-flash-next' },
  thinkingLevel: 'xhigh' as const,
};

describe('resolveCommitTarget — model', () => {
  it('copies the model of the live runtime when nothing is configured', () => {
    const target = resolveCommitTarget({
      configuredModel: '',
      configuredThinking: 'inherit',
      live,
    });
    expect(target.model).toEqual({
      provider: 'local',
      id: 'qwen3.8-flash-next',
    });
    expect(target.modelSource).toBe('runtime');
  });

  it('prefers the configured model, and passes it as a pattern, not as a provider/id pair', () => {
    const target = resolveCommitTarget({
      configuredModel: 'kilo/kilo-auto/free',
      configuredThinking: 'inherit',
      live,
    });
    expect(target.modelPattern).toBe('kilo/kilo-auto/free');
    expect(target.model).toBeUndefined();
    expect(target.modelSource).toBe('setting');
  });

  it('names nothing at all with no setting and no live child', () => {
    const target = resolveCommitTarget({
      configuredModel: '',
      configuredThinking: 'low',
      live: undefined,
    });
    expect(target.model).toBeUndefined();
    expect(target.modelPattern).toBeUndefined();
    expect(target.modelSource).toBe('pi-default');
  });

  it('refuses a half-reported model, which would be a wrong `--model`', () => {
    const target = resolveCommitTarget({
      configuredModel: '',
      configuredThinking: 'low',
      live: { model: { provider: 'local' } },
    });
    expect(target.model).toBeUndefined();
  });
});

describe('resolveCommitTarget — thinking', () => {
  it('inherits the live level only when told to', () => {
    expect(
      resolveCommitTarget({
        configuredModel: '',
        configuredThinking: 'inherit',
        live,
      }).thinking,
    ).toBe('xhigh');
    expect(
      resolveCommitTarget({
        configuredModel: '',
        configuredThinking: 'low',
        live,
      }).thinking,
    ).toBe('low');
  });

  it('says nothing when the level cannot be inherited and none is configured', () => {
    const target = resolveCommitTarget({
      configuredModel: '',
      configuredThinking: 'inherit',
      live: {},
    });
    expect(target.thinking).toBeUndefined();
    expect(target.thinkingSource).toBe('pi-default');
  });

  it('drops a typo rather than sending pi an invalid level', () => {
    const target = resolveCommitTarget({
      configuredModel: '',
      configuredThinking: 'medium-high',
      live,
    });
    expect(target.thinking).toBeUndefined();
  });

  it('accepts every level pi lists', () => {
    for (const level of [
      'off',
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]) {
      expect(isThinkingLevel(level)).toBe(true);
    }
    expect(isThinkingLevel('disabled')).toBe(false);
    expect(isThinkingLevel('inherit')).toBe(false);
  });
});
