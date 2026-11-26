import { describe, expect, it } from 'vitest';
import {
  MCP_OVERRIDE_KEYS,
  isMcpEnabled,
  isMcpServerOverride,
  mcpCanOverrideInProject,
  mcpDetailLinesOf,
  mcpExposureOf,
  mcpNamespaceOf,
  mcpRowSummaryOf,
  mcpWriteTargetOf,
  mergeMcpFiles,
  parseMcpFile,
  patchMcpServerText,
  type McpFile,
} from './pi-mcp';

/**
 * Every expectation here is pi 1.5.2 behaviour: `loadMcpConfig`/`readConfigFile`/
 * `updateMcpServerConfig`/`editMcpServers` of `dist/extensions/mcp/config.js`, the exposure fields of
 * `dist/core/mcp-servers.js:44-110`, `isMcpServerOverride` of
 * `@earendil-works/pi-mcp/dist/config.js:151`, and the row/menu wording of
 * `dist/extensions/mcp/index.js:57-190,669-745`. `node scripts/mcp-probe.mjs` replays the writer
 * against pi's own module in the installed runtime.
 */

const globalFile = '/home/u/.pi/agent/mcp.json';
const projectFile = '/proj/.pi/mcp.json';

function textOf(servers: unknown, extra: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ mcpServers: servers, ...extra }, null, 2)}\n`;
}

function parsed(
  path: string,
  scope: 'global' | 'project',
  servers: unknown,
): McpFile {
  return parseMcpFile({ path, scope, text: textOf(servers) });
}

describe('parseMcpFile', () => {
  it('treats a missing file as an empty config, not an error', () => {
    const file = parseMcpFile({
      path: globalFile,
      scope: 'global',
      text: null,
    });
    expect(file.exists).toBe(false);
    expect(file.servers).toEqual({});
    expect(file.errors).toEqual([]);
  });

  it('reports unreadable and unparseable files the way pi prefixes them with the path', () => {
    expect(
      parseMcpFile({
        path: globalFile,
        scope: 'global',
        text: null,
        readError: 'EACCES',
      }).errors,
    ).toEqual([`${globalFile}: EACCES`]);
    const broken = parseMcpFile({
      path: globalFile,
      scope: 'global',
      text: '{ oops',
    });
    expect(broken.errors[0] ?? '').toMatch(
      new RegExp(`^${globalFile.replace('.', '\\.')}: `),
    );
  });

  it('refuses a file whose mcpServers is not an object, and keeps other top-level keys', () => {
    expect(
      parseMcpFile({
        path: globalFile,
        scope: 'global',
        text: '{"mcpServers":[]}',
      }).errors,
    ).toEqual([
      `${globalFile}: expected an object with an "mcpServers" object`,
    ]);
    const ok = parseMcpFile({
      path: globalFile,
      scope: 'global',
      text: textOf(
        { rea: { command: 'rea', args: ['mcp'] } },
        { autoEnableCodemode: false },
      ),
    });
    expect(Object.keys(ok.servers)).toEqual(['rea']);
  });

  it('fingerprints content, not bytes', () => {
    const a = parsed(globalFile, 'global', {
      s: { command: 'x', args: ['y'] },
    });
    const b = parsed(globalFile, 'global', {
      s: { args: ['y'], command: 'x' },
    });
    const c = parsed(globalFile, 'global', { s: { command: 'z' } });
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).not.toBe(c.fingerprint);
  });
});

describe('entry rules', () => {
  it('calls an entry without command, url or type an override, like pi-mcp does', () => {
    expect(isMcpServerOverride({ enabled: false })).toBe(true);
    expect(isMcpServerOverride({ command: 'rea' })).toBe(false);
    expect(isMcpServerOverride({ url: 'https://x/mcp' })).toBe(false);
    expect(isMcpServerOverride({ type: 'stdio', command: 'x' })).toBe(false);
  });

  it('reads enabled as "not false" and exposure with pi\'s alias resolved', () => {
    expect(isMcpEnabled({})).toBe(true);
    expect(isMcpEnabled({ enabled: true })).toBe(true);
    expect(isMcpEnabled({ enabled: false })).toBe(false);
    expect(mcpExposureOf({})).toBe('codemode');
    expect(mcpExposureOf({ exposure: 'codemode-deferred' })).toBe('codemode');
    expect(mcpExposureOf({ exposure: 'direct' })).toBe('direct');
    // An exposure pi would reject is not Amulet's business: it is reported, and read as the default.
    expect(mcpExposureOf({ exposure: 'nonsense' })).toBe('codemode');
  });

  it('names a namespace the way tool names are built, so a-b and a_b collide', () => {
    expect(mcpNamespaceOf('dev-radius')).toBe(mcpNamespaceOf('dev_radius'));
  });
});

describe('mergeMcpFiles', () => {
  it('lists a global server with its transport, exposure and scope', () => {
    const rows = mergeMcpFiles({
      global: parsed(globalFile, 'global', {
        rea: {
          command: '/opt/re/bin/rea',
          args: ['mcp'],
          description: 'Reverse Engineer Anything',
          enabled: false,
        },
        sentry: { url: 'https://mcp.sentry.dev/mcp', exposure: 'deferred' },
      }),
    });
    expect(rows.map((row) => mcpRowSummaryOf(row))).toEqual([
      'disabled · codemode · global',
      'enabled · deferred · global',
    ]);
    expect(rows[0]?.transport).toBe('/opt/re/bin/rea mcp');
    expect(rows[0]?.description).toBe('Reverse Engineer Anything');
    expect(rows[1]?.transport).toBe('https://mcp.sentry.dev/mcp');
  });

  it('lets a project entry replace a global server of the same name', () => {
    const rows = mergeMcpFiles({
      global: parsed(globalFile, 'global', {
        docs: { url: 'https://old/mcp' },
      }),
      project: parsed(projectFile, 'project', {
        docs: { command: 'uvx', args: ['tools'] },
      }),
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      scope: 'project',
      source: projectFile,
      transport: 'uvx tools',
    });
    expect(rows[0]?.override).toBeUndefined();
  });

  it('folds an override into the global entry and keeps the rest of it', () => {
    const rows = mergeMcpFiles({
      global: parsed(globalFile, 'global', {
        internal: {
          command: 'run',
          args: ['--x'],
          env: { K: 'v' },
          exposure: 'direct',
        },
      }),
      project: parsed(projectFile, 'project', { internal: { enabled: false } }),
    });
    expect(rows[0]).toMatchObject({
      scope: 'global',
      source: globalFile,
      override: projectFile,
      enabled: false,
      exposure: 'direct',
    });
    expect(mcpRowSummaryOf(rows[0]!)).toBe(
      'disabled · direct · global, project override',
    );
    expect(mcpDetailLinesOf(rows[0]!)).toEqual([
      'run --x',
      `global: ${globalFile}`,
      `project override: ${projectFile}`,
      'State: disabled',
    ]);
  });

  it('reports an override with nothing to override, and lists no row for it', () => {
    const project = parsed(projectFile, 'project', {
      ghost: { enabled: true },
    });
    const rows = mergeMcpFiles({
      global: parsed(globalFile, 'global', {}),
      project,
    });
    expect(rows).toHaveLength(0);
    expect(project.errors).toEqual([
      `${projectFile}: server "ghost" needs "command" or "url", or a global server to override`,
    ]);
  });

  it('refuses an override that sets a field pi does not fold in, keeping the global value', () => {
    const project = parseMcpFile({
      path: projectFile,
      scope: 'project',
      text: '{"mcpServers":{"s":{"enabled":true,"timeout":5}}}',
    });
    const rows = mergeMcpFiles({
      global: parsed(globalFile, 'global', {
        s: { command: 'x', enabled: false },
      }),
      project,
    });
    expect(rows[0]?.enabled).toBe(false);
    expect(project.errors).toEqual([
      `${projectFile}: server "s": an override can only set enabled, exposure, toolExposure`,
    ]);
  });

  it('keeps a broken entry visible with the reason pi would skip it', () => {
    const rows = mergeMcpFiles({
      global: parseMcpFile({
        path: globalFile,
        scope: 'global',
        text: textOf({
          'bad name': { command: 'x' },
          legacy: { type: 'sse', url: 'https://x/sse' },
        }),
      }),
    });
    expect(rows.map((row) => row.error)).toEqual([
      'invalid server name "bad name" (use letters, digits, "_" and "-")',
      'server "legacy": legacy SSE transport is not supported; use the streamable HTTP URL',
    ]);
  });

  it('reports the second of two names sharing a namespace, and keeps the first', () => {
    const rows = mergeMcpFiles({
      global: parseMcpFile({
        path: globalFile,
        scope: 'global',
        text: '{"mcpServers":{"a-b":{"command":"x"},"a_b":{"command":"y"}}}',
      }),
    });
    expect(rows.map((row) => [row.name, row.error ?? ''])).toEqual([
      ['a-b', ''],
      ['a_b', 'conflicts with "a-b"'],
    ]);
  });
});

describe('mcpWriteTargetOf and the project gate', () => {
  const globalRow = mergeMcpFiles({
    global: parsed(globalFile, 'global', { s: { command: 'x' } }),
  })[0]!;
  const overrideRow = mergeMcpFiles({
    global: parsed(globalFile, 'global', { s: { command: 'x' } }),
    project: parsed(projectFile, 'project', { s: { enabled: false } }),
  })[0]!;

  it('offers "in this project" only for a global server without an override, and only when trusted', () => {
    expect(mcpCanOverrideInProject(globalRow, true)).toBe(true);
    expect(mcpCanOverrideInProject(globalRow, false)).toBe(false);
    expect(mcpCanOverrideInProject(overrideRow, true)).toBe(false);
  });

  it('writes to the override once one exists, wherever the click came from', () => {
    expect(mcpWriteTargetOf(globalRow, projectFile, false)).toEqual({
      path: globalFile,
      scope: 'global',
      override: false,
    });
    expect(mcpWriteTargetOf(globalRow, projectFile, true)).toEqual({
      path: projectFile,
      scope: 'project',
      override: true,
    });
    for (const inProject of [false, true]) {
      expect(mcpWriteTargetOf(overrideRow, projectFile, inProject)).toEqual({
        path: projectFile,
        scope: 'project',
        override: true,
      });
    }
  });

  it('sends an untrusted project the only target it may write: the global file', () => {
    expect(mcpWriteTargetOf(globalRow, projectFile, false).path).toBe(
      globalFile,
    );
  });
});

describe('patchMcpServerText', () => {
  it("deletes the key when the value is pi's default", () => {
    const written = patchMcpServerText(
      textOf({ s: { command: 'x', enabled: false } }),
      's',
      { enabled: true },
    );
    expect(written).toMatchObject({ changed: true });
    expect((written as { text: string }).text).not.toContain('enabled');
  });

  it('keeps the default explicitly in an override entry, since it replaces the global one', () => {
    const written = patchMcpServerText(
      '{"mcpServers":{"s":{"enabled":false}}}',
      's',
      {
        enabled: true,
      },
    );
    expect(JSON.parse((written as { text: string }).text).mcpServers.s).toEqual(
      { enabled: true },
    );
  });

  it('adds a missing entry only when the write is an override', () => {
    const missing = patchMcpServerText(
      textOf({ other: { command: 'x' } }),
      's',
      {
        enabled: false,
      },
    );
    expect(missing).toEqual({
      error: 'the file does not define MCP server "s"',
    });
    const added = patchMcpServerText(
      textOf({ other: { command: 'x' } }),
      's',
      { enabled: false },
      {
        override: true,
      },
    );
    const parsedText = JSON.parse((added as { text: string }).text);
    expect(parsedText.mcpServers).toEqual({
      other: { command: 'x' },
      s: { enabled: false },
    });
  });

  it("keeps unrelated content, key order, and the file's own indentation", () => {
    const source =
      '{\n\t"autoEnableCodemode": false,\n\t"mcpServers": {\n\t\t"s": {\n\t\t\t"command": "x",\n\t\t\t"env": { "K": "V" }\n\t\t}\n\t}\n}\n';
    const written = patchMcpServerText(source, 's', { enabled: false }) as {
      text: string;
    };
    expect(written.text).toContain('\t\t\t"enabled": false');
    expect(written.text).toContain('"autoEnableCodemode": false');
    expect(Object.keys(JSON.parse(written.text).mcpServers.s)).toEqual([
      'command',
      'env',
      'enabled',
    ]);
    expect(written.text.endsWith('\n')).toBe(true);
  });

  it('reports no change when the file already says what was clicked', () => {
    const source = textOf({ s: { command: 'x', enabled: false } });
    expect(patchMcpServerText(source, 's', { enabled: false })).toEqual({
      changed: false,
      text: source,
    });
    expect(
      patchMcpServerText(textOf({ s: { command: 'x' } }), 's', {
        exposure: 'codemode',
      }),
    ).toEqual({ changed: false, text: textOf({ s: { command: 'x' } }) });
  });

  it('refuses to invent an entry in a file that does not define the server', () => {
    expect(patchMcpServerText(null, 's', { exposure: 'direct' })).toEqual({
      error: 'the file does not define MCP server "s"',
    });
    const broken = patchMcpServerText('[1]', 's', { enabled: true });
    expect('error' in broken && broken.error).toContain('expected an object');
  });

  it('creates a project override in an empty file', () => {
    const written = patchMcpServerText(
      null,
      's',
      { enabled: false },
      { override: true },
    ) as {
      text: string;
    };
    expect(JSON.parse(written.text)).toEqual({
      mcpServers: { s: { enabled: false } },
    });
  });

  it('writes only the fields it owns, and never touches toolExposure', () => {
    const written = patchMcpServerText(
      textOf({ s: { command: 'x', toolExposure: { search_code: 'direct' } } }),
      's',
      { exposure: 'hidden', enabled: true },
    ) as { text: string };
    expect(JSON.parse(written.text).mcpServers.s).toEqual({
      command: 'x',
      toolExposure: { search_code: 'direct' },
      exposure: 'hidden',
    });
  });

  it('exposes exactly the override keys pi allows', () => {
    expect(MCP_OVERRIDE_KEYS).toEqual(['enabled', 'exposure', 'toolExposure']);
  });
});
