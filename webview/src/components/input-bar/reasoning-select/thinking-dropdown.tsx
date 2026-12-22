import { useCallback } from 'react';
import {
  LuBrain,
  LuChevronDown,
  LuChevronUp,
  LuCircleSlash,
  LuEraser,
  LuPower,
} from 'react-icons/lu';
import { actions } from '../../../apis/actions';
import {
  FALLBACK_THINKING_LEVELS,
  THINKING_LEVEL_ORDER,
  thinkingLabel,
} from '../../../constants/thinking-level';
import { useChatState } from '../../../contexts/chat-context';
import { useRememberedThinking } from '../../../stores/thinking-memory-store';
import type { ThinkingLevel } from '../../../../../shared/protocol';
import { modelKeyOf } from '../../../../../shared/thinking-memory';
import { Button } from '../../ui/button';
import { Menu, MenuItem } from '../../ui/menu-item';
import { Tooltip } from '../../ui/tooltip';
import { hasThinkingConfiguration } from './thinking-config';
import { ThinkingHoverCard } from './thinking-hover-card';
import './thinking-dropdown.scss';

/**
 * Pi's canonical order, with anything the harness invents appended as-is. pi
 * returns non-contiguous lists (unmapped levels are dropped), so sorting by the
 * canonical index — not by array position — is what keeps the picker monotonic.
 */
function orderLevels(levels: ThinkingLevel[]): ThinkingLevel[] {
  const unique = [...new Set(levels)];
  const known = THINKING_LEVEL_ORDER.filter((l) => unique.includes(l));
  const extra = unique.filter((l) => !THINKING_LEVEL_ORDER.includes(l));
  return [...known, ...extra];
}

/**
 * The rows of the picker: the level the runtime reports as current (or the "Disabled" row when it
 * reports none), every level the model offers, and — topmost — the control that forgets what is
 * remembered for this model.
 *
 * A separate function because the order is the whole design: the list is built weakest-first and then
 * reversed, so what goes in last is what the human sees first, and only a function says which of those
 * a row means.
 */
export function thinkingMenuItems(args: {
  levels: ThinkingLevel[];
  /** The level the runtime reports, or null when it reports none. */
  value: ThinkingLevel | null;
  /** Whether anything has reached the webview from the runtime yet. */
  known: boolean;
  /** The level `amulet.thinkingByModel` holds for this model, which is what "Forget" would undo. */
  remembered?: ThinkingLevel;
}): MenuItem[] {
  const { levels, value, known, remembered } = args;
  return [
    // `levels` is ascending and the menu renders upward, so this lands bottom-most.
    ...(known && value == null
      ? [
          {
            label: thinkingLabel(null),
            icon: LuCircleSlash,
            onSelect: () => {},
            kind: 'toggle' as const,
            checked: true,
          },
        ]
      : []),
    ...levels.map((level) => ({
      label: thinkingLabel(level),
      icon: level === 'off' ? LuPower : LuBrain,
      onSelect: () => {
        if (level !== value) actions.setThinkingLevel(level);
      },
      kind: 'toggle' as const,
      checked: level === value,
    })),
    // Last in the list, so the reverse puts it at the top: an action on the memory, not one more
    // level to choose.
    ...(remembered
      ? [
          {
            label: 'Forget thinking level',
            id: 'forget',
            icon: LuEraser,
            onSelect: () => actions.forgetThinkingLevel(),
          },
        ]
      : []),
  ].reverse();
}

export function ReasoningSelect() {
  const {
    thinkingLevel: value,
    thinkingLevels,
    session,
    models,
  } = useChatState();
  // Nothing has reached the webview from the runtime yet: we cannot claim the
  // level is disabled, only that we do not know it.
  const known = session != null || value != null;

  // The model the runtime reported, in the spelling `amulet.thinkingByModel` uses, and what that map
  // holds for it. It is shown because a level that arrived on its own reads as a glitch unless
  // something names where it came from — and the same name is what **Forget thinking level** undoes.
  const modelKey = modelKeyOf(session?.model);
  const currentModel =
    (models ?? []).find(
      (model) =>
        model.provider === session?.model?.provider &&
        model.id === session?.model?.id,
    ) ??
    session?.model ??
    null;
  const showConfig =
    known && currentModel != null && hasThinkingConfiguration(currentModel);
  const remembered = useRememberedThinking(session?.model);
  const shownBecauseRemembered = remembered != null && remembered === value;

  const raw =
    thinkingLevels.length > 0 ? thinkingLevels : FALLBACK_THINKING_LEVELS;
  // The runtime can report a level the (stale) capability list lacks — keep it,
  // and let `orderLevels` place it rather than bolting it on at the end.
  const levels = orderLevels(
    value && !raw.includes(value) ? [...raw, value] : raw,
  );

  const items = thinkingMenuItems({ levels, value, known, remembered });

  const currentLabel = known ? thinkingLabel(value) : '…';
  // Re-ask the runtime on open; pi offers no model-changed event, so this is the
  // cheap guarantee that the list matches the model that is actually loaded.
  const refresh = useCallback(() => actions.requestThinkingLevels(), []);

  return (
    <Menu
      items={items}
      id="thinking-level-menu"
      onOpen={refresh}
      triggerIcon={known && value == null ? LuCircleSlash : LuBrain}
      label={`Thinking: ${currentLabel}`}
      side="top-left"
      align="start"
      trigger={({ ref, triggerProps, open }) => {
        const triggerTitle = !known
          ? 'Waiting for the pi runtime…'
          : value == null
            ? 'No thinking level applied — using the pi and model defaults'
            : shownBecauseRemembered
              ? `Thinking level: ${currentLabel} — remembered for ${modelKey}`
              : `Thinking level: ${currentLabel}`;
        const button = (
          <Button
            ref={ref}
            variant="trigger"
            id="thinking-level"
            aria-label={showConfig ? triggerTitle : currentLabel}
            aria-haspopup="menu"
            startIcon={() =>
              known && value == null ? <LuCircleSlash /> : <LuBrain />
            }
            endIcon={!open ? LuChevronUp : LuChevronDown}
            title={showConfig ? undefined : triggerTitle}
            {...triggerProps}>
            {currentLabel}
          </Button>
        );
        return (
          <Tooltip
            side="top"
            align="start"
            gap={8}
            disabled={!showConfig || open}
            content={
              showConfig && currentModel ? (
                <ThinkingHoverCard
                  model={currentModel}
                  value={value}
                  rememberedFor={shownBecauseRemembered ? modelKey : null}
                />
              ) : null
            }>
            {button}
          </Tooltip>
        );
      }}
    />
  );
}
