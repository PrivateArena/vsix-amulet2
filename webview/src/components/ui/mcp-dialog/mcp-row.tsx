import { LuLoader } from 'react-icons/lu';
import {
  MCP_EXPOSURES,
  mcpCanOverrideInProject,
  mcpExposureHint,
  mcpRowSummaryOf,
} from '../../../../../shared/pi-mcp';
import type { McpExposure, McpServerRow } from '../../../../../shared/protocol';

export interface McpRowProps {
  row: McpServerRow;
  /** Whether pi reads the project file at all, which is what decides if an override is an option. */
  projectTrusted: boolean;
  /** An operation on this very server is in flight. */
  busy: boolean;
  onToggle: (row: McpServerRow, enabled: boolean, inProject: boolean) => void;
  onExposure: (row: McpServerRow, exposure: McpExposure) => void;
}

/**
 * One `mcpServers` entry: what the files declare about it, and the three things that can be done to
 * it — load it or not, copy that state into a project override, change how its tools reach the model.
 *
 * The row states file contents and nothing else. It never claims a server is connected or counts its
 * tools: pi reports neither over this path, so a claim of that kind would be invented. An entry pi
 * would skip is listed anyway with the reason, because that row is the answer to the question that
 * made the human open the dialog.
 */
export function McpRow({
  row,
  projectTrusted,
  busy,
  onToggle,
  onExposure,
}: McpRowProps) {
  const canOverride = mcpCanOverrideInProject(row, projectTrusted);

  return (
    <li className={`mc-row${row.enabled ? '' : ' is-off'}`} aria-busy={busy}>
      <span className="mc-main">
        <span className="mc-name">
          <span
            className={`mc-dot${row.enabled ? ' is-on' : ''}`}
            aria-hidden
          />
          {row.name}
          {row.override && <span className="mc-badge">project override</span>}
        </span>

        {/* Verbatim, the way `/mcp` lists it: state · exposure · scope. */}
        <span className="mc-summary">{mcpRowSummaryOf(row)}</span>
        {row.description && <span className="mc-desc">{row.description}</span>}
        <span className="mc-transport" title={row.transport}>
          {row.transport || '(no command or url)'}
        </span>
        {row.error && <span className="mc-warn">{row.error}</span>}
      </span>

      <span className="mc-actions">
        <button
          type="button"
          role="switch"
          aria-checked={row.enabled}
          className="ctl-mcp-toggle"
          title={row.enabled ? 'Disable' : 'Enable'}
          onClick={() => onToggle(row, !row.enabled, false)}>
          {busy && <LuLoader className="mc-spin" aria-label="Saving" />}
        </button>

        {canOverride && (
          <button
            type="button"
            className="ctl-mcp-scope"
            title="Save this state for this project only (writes .pi/mcp.json)"
            onClick={() => onToggle(row, row.enabled, true)}>
            Also in this project
          </button>
        )}

        <select
          className="ctl-mcp-exposure"
          aria-label="Tool exposure"
          title={mcpExposureHint(row.exposure)}
          value={row.exposure}
          onChange={(e) => {
            const exposure = e.target.value as McpExposure;
            // An unchanged choice is not an edit: pi's writer would rewrite the file for nothing.
            if (exposure !== row.exposure) onExposure(row, exposure);
          }}>
          {MCP_EXPOSURES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </span>
    </li>
  );
}
