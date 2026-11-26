import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { McpServerRow } from '../../../../../shared/protocol';
import { McpRow } from './mcp-row';

vi.stubGlobal('acquireVsCodeApi', () => ({
  postMessage: () => {},
  getState: () => undefined,
  setState: () => {},
}));

/** What the host's reader produces for one `mcp.json` entry. */
function row(over: Partial<McpServerRow> = {}): McpServerRow {
  return {
    name: 'rea',
    scope: 'global',
    source: '/home/u/.pi/agent/mcp.json',
    enabled: false,
    exposure: 'codemode',
    toolOverrides: 0,
    transport: '/opt/re/bin/rea mcp',
    description: 'Reverse Engineer Anything',
    ...over,
  };
}

function render(
  target: McpServerRow,
  {
    projectTrusted = true,
    busy = false,
    onToggle = () => {},
    onExposure = () => {},
  } = {},
) {
  return renderToStaticMarkup(
    <ul>
      <McpRow
        row={target}
        projectTrusted={projectTrusted}
        busy={busy}
        onToggle={onToggle}
        onExposure={onExposure}
      />
    </ul>,
  );
}

describe('McpRow', () => {
  it('shows pi\u2019s own summary line, the transport and the description', () => {
    const html = render(row());
    expect(html).toContain('disabled \u00b7 codemode \u00b7 global');
    expect(html).toContain('/opt/re/bin/rea mcp');
    expect(html).toContain('Reverse Engineer Anything');
    expect(html).toContain('aria-checked="false"');
  });

  it('claims nothing about a connection, ever', () => {
    const html = render(row({ enabled: true, exposure: 'direct' }));
    expect(html).not.toMatch(/connected|connecting|tools?\b.*offered/i);
    expect(html).toContain('enabled \u00b7 direct \u00b7 global');
  });

  it('offers the project copy only for a global server with no override, in a trusted folder', () => {
    expect(render(row())).toContain('Also in this project');
    expect(render(row(), { projectTrusted: false })).not.toContain(
      'Also in this project',
    );
    expect(render(row({ override: '/proj/.pi/mcp.json' }))).not.toContain(
      'Also in this project',
    );
  });

  it('names an override instead of offering a control for it', () => {
    const html = render(row({ override: '/proj/.pi/mcp.json' }));
    expect(html).toContain('project override');
    expect(html).toContain(
      'disabled \u00b7 codemode \u00b7 global, project override',
    );
  });

  it('keeps a server pi refuses to load visible, with the reason', () => {
    const html = render(
      row({
        error:
          'server "rea" needs either "command" (stdio) or "url" (streamable HTTP)',
      }),
    );
    // Rendered text is escaped by React; what matters is that the reason is on screen at all.
    expect(html).toContain('needs either &quot;command&quot;');
  });

  it('marks the row of a save in flight', () => {
    const html = render(row(), { busy: true });
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('mc-spin');
  });

  it('offers all four exposures with the current one selected', () => {
    const html = render(row({ exposure: 'deferred' }));
    for (const exposure of ['codemode', 'deferred', 'direct', 'hidden']) {
      expect(html).toContain(`value="${exposure}"`);
    }
    expect(html).toContain('value="deferred" selected');
  });
});
