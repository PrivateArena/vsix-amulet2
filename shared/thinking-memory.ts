import {
  THINKING_LEVEL_ORDER,
  type ThinkingLevel,
  type ThinkingLevelSetting,
  type ThinkingMemory,
} from './protocol';

export type { ThinkingMemory } from './protocol';

/** The half of a {@link ModelInfo} a model is named by. */
export interface ModelName {
  provider?: string;
  id?: string;
}

/**
 * How one model is written in the memory: pi's own `provider/modelId`, which is also the key of
 * pi's `modelThinkingLevels` — one spelling, so a hand-written entry means what it says.
 *
 * `null` when the runtime has not resolved a model yet or reports an incomplete identity, which
 * is the same thing as "nothing can be remembered about this yet".
 */
export function modelKeyOf(model: ModelName | null | undefined): string | null {
  const provider = model?.provider?.trim();
  const id = model?.id?.trim();
  return provider && id ? `${provider}/${id}` : null;
}

/**
 * The level remembered for one model, or `undefined` when the human never picked one on it — which is
 * the state pi's own settings, the resumed session and the model default are left to answer.
 */
export function rememberedLevel(
  memory: ThinkingMemory,
  model: ModelName | null | undefined,
): ThinkingLevel | undefined {
  const key = modelKeyOf(model);
  return key ? memory[key] : undefined;
}

/**
 * The stored map as the runtime can use it: a plain object of non-empty keys to levels pi knows.
 *
 * Hand-editing is the point of keeping this in `settings.json`, so anything unparseable is dropped
 * rather than thrown at the child — a typo must not decide what the model runs on, and it must not
 * take the chat down with it.
 */
export function parseThinkingMemory(raw: unknown): ThinkingMemory {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const memory: ThinkingMemory = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const name = key.trim();
    if (!name) continue;
    if (
      typeof value === 'string' &&
      (THINKING_LEVEL_ORDER as string[]).includes(value)
    ) {
      memory[name] = value as ThinkingLevel;
    }
  }
  return memory;
}

/** Sort keys so a map Amulet rewrites every pick stays readable in the Settings editor. */
function sorted(memory: ThinkingMemory): ThinkingMemory {
  return Object.fromEntries(
    Object.entries(memory).sort(([a], [b]) => a.localeCompare(b)),
  );
}

/** A copy of {@link memory} with one model's level set; the last pick wins over the earlier one. */
export function withThinkingLevel(
  memory: ThinkingMemory,
  modelKey: string,
  level: ThinkingLevel,
): ThinkingMemory {
  return sorted({ ...memory, [modelKey]: level });
}

/** A copy of {@link memory} with one model's entry gone. */
export function withoutThinkingLevel(
  memory: ThinkingMemory,
  modelKey: string,
): ThinkingMemory {
  const { [modelKey]: dropped, ...rest } = memory;
  void dropped;
  return sorted(rest);
}

/** What {@link chooseThinkingLevel} settled on. */
export type ThinkingChoice =
  | {
      action: 'apply';
      level: ThinkingLevel;
      /** Which setting asked for it, so a log line can say where the level came from. */
      source: 'model' | 'setting';
      /** The model the level was remembered under, when {@link source} is `'model'`. */
      modelKey: string | null;
    }
  | {
      action: 'skip';
      reason: 'nothing-pinned' | 'already-set';
    };

/**
 * The thinking level Amulet should put this child on, or the reason it should say nothing.
 *
 * One rule, asked the same way at every point the model or the session can have moved underneath
 * us: the level remembered for **this exact model** wins, then the global `amulet.thinkingLevel`,
 * then nothing at all — which leaves pi's `modelThinkingLevels`, its `defaultThinkingLevel`, the
 * resumed session file and the model default in charge, exactly as before this feature.
 *
 * A level the model does not map is still sent: pi clamps it to a neighbour, and a client that
 * re-mapped it first would fight `models.json` and disagree with what the TUI shows.
 */
export function chooseThinkingLevel(args: {
  memory: ThinkingMemory;
  model: ModelName | null | undefined;
  /** `amulet.thinkingLevel`; `'disabled'` (or absent) means the human pinned nothing globally. */
  setting?: ThinkingLevelSetting;
  /** The level the child reports right now, when anything has applied one. */
  current?: ThinkingLevel | null;
}): ThinkingChoice {
  const modelKey = modelKeyOf(args.model);
  const remembered = rememberedLevel(args.memory, args.model);
  const pinned =
    args.setting && args.setting !== 'disabled' ? args.setting : undefined;
  const wanted = remembered ?? pinned;
  if (!wanted) return { action: 'skip', reason: 'nothing-pinned' };
  if (args.current === wanted) return { action: 'skip', reason: 'already-set' };
  return {
    action: 'apply',
    level: wanted,
    source: remembered ? 'model' : 'setting',
    modelKey,
  };
}
