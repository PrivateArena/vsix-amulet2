import type { ModelInfo, ThinkingLevel } from '../../../../../shared/protocol';
import {
  THINKING_LEVEL_ORDER,
  thinkingLabel,
} from '../../../constants/thinking-level';

export interface SamplingEntry {
  key: string;
  value: string;
}

export interface SamplingPreset {
  id: string;
  label: string;
  values: SamplingEntry[];
  current: boolean;
}

export interface ReasoningMapEntry {
  level: string;
  mapped: string | null;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function formatValue(value: unknown): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value === 'string' || typeof value === 'boolean') {
    return value === '' ? '""' : String(value);
  }
  if (value === null) return 'null';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value) ?? null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Read displayable sampling values and ignore hand-written comment keys such as ==NOTE. */
export function samplingEntriesOf(params: unknown): SamplingEntry[] {
  const record = recordOf(params);
  if (!record) return [];
  return Object.entries(record).flatMap(([key, value]) => {
    if (key.startsWith('==')) return [];
    const formatted = formatValue(value);
    return formatted == null ? [] : [{ key, value: formatted }];
  });
}

export function hasSamplingConfiguration(
  model: ModelInfo | null | undefined,
): boolean {
  if (!model) return false;
  if (samplingEntriesOf(model.samplingParams).length > 0) return true;
  const byLevel = recordOf(model.samplingParamsByThinkingLevel);
  return (
    byLevel != null &&
    Object.values(byLevel).some(
      (params) => samplingEntriesOf(params).length > 0,
    )
  );
}

/** Return the levels pi can use for this model. */
function supportedThinkingLevels(model: ModelInfo): ThinkingLevel[] {
  if (!model.reasoning) return ['off'];
  const map = recordOf(model.thinkingLevelMap);
  return THINKING_LEVEL_ORDER.filter((level) => {
    const mapped = map?.[level];
    if (mapped === null) return false;
    if (level === 'xhigh' || level === 'max') return mapped !== undefined;
    return true;
  });
}

/** Mirror pi's clamp before selecting the sampling overrides for a request. */
export function effectiveThinkingLevelOf(
  model: ModelInfo,
  value: ThinkingLevel | null,
): ThinkingLevel {
  const available = supportedThinkingLevels(model);
  const requested = value ?? 'off';
  if (available.includes(requested)) return requested;
  const requestedIndex = THINKING_LEVEL_ORDER.indexOf(requested);
  if (requestedIndex === -1) return available[0] ?? 'off';
  for (let i = requestedIndex; i < THINKING_LEVEL_ORDER.length; i++) {
    const candidate = THINKING_LEVEL_ORDER[i];
    if (available.includes(candidate)) return candidate;
  }
  for (let i = requestedIndex - 1; i >= 0; i--) {
    const candidate = THINKING_LEVEL_ORDER[i];
    if (available.includes(candidate)) return candidate;
  }
  return available[0] ?? 'off';
}

export function hasThinkingConfiguration(
  model: ModelInfo | null | undefined,
): boolean {
  if (!model) return false;
  return (
    hasSamplingConfiguration(model) ||
    reasoningMapOf(model).length > 0 ||
    model.contextWindow != null ||
    model.maxTokens != null ||
    typeof model.api === 'string' ||
    model.reasoning != null
  );
}

/**
 * Build the same base-plus-level sampling view that pi uses for a request.
 * A level override replaces the base value with the same key; other base values remain.
 */
export function samplingPresetsOf(
  model: ModelInfo,
  value: ThinkingLevel | null,
): SamplingPreset[] {
  const base = recordOf(model.samplingParams) ?? {};
  const byLevel = recordOf(model.samplingParamsByThinkingLevel) ?? {};
  const effective = effectiveThinkingLevelOf(model, value);
  const configuredLevels = Object.keys(byLevel).filter(
    (level) => recordOf(byLevel[level]) != null,
  );
  const levels = [
    ...THINKING_LEVEL_ORDER.filter((level) => configuredLevels.includes(level)),
    ...configuredLevels.filter(
      (level) => !THINKING_LEVEL_ORDER.includes(level as ThinkingLevel),
    ),
  ];
  if (!levels.includes(effective)) levels.push(effective);
  const orderedLevels = [
    ...THINKING_LEVEL_ORDER.filter((level) => levels.includes(level)),
    ...levels.filter(
      (level) => !THINKING_LEVEL_ORDER.includes(level as ThinkingLevel),
    ),
  ];

  const presets: SamplingPreset[] = [];
  const baseEntries = samplingEntriesOf(base);
  if (baseEntries.length > 0) {
    presets.push({
      id: 'default',
      label: 'Model default',
      values: baseEntries,
      current: false,
    });
  }

  for (const level of orderedLevels) {
    const levelParams = recordOf(byLevel[level]);
    presets.push({
      id: level,
      label: thinkingLabel(level as ThinkingLevel),
      values: samplingEntriesOf({ ...base, ...levelParams }),
      current: effective === level,
    });
  }
  return presets;
}

/** Show only mappings that explain a non-obvious provider effort or an unsupported level. */
export function reasoningMapOf(model: ModelInfo): ReasoningMapEntry[] {
  const map = recordOf(model.thinkingLevelMap);
  if (!map) return [];
  const levels = [
    ...THINKING_LEVEL_ORDER,
    ...Object.keys(map).filter(
      (level) => !THINKING_LEVEL_ORDER.includes(level as ThinkingLevel),
    ),
  ];
  return levels.flatMap<ReasoningMapEntry>((level) => {
    const mapped = map[level];
    if (mapped === null) return [{ level, mapped: null }];
    if (typeof mapped === 'string' && mapped !== level) {
      return [{ level, mapped }];
    }
    return [];
  });
}
