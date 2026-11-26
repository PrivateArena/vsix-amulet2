import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  globalMcpFile,
  listMcpServers,
  mcpFingerprintOf,
  projectMcpFile,
  setMcpEnabled,
  setMcpExposure,
  type McpDirs,
} from './mcp-service';

/**
 * The reader and the two writes, on real temporary files: what the dialog lists, and what a click
 * leaves behind in the file. The rules themselves (override folding, default elision, indentation) are
 * `shared/pi-mcp.test.ts`'s business; these tests are about the filesystem, pi's trust gate, and which
 * of the two files a click ends up in.
 */

function freshDirs(): McpDirs {
  const agentDir = mkdtempSync(join(tmpdir(), 'amulet-mcp-agent-'));
  const cwd = mkdtempSync(join(tmpdir(), 'amulet-mcp-cwd-'));
  return { agentDir, cwd };
}

/** Pi's stored yes to this folder — a `.pi/mcp.json` is itself trust-requiring, so it never trusts itself. */
function trust(dirs: McpDirs): void {
  mkdirSync(dirs.agentDir, { recursive: true });
  writeFileSync(
    join(dirs.agentDir, 'trust.json'),
    JSON.stringify({ [dirs.cwd]: true }),
    'utf8',
  );
}

function writeGlobal(dirs: McpDirs, text: string): string {
  mkdirSync(dirs.agentDir, { recursive: true });
  const file = globalMcpFile(dirs);
  writeFileSync(file, text, 'utf8');
  return file;
}

function writeProject(dirs: McpDirs, text: string): string {
  const dir = join(dirs.cwd, '.pi');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'mcp.json');
  writeFileSync(file, text, 'utf8');
  return file;
}

const REA = {
  rea: {
    command: '/opt/re/bin/rea',
    args: ['mcp'],
    description: 'Reverse Engineer Anything',
    enabled: false,
  },
};

const list = (dirs: McpDirs, baseline: string | null = null) =>
  listMcpServers({ dirs, baseline, requestId: 7 });

describe('listMcpServers', () => {
  it('treats two missing files as an empty config, with the paths it looked at', () => {
    const result = list(freshDirs());
    expect(result.requestId).toBe(7);
    expect(result.servers).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.globalFile).toMatch(/[\\/]mcp\.json$/);
    expect(result.globalFile.startsWith(result.cwd)).toBe(false);
    expect(result.projectFile).toBe(join(result.cwd, '.pi', 'mcp.json'));
    expect(result.autoEnableCodemode).toBe(true);
    expect(result.reloadRequired).toBe(false);
  });

  it('lists a global server with pi\u2019s state, exposure and scope', () => {
    const dirs = freshDirs();
    writeGlobal(dirs, `${JSON.stringify({ mcpServers: REA }, null, 2)}\n`);
    const result = list(dirs);
    expect(result.servers).toHaveLength(1);
    expect(result.servers[0]).toMatchObject({
      name: 'rea',
      enabled: false,
      exposure: 'codemode',
      scope: 'global',
      transport: '/opt/re/bin/rea mcp',
    });
  });

  it('does not read the project file of an untrusted folder, and says so', () => {
    const dirs = freshDirs();
    writeGlobal(dirs, JSON.stringify({ mcpServers: { s: { command: 'x' } } }));
    const file = writeProject(
      dirs,
      JSON.stringify({
        mcpServers: { s: { enabled: false }, p: { command: 'y' } },
      }),
    );
    const result = list(dirs);
    expect(result.projectTrusted).toBe(false);
    expect(result.servers.map((row) => [row.name, row.enabled])).toEqual([
      ['s', true],
    ]);
    expect(result.errors).toEqual([]);
    // A file pi refuses to read cannot be a pending change either.
    const before = mcpFingerprintOf(dirs);
    writeProject(dirs, JSON.stringify({ mcpServers: { p: { command: 'z' } } }));
    expect(mcpFingerprintOf(dirs)).toBe(before);
    expect(existsSync(file)).toBe(true);
  });

  it('folds a trusted project override into the global row', () => {
    const dirs = freshDirs();
    trust(dirs);
    writeGlobal(
      dirs,
      JSON.stringify({
        mcpServers: { s: { command: 'x', exposure: 'direct' } },
      }),
    );
    writeProject(
      dirs,
      JSON.stringify({ mcpServers: { s: { enabled: false } } }),
    );
    const result = list(dirs);
    expect(result.projectTrusted).toBe(true);
    expect(result.servers[0]).toMatchObject({
      scope: 'global',
      override: projectMcpFile(dirs),
      enabled: false,
      exposure: 'direct',
    });
  });

  it('reports a broken file and a broken entry without losing the good ones', () => {
    const dirs = freshDirs();
    trust(dirs);
    writeGlobal(
      dirs,
      JSON.stringify({ mcpServers: { s: { command: 'x' }, bad: {} } }),
    );
    writeProject(dirs, '{ nope');
    const result = list(dirs);
    expect(result.servers.map((row) => row.name)).toEqual(['s', 'bad']);
    expect(result.servers[1]?.error).toContain('needs either "command"');
    expect(result.errors.some((line) => line.includes('mcp.json'))).toBe(true);
  });

  it('reports a pending reload against the fingerprint the runtime loaded', () => {
    const dirs = freshDirs();
    writeGlobal(dirs, JSON.stringify({ mcpServers: { s: { command: 'x' } } }));
    const baseline = mcpFingerprintOf(dirs);
    expect(list(dirs, baseline).reloadRequired).toBe(false);
    writeGlobal(
      dirs,
      JSON.stringify({ mcpServers: { s: { command: 'x', enabled: false } } }),
    );
    expect(list(dirs, baseline).reloadRequired).toBe(true);
  });
});

describe('setMcpEnabled', () => {
  it('writes enabled:false to the global file and keeps the rest of it', () => {
    const dirs = freshDirs();
    const file = writeGlobal(
      dirs,
      `${JSON.stringify({ mcpServers: REA, autoEnableCodemode: false }, null, 4)}\n`,
    );
    const result = setMcpEnabled({
      dirs,
      name: 'rea',
      enabled: true,
      inProject: false,
      opId: 3,
    });
    expect(result).toMatchObject({
      op: 'enable',
      opId: 3,
      name: 'rea',
      ok: true,
      savedTo: file,
    });
    const text = readFileSync(file, 'utf8');
    expect(text).not.toContain('enabled');
    expect(text).toContain('\n    "autoEnableCodemode": false');
    expect(text).toContain('"description": "Reverse Engineer Anything"');
  });

  it('reports no change, and rewrites nothing, when the file already says it', () => {
    const dirs = freshDirs();
    const file = writeGlobal(
      dirs,
      JSON.stringify({ mcpServers: REA }, null, 2),
    );
    const before = readFileSync(file, 'utf8');
    const result = setMcpEnabled({
      dirs,
      name: 'rea',
      enabled: false,
      inProject: false,
      opId: 1,
    });
    expect(result).toMatchObject({ ok: true, unchanged: true });
    expect(readFileSync(file, 'utf8')).toBe(before);
  });

  it('adds a project override instead of copying the entry, and creates the file', () => {
    const dirs = freshDirs();
    trust(dirs);
    writeGlobal(
      dirs,
      JSON.stringify(
        { mcpServers: { s: { command: 'x', env: { K: 'V' } } } },
        null,
        2,
      ),
    );
    const result = setMcpEnabled({
      dirs,
      name: 's',
      enabled: false,
      inProject: true,
      opId: 5,
    });
    expect(result.savedTo).toBe(projectMcpFile(dirs));
    expect(JSON.parse(readFileSync(projectMcpFile(dirs), 'utf8'))).toEqual({
      mcpServers: { s: { enabled: false } },
    });
    expect(list(dirs).servers[0]).toMatchObject({
      enabled: false,
      override: result.savedTo,
    });
  });

  it('refuses a project override for a folder pi will not read', () => {
    const dirs = freshDirs();
    writeGlobal(dirs, JSON.stringify({ mcpServers: { s: { command: 'x' } } }));
    // A folder with nothing trust-requiring is trusted without a decision, so the untrusted case is a
    // folder that already has a .pi/mcp.json nobody has said yes to yet.
    const inert = writeProject(
      dirs,
      JSON.stringify({ mcpServers: { p: { command: 'y' } } }),
    );
    const before = readFileSync(inert, 'utf8');
    const result = setMcpEnabled({
      dirs,
      name: 's',
      enabled: false,
      inProject: true,
      opId: 2,
    });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('is not trusted');
    expect(readFileSync(inert, 'utf8')).toBe(before);
  });

  it('sends later changes to the override that already exists', () => {
    const dirs = freshDirs();
    trust(dirs);
    const global = writeGlobal(
      dirs,
      JSON.stringify({ mcpServers: { s: { command: 'x' } } }, null, 2),
    );
    const override = writeProject(
      dirs,
      JSON.stringify({ mcpServers: { s: { enabled: false } } }, null, 2),
    );
    const result = setMcpEnabled({
      dirs,
      name: 's',
      enabled: true,
      inProject: false,
      opId: 9,
    });
    expect(result.savedTo).toBe(override);
    expect(JSON.parse(readFileSync(override, 'utf8')).mcpServers.s).toEqual({
      enabled: true,
    });
    expect(readFileSync(global, 'utf8')).toContain('"command": "x"');
  });

  it('refuses a project target for a server the project itself defines', () => {
    const dirs = freshDirs();
    trust(dirs);
    writeProject(dirs, JSON.stringify({ mcpServers: { p: { command: 'y' } } }));
    const result = setMcpEnabled({
      dirs,
      name: 'p',
      enabled: false,
      inProject: true,
      opId: 4,
    });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('defined by the project itself');
  });

  it('refuses a server that is no longer configured', () => {
    const dirs = freshDirs();
    writeGlobal(dirs, JSON.stringify({ mcpServers: { s: { command: 'x' } } }));
    const result = setMcpEnabled({
      dirs,
      name: 'gone',
      enabled: false,
      inProject: false,
      opId: 6,
    });
    expect(result.ok).toBe(false);
    expect(result.output).toContain('no longer configured');
  });

  it('leaves no temporary file behind', () => {
    const dirs = freshDirs();
    const file = writeGlobal(
      dirs,
      JSON.stringify({ mcpServers: { s: { command: 'x' } } }),
    );
    setMcpEnabled({
      dirs,
      name: 's',
      enabled: false,
      inProject: false,
      opId: 8,
    });
    expect(existsSync(`${file}.amulet-tmp`)).toBe(false);
  });
});

describe('setMcpExposure', () => {
  it('writes the exposure where the server lives, and never a project override', () => {
    const dirs = freshDirs();
    trust(dirs);
    const global = writeGlobal(
      dirs,
      JSON.stringify(
        {
          mcpServers: {
            s: { command: 'x', toolExposure: { search_code: 'direct' } },
          },
        },
        null,
        2,
      ),
    );
    const result = setMcpExposure({
      dirs,
      name: 's',
      exposure: 'hidden',
      opId: 1,
    });
    expect(result).toMatchObject({ op: 'exposure', ok: true, savedTo: global });
    expect(JSON.parse(readFileSync(global, 'utf8')).mcpServers.s).toEqual({
      command: 'x',
      toolExposure: { search_code: 'direct' },
      exposure: 'hidden',
    });
  });

  it('deletes the key when the choice is pi\u2019s default', () => {
    const dirs = freshDirs();
    const file = writeGlobal(
      dirs,
      JSON.stringify({
        mcpServers: { s: { command: 'x', exposure: 'direct' } },
      }),
    );
    expect(
      setMcpExposure({ dirs, name: 's', exposure: 'codemode', opId: 2 }).ok,
    ).toBe(true);
    expect(readFileSync(file, 'utf8')).not.toContain('exposure');
  });
});
