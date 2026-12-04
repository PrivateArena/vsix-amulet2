import {
  LuCircleArrowUp,
  LuChevronsUpDown,
  LuDownload,
  LuEyeOff,
  LuFileText,
  LuFolderOpen,
  LuInfo,
  LuKeyRound,
  LuMessageSquareWarning,
  LuMinimize2,
  LuMousePointerClick,
  LuPin,
  LuRefreshCw,
  LuSettings,
  LuSettings2,
  LuWaves,
  LuWrapText,
} from 'react-icons/lu';
import { actions } from '../../../apis/actions';
import { useChatState } from '../../../contexts/chat-context';
import { usePrivacyMode, usePrivacyStore } from '../../../stores/privacy-store';
import { useLineBreaks } from '../../../stores/line-breaks-store';
import { useExpandSubagent } from '../../../stores/subagent-expand-store';
import { useReducedMotion } from '../../../stores/reduced-motion-store';
import {
  useNotifyClickToFocus,
  useNotifySticky,
} from '../../../stores/notify-store';
import { openProviderLogin } from '../../../stores/provider-login-store';
import { openSessionInfo } from '../../../stores/session-info-store';
import { Menu, MenuItem } from '../../ui/menu-item';

const REPO_URL = 'https://github.com/gunir/vsix-amulet2';

export function SettingsMenu() {
  const { session, expandThinking } = useChatState();
  const expandSubagent = useExpandSubagent();
  const privacyMode = usePrivacyMode();
  /** `amulet.preserveLineBreaks` — how the author's newlines are painted. */
  const lineBreaks = useLineBreaks();
  /** `amulet.reducedMotion` — whether the host chunks the streamed reply instead of every token. */
  const reducedMotion = useReducedMotion();
  /** `amulet.notifySticky` — whether a parked dialog's system banner is kept until clicked. */
  const notifySticky = useNotifySticky();
  /** `amulet.notifyClickToFocus` — whether a banner can raise this window when clicked. */
  const notifyClickToFocus = useNotifyClickToFocus();
  // A rule that cannot compile is a secret that stays visible, so the menu says it rather than
  // leaving the human to find out from the output channel.
  const badRules = usePrivacyStore((s) => s.issues).length;

  const autoCompactionEnabled = session?.autoCompactionEnabled ?? true;

  const items: MenuItem[] = [
    {
      label: 'Submit Feedback',
      icon: LuMessageSquareWarning,
      onSelect: () => actions.openExternal(`${REPO_URL}/issues/new`),
    },
    {
      label: 'Log in to provider',
      icon: LuKeyRound,
      onSelect: () => openProviderLogin(),
    },
    {
      label: 'Open Pi folder',
      icon: LuFolderOpen,
      onSelect: () => actions.openPiFolder(),
    },
    {
      label: 'Force update Pi',
      icon: LuCircleArrowUp,
      onSelect: () => actions.updatePi(),
    },
    {
      label: 'Reload Pi config',
      icon: LuRefreshCw,
      onSelect: () => actions.restart(),
    },
    {
      label: 'Show session info',
      icon: LuInfo,
      onSelect: () => openSessionInfo(),
    },
    {
      label: badRules
        ? `Privacy mode (${badRules} rule${badRules > 1 ? 's' : ''} unusable)`
        : 'Privacy mode',
      // The label changes shape, so the id must not be derived from it.
      id: 'privacy-mode',
      icon: LuEyeOff,
      onSelect: () => actions.setPrivacyMode(!privacyMode),
      kind: 'toggle',
      checked: privacyMode,
    },
    {
      // Chunks instead of tokens. The one entry here that changes how the host forwards a running
      // stream rather than how a pixel is painted — and still never the child process or the session.
      label: 'Reduced motion',
      icon: LuWaves,
      onSelect: () => actions.setReducedMotion(!reducedMotion),
      kind: 'toggle',
      checked: reducedMotion,
    },
    {
      label: 'Uncollapse thinking',
      icon: LuChevronsUpDown,
      onSelect: () => actions.setExpandThinking(!expandThinking),
      kind: 'toggle',
      checked: expandThinking,
    },
    {
      // A finished child's report is the run's answer, and a card that folded it shut makes the reader click for it.
      // Which of those two is the nuisance depends on how much the run delegated, so the choice is the human's.
      label: 'Uncollapse subagents',
      icon: LuChevronsUpDown,
      onSelect: () => actions.setExpandSubagent(!expandSubagent),
      kind: 'toggle',
      checked: expandSubagent,
    },
    {
      label: 'Line breaks',
      icon: LuWrapText,
      onSelect: () => actions.setPreserveLineBreaks(!lineBreaks),
      kind: 'toggle',
      checked: lineBreaks,
    },
    {
      // The one entry here that changes something outside the transcript, so the label says which
      // alert: off, an unanswered dialog is announced by a banner that expires like any other app's.
      label: 'Sticky approval alerts',
      icon: LuPin,
      onSelect: () => actions.setNotifySticky(!notifySticky),
      kind: 'toggle',
      checked: notifySticky,
    },
    {
      // Both of these change what the operating system shows, not what the transcript shows.
      label: 'Click to focus',
      icon: LuMousePointerClick,
      onSelect: () => actions.setNotifyClickToFocus(!notifyClickToFocus),
      kind: 'toggle',
      checked: notifyClickToFocus,
    },
    {
      label: 'Auto compact',
      icon: LuMinimize2,
      onSelect: () => actions.setAutoCompaction(!autoCompactionEnabled),
      kind: 'toggle',
      checked: autoCompactionEnabled,
    },
    {
      label: 'Export chat',
      icon: LuDownload,
      onSelect: () => actions.exportChat(),
    },
    {
      label: 'Changelog',
      icon: LuFileText,
      onSelect: () => actions.openExternal(`${REPO_URL}/releases`),
    },
    {
      label: 'Settings',
      icon: LuSettings,
      onSelect: () => actions.openSettings(),
    },
  ];

  return (
    <Menu
      items={items}
      triggerIcon={LuSettings2}
      id="preferences-menu"
      triggerLabel="Preferences"
    />
  );
}
