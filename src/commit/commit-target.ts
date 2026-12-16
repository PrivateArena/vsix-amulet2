/**
 * Which model and which thinking level a generation request runs on.
 *
 * "Inherited" is the default, and a running child is the only honest answer to that question: the model
 * may have been changed since spawn by `/model`, by a resume, or by the runtime's own fallback, and
 * `get_state` is what the chat is really using. So the resolution order is
 *
 *  1. `amulet.commitModel` when it is set — a named model overrides everything, including a live child;
 *  2. the model of the live runtime for this repository, when there is one (`get_state`);
 *  3. nothing at all, and pi decides — which means the same thing the user's own `pi` command would do
 *     (the CLI's default, then `~/.pi/agent/settings.json`), which is the correct answer for a fresh
 *     window where the chat has never been opened.
 *
 * The thinking level has the same shape: `amulet.commitThinkingLevel` (default `low`) unless it says
 * `inherit`, in which case the live child's level is copied. Lowering it is the efficiency lever, and it
 * is the *only* sampling knob this feature touches on purpose: pi already merges a model's
 * `samplingParamsByThinkingLevel` from `models.json` for the level a request settles on, so asking for a
 * level gets the temperature, `top_p` and `top_k` the model's owner chose for it. Hardcoding a
 * temperature here would fight that file and be wrong for every model but one.
 */

import {
  THINKING_LEVEL_ORDER,
  type ThinkingLevel,
} from '../../shared/protocol';
import type { ModelRef } from '../runtime/pi-oneshot';

/** `inherit` is an extension-side value, never sent to pi: the live child's level is used instead. */
export type CommitThinkingSetting = 'inherit' | ThinkingLevel;

/** What a live runtime reported, in the loose shape `get_state` answers with. */
export interface LiveModelState {
  model?: { provider?: string; id?: string } | null;
  thinkingLevel?: ThinkingLevel;
}

export interface CommitTarget {
  /** Exact provider+id pair, from a live runtime. */
  model?: ModelRef;
  /** A user-written model pattern, from `amulet.commitModel`. */
  modelPattern?: string;
  /** The level to pass to `--thinking`, when there is one to pass. */
  thinking?: ThinkingLevel;
  /** Which source answered each half, for the log line a debugging human reads. */
  modelSource: 'setting' | 'runtime' | 'pi-default';
  thinkingSource: 'setting' | 'runtime' | 'pi-default';
}

/** Whether {@link value} is a level pi would accept (its own list, not a guess). */
export function isThinkingLevel(value: string): value is ThinkingLevel {
  return (THINKING_LEVEL_ORDER as string[]).includes(value);
}

/**
 * Decide the request's model and level.
 *
 * An unparseable setting never blocks a commit message: `amulet.commitThinkingLevel` is checked against
 * pi's level list and a wrong value falls back to "say nothing", which leaves the decision to pi rather
 * than to a typo.
 */
export function resolveCommitTarget(options: {
  configuredModel: string;
  configuredThinking: string;
  live?: LiveModelState | null;
}): CommitTarget {
  const target: CommitTarget = {
    modelSource: 'pi-default',
    thinkingSource: 'pi-default',
  };
  const pattern = (options.configuredModel ?? '').trim();
  if (pattern) {
    target.modelPattern = pattern;
    target.modelSource = 'setting';
  } else {
    const provider = options.live?.model?.provider?.trim() ?? '';
    const id = options.live?.model?.id?.trim() ?? '';
    if (provider && id) {
      target.model = { provider, id };
      target.modelSource = 'runtime';
    }
  }
  const configured = (options.configuredThinking ?? 'inherit').trim();
  if (configured === 'inherit') {
    const level = options.live?.thinkingLevel;
    if (level) {
      target.thinking = level;
      target.thinkingSource = 'runtime';
    }
  } else if (isThinkingLevel(configured)) {
    target.thinking = configured;
    target.thinkingSource = 'setting';
  }
  return target;
}
