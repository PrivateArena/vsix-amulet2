import { describe, expect, it } from 'vitest';
import type { ModelInfo } from '../../../../../shared/protocol';
import {
  effectiveThinkingLevelOf,
  hasSamplingConfiguration,
  hasThinkingConfiguration,
  reasoningMapOf,
  samplingEntriesOf,
  samplingPresetsOf,
} from './thinking-config';

const model: ModelInfo = {
  id: 'mistral-5-nano',
  name: 'Mistral 5 Nano',
  provider: 'local',
  reasoning: true,
  contextWindow: 1_048_576,
  maxTokens: 128_000,
  samplingParams: {
    temperature: 1,
    top_p: 1,
    min_p: 0.005,
  },
  samplingParamsByThinkingLevel: {
    low: { temperature: 0.6 },
    high: { temperature: 0.6, top_p: 0.9 },
    xhigh: {
      temperature: 1,
      top_p: 0.95,
      top_k: 20,
      '==NOTE': 'trying out 0.6 from 1.0',
    },
  },
  thinkingLevelMap: {
    minimal: null,
    low: 'low',
    medium: 'high',
    high: 'high',
    xhigh: 'max',
    max: 'max',
  },
};

describe('samplingPresetsOf', () => {
  it('merges level overrides with the model default and marks the current level', () => {
    const presets = samplingPresetsOf(model, 'high');
    expect(presets.find((preset) => preset.id === 'default')).toMatchObject({
      label: 'Model default',
      current: false,
      values: [
        { key: 'temperature', value: '1' },
        { key: 'top_p', value: '1' },
        { key: 'min_p', value: '0.005' },
      ],
    });
    expect(presets.find((preset) => preset.id === 'high')).toMatchObject({
      label: 'High',
      current: true,
      values: [
        { key: 'temperature', value: '0.6' },
        { key: 'top_p', value: '0.9' },
        { key: 'min_p', value: '0.005' },
      ],
    });
  });

  it('keeps a current-level fallback when no level override exists', () => {
    const presets = samplingPresetsOf(
      { ...model, samplingParamsByThinkingLevel: undefined },
      'low',
    );
    expect(presets.map((preset) => preset.id)).toEqual(['default', 'low']);
    expect(presets[1]).toMatchObject({ current: true });
    expect(presets[1].values).toEqual(samplingEntriesOf(model.samplingParams));
  });

  it('uses the clamped off preset when no level is applied', () => {
    const presets = samplingPresetsOf(model, null);
    expect(presets.find((preset) => preset.id === 'off')).toMatchObject({
      current: true,
    });
    expect(presets.find((preset) => preset.id === 'default')?.current).toBe(
      false,
    );
  });

  it('clamps an unsupported level before choosing its sampling overrides', () => {
    const clamped = {
      ...model,
      thinkingLevelMap: {
        ...model.thinkingLevelMap,
        high: null,
        xhigh: null,
        max: null,
      },
      samplingParamsByThinkingLevel: {
        ...model.samplingParamsByThinkingLevel,
        medium: { temperature: 0.7 },
      },
    };
    expect(effectiveThinkingLevelOf(clamped, 'high')).toBe('medium');
    expect(
      samplingPresetsOf(clamped, 'high').find(
        (preset) => preset.id === 'medium',
      ),
    ).toMatchObject({
      current: true,
      values: expect.arrayContaining([{ key: 'temperature', value: '0.7' }]),
    });
    expect(
      effectiveThinkingLevelOf({ ...model, reasoning: false }, 'high'),
    ).toBe('off');
  });
});

describe('samplingEntriesOf', () => {
  it('keeps useful falsy values and ignores comment keys', () => {
    expect(
      samplingEntriesOf({
        temperature: 0,
        top_p: false,
        stop: ['one', 'two'],
        response_format: { type: 'json_object' },
        '==NOTE': 'not a sampling value',
      }),
    ).toEqual([
      { key: 'temperature', value: '0' },
      { key: 'top_p', value: 'false' },
      { key: 'stop', value: '["one","two"]' },
      { key: 'response_format', value: '{"type":"json_object"}' },
    ]);
  });
});

describe('model configuration detection', () => {
  it('recognizes sampling values but not a file containing only comments', () => {
    expect(hasSamplingConfiguration(model)).toBe(true);
    expect(
      hasSamplingConfiguration({
        ...model,
        samplingParams: undefined,
        samplingParamsByThinkingLevel: { high: { '==NOTE': 'note' } },
      }),
    ).toBe(false);
    expect(hasSamplingConfiguration(null)).toBe(false);
    expect(
      hasThinkingConfiguration({
        id: 'limits-only',
        name: 'Limits only',
        provider: 'local',
        contextWindow: 1000,
      }),
    ).toBe(true);
    expect(
      hasThinkingConfiguration({
        ...model,
        samplingParams: undefined,
        samplingParamsByThinkingLevel: undefined,
      }),
    ).toBe(true);
  });
});

describe('reasoningMapOf', () => {
  it('shows unsupported levels and non-identity provider mappings', () => {
    expect(reasoningMapOf(model)).toEqual([
      { level: 'minimal', mapped: null },
      { level: 'medium', mapped: 'high' },
      { level: 'xhigh', mapped: 'max' },
    ]);
  });
});
