import { LuExternalLink, LuPackage, LuPlug, LuSquarePen } from 'react-icons/lu';
import { actions } from '../../../apis/actions';
import { openMcp } from '../../../stores/mcp-store';
import { openPackages, usePackagesStore } from '../../../stores/packages-store';
import { SessionDropdown } from '../../session-dd';
import { Button } from '../../ui/button';
import { SettingsMenu } from '../settings-menu';
import './header-right.scss';

export function TopbarRight() {
  // The badge is the store's answer, not a second opinion: it counts exactly the packages the
  // dialog would offer an Update for — enabled, installed, and movable by `pi update`.
  const updateCount = usePackagesStore(
    (s) => s.updateResult?.updates.length ?? 0,
  );
  const updating = usePackagesStore((s) => s.busy?.op === 'update');
  const updateAll = usePackagesStore((s) => s.updateAll);
  return (
    <div className="topbar-right">
      <Button
        variant="ghost"
        icon={LuPackage}
        id="pi-packages"
        aria-label="Pi packages"
        title={
          updating
            ? 'Updating pi packages…'
            : updateCount > 0
              ? `Pi packages — ${updateCount} update${updateCount === 1 ? '' : 's'} available`
              : 'Pi packages'
        }
        badge={updating ? '…' : updateCount}
        onClick={() => openPackages()}
        // The extension-dev gesture: right-click updates every package and — when no run needs
        // the runtime — reloads it, so the very next message answers on the new code. A second
        // press while one is running is dropped; the host would refuse it anyway.
        onContextMenu={(e) => {
          e.preventDefault();
          if (!updating) updateAll();
        }}
      />
      <Button
        variant="ghost"
        icon={LuPlug}
        id="pi-mcp"
        aria-label="Pi MCP"
        title="Pi MCP"
        onClick={() => openMcp()}
      />
      <SettingsMenu />
      <Button
        variant="ghost"
        icon={LuExternalLink}
        id="open-chat-in-editor"
        aria-label="Open chat in editor"
        title="Open chat in editor"
        onClick={() => actions.openInEditor()}
      />
      <SessionDropdown />
      <Button
        variant="ghost"
        icon={LuSquarePen}
        id="new-chat"
        aria-label="New chat"
        title="New chat"
        onClick={() => actions.newChat()}
      />
    </div>
  );
}
