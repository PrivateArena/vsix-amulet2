import { useCallback, useMemo, useRef } from 'react';
import type { CommandInfo } from '../../../shared/protocol';
import type { SlashCommand } from '../components/input-bar/cmd-menu/slash-command-menu';
import {
  commandName,
  isSkillCommandName,
  matchesSlashQuery,
  parseSlashToken,
  skillNameOf,
  type SlashTokenRange,
} from '../utils/slash-command';
import { useListNavigation } from './use-list-navigation';

/** Built-in commands available even if the runtime doesn't provide any. */
const BUILTIN_COMMANDS: CommandInfo[] = [
  {
    name: 'compact',
    description: 'Compact conversation context',
    source: 'built-in',
  },
  {
    name: 'clear',
    description: 'Start a new chat session',
    source: 'built-in',
  },
  {
    name: 'model',
    description: 'Switch the current model',
    source: 'built-in',
  },
  { name: 'think', description: 'Set thinking level', source: 'built-in' },
  {
    name: 'login',
    description: 'Sign in to a model provider',
    source: 'built-in',
  },
];

interface UseSlashCommandsOptions {
  commands: CommandInfo[];
  /** Current textarea value. */
  value: string;
  /** Called when a slash command is selected, with the range it should replace. */
  onSelect: (command: SlashCommand, token: SlashTokenRange) => void;
  /** Called when the user presses Escape: the caller hides the menu for this token. */
  onDismiss?: (token: SlashTokenRange, query: string) => void;
  /** Caret offset in `value`; the menu only tracks a token at the caret. */
  caret?: number;
}

/** Range of the in-progress `/token` inside the textarea value. */
export type { SlashTokenRange } from '../utils/slash-command';

interface UseSlashCommandsReturn {
  /** Whether the slash command menu is currently visible. */
  visible: boolean;
  /** Filtered + enriched command items to render. */
  items: SlashCommand[];
  /** Index of the currently focused item (-1 = none). */
  focused: number;
  /** Called on textarea keydown to handle menu navigation. Returns true if the event was consumed. */
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Update the focused index on hover. */
  onHover: (index: number) => void;
  /** The query string (text after `/`). */
  query: string;
  /** Range of the in-progress `/token`, for callers that insert instead of send. */
  token: SlashTokenRange | null;
}

/**
 * Parses the textarea value to detect a `/command` token, filters available
 * commands, and provides keyboard-navigation handlers.
 *
 * A slash command is triggered when the cursor is at the end of the input
 * and the last "word" starts with `/`. This keeps the UX simple and avoids
 * mid-sentence command detection.
 */
export function useSlashCommands({
  commands,
  value,
  onSelect,
  onDismiss,
  caret,
}: UseSlashCommandsOptions): UseSlashCommandsReturn {
  // Detect slash command: the value ends with `/something` (or `/skill:something`)
  const match = useMemo(() => parseSlashToken(value), [value]);

  const query = match?.query ?? '';
  // Merge runtime commands with the built-ins the webview handles itself
  // (e.g. `/login`, `/clear`), so those stay available even once the runtime
  // supplies its own list. Runtime entries win on name collisions.
  const availableCommands = useMemo<CommandInfo[]>(() => {
    if (commands.length === 0) return BUILTIN_COMMANDS;
    const seen = new Set(commands.map((c) => commandName(c.name)));
    const extras = BUILTIN_COMMANDS.filter(
      (c) => !seen.has(commandName(c.name)),
    );
    return [...commands, ...extras];
  }, [commands]);
  // A caret moved back into the text means the trailing token is not what the
  // user is completing, so the menu would insert in the wrong place.
  const atCaret = caret === undefined || caret >= value.length;
  const visible = match !== null && atCaret;

  // Filter and enrich commands
  const items = useMemo<SlashCommand[]>(() => {
    if (!visible) return [];
    const q = query.toLowerCase();
    return availableCommands
      .filter((cmd) => matchesSlashQuery(cmd.name, q))
      .map((cmd) => {
        const clean = commandName(cmd.name);
        const isSkill = isSkillCommandName(cmd.name);
        return {
          ...cmd,
          clean,
          isSkill,
          // A skill leads with its namespace, so the label is just its name.
          label: isSkill ? skillNameOf(cmd.name) : clean,
        };
      })
      .sort((a, b) => {
        // Prefix match first — against the namespace-qualified name, or against a
        // skill's bare name when the user typed that instead — then alphabetical.
        const rank = (c: SlashCommand) =>
          c.clean.toLowerCase().startsWith(q) ||
          c.label.toLowerCase().startsWith(q)
            ? 0
            : 1;
        const diff = rank(a) - rank(b);
        if (diff) return diff;
        return a.clean.localeCompare(b.clean);
      });
  }, [availableCommands, query, visible]);

  const selectItem = useCallback(
    (item: SlashCommand) => {
      if (!match) return;
      onSelect(item, { start: match.start, end: match.end });
    },
    [match, onSelect],
  );

  // ArrowUp/ArrowDown/Enter navigation is shared; Tab/Escape are composer-specific.
  const nav = useListNavigation({
    count: items.length,
    cycle: true,
    onSelect: (i) => selectItem(items[i]),
  });
  const { focused, setFocused } = nav;

  // Reset focus when the query changes.
  const prevQuery = useRef(query);
  if (query !== prevQuery.current) {
    prevQuery.current = query;
    if (focused !== 0) setFocused(0);
  }

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!visible || items.length === 0) return false;
      if (e.key === 'Tab') {
        e.preventDefault();
        if (focused >= 0 && focused < items.length) selectItem(items[focused]);
        return true;
      }
      // Escape dismisses this token's menu instead of aborting the run underneath it —
      // which is what the footer's "Esc Dismiss" promises. `preventDefault` alone never kept that
      // promise: the shell's abort lives on `document`, above React's root, so the same keypress
      // reached it too and stopped the turn the menu was being dismissed during.
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (match) onDismiss?.({ start: match.start, end: match.end }, query);
        return true;
      }
      return nav.onKeyDown(e);
    },
    [visible, items, focused, selectItem, nav, match, query, onDismiss],
  );

  return {
    visible,
    items,
    focused,
    onKeyDown,
    onHover: setFocused,
    query,
    token: visible && match ? { start: match.start, end: match.end } : null,
  };
}
