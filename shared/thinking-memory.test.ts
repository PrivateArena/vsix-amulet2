import { describe, expect, it } from 'vitest';
import type { ThinkingMemory } from './protocol';
import {
  chooseThinkingLevel,
  modelKeyOf,
  parseThinkingMemory,
  rememberedLevel,
  withThinkingLevel,
  withoutThinkingLevel,
} from './thinking-memory';

describe('modelKeyOf', () => {
  it('writes a model the way pi names it', () => {
    expect(modelKeyOf({ provider: 'local', id: 'qwen3.8-flash-next' })).toBe(
      'local/qwen3.8-flash-next',
    );
  });

  it('trims, so a padded `models.json` still matches', () => {
    expect(modelKeyOf({ provider: ' local ', id: ' x ' })).toBe('local/x');
  });

  it('refuses a model with no name on both sides', () => {
    expect(modelKeyOf(null)).toBeNull();
    expect(modelKeyOf(undefined)).toBeNull();
    expect(modelKeyOf({ provider: 'local' })).toBeNull();
    expect(modelKeyOf({ id: 'x' })).toBeNull();
    expect(modelKeyOf({ provider: '  ', id: 'x' })).toBeNull();
    expect(modelKeyOf({})).toBeNull();
  });
});

describe('parseThinkingMemory', () => {
  it('keeps the entries a runtime could honour', () => {
    expect(
      parseThinkingMemory({
        'local/a': 'xhigh',
        'local/b': 'off',
      }),
    ).toEqual({ 'local/a': 'xhigh', 'local/b': 'off' });
  });

  it('drops a level pi does not know, including the extension-side `disabled`', () => {
    expect(
      parseThinkingMemory({
        'local/a': 'huge',
        'local/b': 'disabled',
        'local/c': 'low',
      }),
    ).toEqual({ 'local/c': 'low' });
  });

  it('drops junk keys and non-string values instead of throwing', () => {
    expect(
      parseThinkingMemory({
        '': 'low',
        '  ': 'low',
        'local/a': 7,
        'local/b': null,
        'local/c': { level: 'low' },
        'local/d': 'high',
      }),
    ).toEqual({ 'local/d': 'high' });
  });

  it('answers an empty map for anything that is not an object', () => {
    expect(parseThinkingMemory(undefined)).toEqual({});
    expect(parseThinkingMemory('local/a')).toEqual({});
    expect(parseThinkingMemory(['low'])).toEqual({});
    expect(parseThinkingMemory(null)).toEqual({});
  });

  it('accepts an empty key only after trimming it', () => {
    expect(parseThinkingMemory({ ' local/a ': 'low' })).toEqual({
      'local/a': 'low',
    });
  });
});

describe('withThinkingLevel / withoutThinkingLevel', () => {
  it('does not touch the map it was given', () => {
    const before = { 'local/a': 'low' } as const;
    const after = withThinkingLevel(before, 'local/b', 'high');
    expect(before).toEqual({ 'local/a': 'low' });
    expect(after).toEqual({ 'local/a': 'low', 'local/b': 'high' });
  });

  it('replaces the earlier pick for the same model', () => {
    expect(withThinkingLevel({ 'local/a': 'low' }, 'local/a', 'xhigh')).toEqual(
      { 'local/a': 'xhigh' },
    );
  });

  it('sorts keys so a rewritten settings entry stays readable', () => {
    const map = withThinkingLevel(
      withThinkingLevel({ 'zeta/b': 'low' }, 'alpha/a', 'high'),
      'mid/c',
      'off',
    );
    expect(Object.keys(map)).toEqual(['alpha/a', 'mid/c', 'zeta/b']);
  });

  it('forgets one model and keeps the rest', () => {
    expect(
      withoutThinkingLevel({ 'local/a': 'low', 'local/b': 'high' }, 'local/a'),
    ).toEqual({ 'local/b': 'high' });
  });

  it('is content for forgetting a model nobody pinned', () => {
    expect(withoutThinkingLevel({}, 'local/a')).toEqual({});
  });
});

describe('rememberedLevel', () => {
  const memory: ThinkingMemory = { 'local/a': 'low', 'local/b': 'off' };

  it('answers the level of the model asked for', () => {
    expect(rememberedLevel(memory, { provider: 'local', id: 'b' })).toBe('off');
  });

  it('answers undefined for a model nobody picked on, or none at all', () => {
    expect(
      rememberedLevel(memory, { provider: 'local', id: 'c' }),
    ).toBeUndefined();
    expect(rememberedLevel(memory, null)).toBeUndefined();
    // An entry whose model was renamed out from under it is never read as this model's.
    expect(
      rememberedLevel(memory, { provider: 'other', id: 'a' }),
    ).toBeUndefined();
  });
});

describe('chooseThinkingLevel', () => {
  const memory: ThinkingMemory = {
    'local/qwen3.8-flash-next': 'xhigh',
  };
  const flash = { provider: 'local', id: 'qwen3.8-flash-next' };

  it('prefers the remembered level over the global setting', () => {
    expect(
      chooseThinkingLevel({
        memory,
        model: flash,
        setting: 'medium',
        current: 'medium',
      }),
    ).toMatchObject({ action: 'apply', level: 'xhigh', source: 'model' });
  });

  it('sends a remembered `off`, which is a decision and not an absence', () => {
    expect(
      chooseThinkingLevel({
        memory: { 'local/a': 'off' },
        model: { provider: 'local', id: 'a' },
        current: 'medium',
      }),
    ).toMatchObject({ action: 'apply', level: 'off' });
  });

  it('falls back to the global setting for a model that was never picked on', () => {
    expect(
      chooseThinkingLevel({
        memory,
        model: { provider: 'local', id: 'other' },
        setting: 'low',
        current: 'medium',
      }),
    ).toMatchObject({ action: 'apply', level: 'low', source: 'setting' });
  });

  it('says nothing when neither source pinned a level', () => {
    expect(
      chooseThinkingLevel({
        memory,
        // A map that holds another model says nothing about this one.
        model: { provider: 'local', id: 'never-picked-on' },
        setting: 'disabled',
      }),
    ).toEqual({ action: 'skip', reason: 'nothing-pinned' });
    expect(chooseThinkingLevel({ memory: {}, model: flash })).toEqual({
      action: 'skip',
      reason: 'nothing-pinned',
    });
  });

  it('does not send a level the child already reports', () => {
    expect(
      chooseThinkingLevel({
        memory,
        model: flash,
        setting: 'low',
        current: 'xhigh',
      }),
    ).toEqual({ action: 'skip', reason: 'already-set' });
  });

  it('names the model it remembered the level on', () => {
    const choice = chooseThinkingLevel({
      memory,
      model: flash,
      current: 'low',
    });
    expect(choice).toMatchObject({ modelKey: 'local/qwen3.8-flash-next' });
  });

  it('applies the global setting when no model has resolved yet', () => {
    expect(
      chooseThinkingLevel({ memory, model: null, setting: 'high' }),
    ).toMatchObject({ action: 'apply', level: 'high', source: 'setting' });
  });

  it('sends a level the model may not map, because pi owns the clamp', () => {
    expect(
      chooseThinkingLevel({
        memory: { 'local/plain': 'xhigh' },
        model: { provider: 'local', id: 'plain' },
        current: 'medium',
      }),
    ).toMatchObject({ action: 'apply', level: 'xhigh' });
  });
});
