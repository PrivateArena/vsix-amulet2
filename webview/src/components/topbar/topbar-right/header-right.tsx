import { LuExternalLink, LuPackage, LuPlug, LuSquarePen } from 'react-icons/lu';
import { actions } from '../../../apis/actions';
import { openMcp } from '../../../stores/mcp-store';
import { openPackages } from '../../../stores/packages-store';
import { SessionDropdown } from '../../session-dd';
import { Button } from '../../ui/button';
import { SettingsMenu } from '../settings-menu';
import './header-right.scss';

export function TopbarRight() {
  return (
    <div className="topbar-right">
      <Button
        variant="ghost"
        icon={LuPackage}
        id="pi-packages"
        aria-label="Pi packages"
        title="Pi packages"
        onClick={() => openPackages()}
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
