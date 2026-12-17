import {
  LuChevronDown,
  LuChevronUp,
  LuFileSearch,
  LuTextSelect,
  LuWandSparkles,
} from 'react-icons/lu';
import { enhanceLevelLabel } from '../../../../../shared/enhance';
import { enhance, useEnhanceStore } from '../../../stores/enhance-store';
import { Button } from '../../ui/button';
import { Menu, MenuItem } from '../../ui/menu-item';

/**
 * The Prompt Enhancer trigger: one click on a level, and the rewrite starts on a throwaway child.
 *
 * Deliberately **not** a single button that instantly rewrites: a select whose entries are the
 * levels means choosing is the intent — a misclick opens a menu, never a model call. The label
 * never holds a "current value" because the control is an action, not a setting; it stays idle
 * while a turn streams (the child is nobody's cache event) and greys its items while its own run
 * is in flight, because one dialog cannot hold two answers.
 */
export function EnhanceSelect() {
  const running = useEnhanceStore((s) => s.run?.status === 'running');

  const items: MenuItem[] = [
    {
      label: enhanceLevelLabel(1),
      icon: LuTextSelect,
      onSelect: () => enhance.start(1),
      disabled: running,
    },
    {
      label: enhanceLevelLabel(2),
      icon: LuFileSearch,
      onSelect: () => enhance.start(2),
      disabled: running,
    },
  ];

  return (
    <Menu
      items={items}
      label="Enhance"
      side="top-left"
      align="start"
      trigger={({ ref, triggerProps, open }) => (
        <Button
          ref={ref}
          variant="trigger"
          id="enhance-prompt"
          aria-label="Enhance prompt"
          aria-haspopup="menu"
          startIcon={LuWandSparkles}
          endIcon={!open ? LuChevronUp : LuChevronDown}
          title={
            running
              ? 'Enhancement in progress — its dialog shows the work'
              : 'Rewrite the draft into a thorough prompt — Level 1 guesses, Level 2 reads project files first. Nothing is sent.'
          }
          {...triggerProps}>
          Enhance
        </Button>
      )}
    />
  );
}
