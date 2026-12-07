import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { LuInfo, LuRefreshCw, LuX } from 'react-icons/lu';
import { useChatState } from '../../../contexts/chat-context';
import { useEscapeKey } from '../../../hooks/use-escape-key';
import { useFocusTrap } from '../../../hooks/use-focus-trap';
import { useMcpStore } from '../../../stores/mcp-store';
import { Button, IconButton } from '../button';
import { McpRow } from './mcp-row';
import {
  mcpEmptyText,
  mcpLoadingText,
  mcpSavingText,
  operationAlert,
  rowIsBusy,
  scopeChoiceLabel,
} from './mcp-view';
import './mcp-dialog.scss';

/**
 * The MCP manager, as a floating dialog over the chat — the same shape as the Packages dialog, because
 * it is the same kind of thing: edits to a settings file plus a runtime restart, never a screen of
 * its own.
 *
 * What makes it different is where the truth comes from. pi 1.5.2 has no MCP RPC command, so the rows
 * are read off the global and the project `mcp.json` — exactly what pi's own `/mcp` reads and writes —
 * and nothing here claims a connection state or a tool count, because pi reports neither over this
 * path. The reload banner is the only statement about the running child, and the host sets it by
 * comparing the files against the ones the running runtime started from.
 *
 * Nothing here is privileged: the webview has no filesystem, so every read and every write is a host
 * message (`src/mcp/`), and the paths shown are the host's, never assembled here.
 */
export function McpDialog() {
  const open = useMcpStore((s) => s.open);
  const close = useMcpStore((s) => s.close);
  const list = useMcpStore((s) => s.list);
  const busy = useMcpStore((s) => s.busy);
  const lastOp = useMcpStore((s) => s.lastOp);
  const refresh = useMcpStore((s) => s.refresh);
  const reload = useMcpStore((s) => s.reload);
  const setEnabled = useMcpStore((s) => s.setEnabled);
  const setExposure = useMcpStore((s) => s.setExposure);
  const { status, streaming } = useChatState();
  const dialogRef = useRef<HTMLDivElement>(null);

  useEscapeKey(close, open);
  useFocusTrap(dialogRef, open);

  // Initial tab stop inside the dialog, focus back where it came from on close — the same contract
  // every other overlay in this webview keeps.
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();
    return () => previous?.focus?.();
  }, [open]);

  if (!open) return null;

  const alert = operationAlert(lastOp);
  const ready = status.phase === 'ready';
  const servers = list?.servers ?? [];

  return createPortal(
    <div
      className="mc-overlay"
      onMouseDown={(e) => {
        // Not a click: dragging a selection out of a path or a transport line must not close us.
        if (e.target === e.currentTarget) close();
      }}>
      <div
        className="mc-dialog"
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="Pi MCP">
        <div className="mc-head">
          <span className="mc-title">
            Pi MCP
            {list && <span className="mc-count">{servers.length}</span>}
          </span>
          <span className="mc-head-actions">
            <IconButton
              variant="ghost"
              size="sm"
              icon={LuRefreshCw}
              id="mcp-refresh"
              label="Re-read the mcp.json files"
              tooltipSide="bottom"
              disabled={!!busy}
              onClick={refresh}
            />
            <IconButton
              variant="ghost"
              size="sm"
              icon={LuX}
              id="mcp-close"
              label="Close"
              tooltipSide="bottom"
              onClick={close}
            />
          </span>
        </div>

        <div className="mc-body">
          {alert && (
            <div className={`mc-alert ${alert.level}`} role="status">
              {alert.text}
            </div>
          )}

          {list?.reloadRequired && (
            <div className="mc-alert reload" role="status">
              <LuInfo aria-hidden />
              <span>
                These files changed since pi started.{' '}
                {!ready
                  ? 'Pi will load them when it starts.'
                  : streaming
                    ? 'A run is in progress — reload afterwards.'
                    : 'Reload to connect what the files say now.'}
              </span>
              <Button
                variant="secondary"
                size="sm"
                id="mcp-reload"
                disabled={!ready || !!busy || streaming}
                title={
                  streaming
                    ? 'Reloading restarts the runtimes and aborts the run in progress'
                    : 'Restart the pi runtimes so they connect these servers'
                }
                onClick={reload}>
                Reload pi
              </Button>
            </div>
          )}

          {busy?.op === 'reload' && (
            <div className="mc-progress" role="status">
              {mcpSavingText('reload')}
            </div>
          )}

          {list && !list.projectTrusted && (
            <p className="mc-note">
              Pi will not read <code>{list.projectFile}</code>: this folder is
              not trusted, so a project server or override is not an option
              until it is.
            </p>
          )}

          {list && !list.autoEnableCodemode && (
            <p className="mc-note">
              <code>autoEnableCodemode</code> is off, so unless a codemode
              session is started explicitly, the tools of a{' '}
              <code>codemode</code> server stay unreachable.
            </p>
          )}

          {!!list?.errors.length && (
            <div className="mc-alert error" role="status">
              {list.errors.join('\n')}
            </div>
          )}

          {!list ? (
            <p className="mc-empty">{mcpLoadingText()}</p>
          ) : servers.length === 0 ? (
            <p className="mc-empty">{mcpEmptyText(list.globalFile)}</p>
          ) : (
            <ul className="mc-rows">
              {servers.map((row) => (
                <McpRow
                  key={row.name}
                  row={row}
                  projectTrusted={list.projectTrusted}
                  busy={rowIsBusy(busy, row)}
                  onToggle={(target, enabled, inProject) =>
                    setEnabled(target.name, enabled, inProject)
                  }
                  onExposure={(target, exposure) =>
                    setExposure(target.name, exposure)
                  }
                />
              ))}
            </ul>
          )}
        </div>

        <footer className="mc-foot">
          <span
            className="mc-foot-path"
            title={`${scopeChoiceLabel('global')}: ${list?.globalFile ?? ''}`}>
            {list?.globalFile || 'global mcp.json'}
          </span>
          <span
            className="mc-foot-path"
            title={`${scopeChoiceLabel('project')}: ${list?.projectFile ?? ''}`}>
            {list?.projectFile || 'project mcp.json'}
          </span>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
