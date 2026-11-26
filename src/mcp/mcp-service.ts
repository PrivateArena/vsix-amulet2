/**
 * The two `mcp.json` files, read and patched.
 *
 * Why a file reader and not the runtime: pi 1.5.2 offers **no other interface** for what this dialog
 * does. There is no `mcp` RPC command (`docs/rpc-commands.md` names none), the ExtensionAPI only lets
 * an extension register a server for its own session (`pi.registerMcpServer`, `getMcpServers`), the
 * built-in MCP extension publishes nothing on a shared symbol, and `pi mcp` has add / remove / list /
 * login / logout but no enable, no disable and no scope — and `pi mcp list` *connects* to every server,
 * which is not what a dialog opens for. So the file is the interface, exactly as it is for pi's own
 * `/mcp` TUI, which writes these same two files and nothing else. Rules live in `shared/pi-mcp.ts`;
 * this file only adds the filesystem and pi's trust gate.
 *
 * Every change is a **reload** away from taking effect: pi connects the servers of a session at
 * `session_start` (`docs/mcp.md` — "Run `/reload` after adding, removing, or changing a server outside
 * the session"), so a toggle never claims to have changed the running child.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  McpListResult,
  McpOpResult,
  McpOperation,
} from '../../shared/protocol';
import {
  mcpAutoEnableCodemode,
  mcpCanOverrideInProject,
  mcpWriteTargetOf,
  mergeMcpFiles,
  parseMcpFile,
  patchMcpServerText,
  type McpExposure,
  type McpFile,
  type McpServerRow,
} from '../../shared/pi-mcp';
import { resolveAgentDir } from '../runtime/bootstrap';
import { resolveProjectTrust } from '../packages/package-settings';

/** pi's project config folder, hardcoded by pi too (`CONFIG_DIR_NAME` of `dist/config.js:492`). */
const PI_CONFIG_DIR = '.pi';

/** Refuse to parse an `mcp.json` this big: it is hand-edited JSON, and a megabyte of it is corruption. */
const MCP_READ_LIMIT_BYTES = 4 * 1024 * 1024;

export interface McpDirs {
  /** `amulet.agentDir`, empty for pi's own default. */
  agentDir: string;
  /** The runtime working directory, which is what "project scope" means. */
  cwd: string;
}

export function globalMcpFile(dirs: McpDirs): string {
  return join(resolveAgentDir(dirs.agentDir, dirs.cwd), 'mcp.json');
}

export function projectMcpFile(dirs: McpDirs): string {
  return join(dirs.cwd, PI_CONFIG_DIR, 'mcp.json');
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readMcpFile(path: string, scope: McpFile['scope']): McpFile {
  try {
    if (!existsSync(path)) {
      return parseMcpFile({ path, scope, text: null });
    }
    const size = statSync(path).size;
    if (size > MCP_READ_LIMIT_BYTES) {
      return parseMcpFile({
        path,
        scope,
        text: null,
        readError: `is ${size} bytes, too large to read as a config file`,
      });
    }
    return parseMcpFile({ path, scope, text: readFileSync(path, 'utf8') });
  } catch (err) {
    return parseMcpFile({
      path,
      scope,
      text: null,
      readError: describeError(err),
    });
  }
}

/**
 * What pi reads for this folder: the global file, and the project file only when the project is
 * trusted — the same gate `loadMcpConfig` is called behind (`config.js:100-105`), so an untrusted
 * folder's file is neither listed, nor counted by {@link mcpFingerprintOf}, nor written to.
 */
function readMcpFiles(dirs: McpDirs): {
  global: McpFile;
  project?: McpFile;
  trusted: boolean;
} {
  const global = readMcpFile(globalMcpFile(dirs), 'global');
  const trusted = resolveProjectTrust(dirs).trusted;
  return trusted
    ? { global, project: readMcpFile(projectMcpFile(dirs), 'project'), trusted }
    : { global, trusted };
}

/** One fingerprint over what the runtimes loaded: content of the files pi actually reads. */
export function mcpFingerprintOf(dirs: McpDirs): string {
  const files = readMcpFiles(dirs);
  return [files.global, files.project]
    .filter((file): file is McpFile => file !== undefined)
    .map((file) => file.fingerprint)
    .join('');
}

/** Both files' problems, prefixed with the path pi prefixes them with. */
function collectErrors(files: (McpFile | undefined)[]): string[] {
  return files.flatMap((file) => (file ? file.errors : []));
}

/**
 * The dialog's listing: every configured server with its effective state, in file order (global first,
 * which is what makes a project override read as a modification of the row above it rather than a new
 * row). Unlike `pushPackages`, this never needs a live child — the files are the whole truth about
 * what is configured; only what the child has *connected* is a reload away.
 */
export function listMcpServers(options: {
  dirs: McpDirs;
  baseline: string | null;
  requestId: number;
}): McpListResult {
  const { dirs } = options;
  const files = readMcpFiles(dirs);
  const servers = mergeMcpFiles({
    global: files.global,
    project: files.project,
  });
  return {
    requestId: options.requestId,
    cwd: dirs.cwd,
    globalFile: globalMcpFile(dirs),
    projectFile: projectMcpFile(dirs),
    projectTrusted: files.trusted,
    servers,
    autoEnableCodemode: mcpAutoEnableCodemode({
      global: files.global,
      project: files.project,
    }),
    reloadRequired:
      options.baseline !== null && mcpFingerprintOf(dirs) !== options.baseline,
    errors: collectErrors([files.global, files.project]),
  };
}

/** Write one patched entry, in pi's shape: refuse rather than invent, and never rewrite by hand. */
function writePatch(
  path: string,
  name: string,
  patch: Parameters<typeof patchMcpServerText>[2],
  override: boolean,
): Pick<McpOpResult, 'ok' | 'savedTo' | 'unchanged' | 'output'> {
  let text: string | null = null;
  try {
    if (existsSync(path)) {
      const size = statSync(path).size;
      if (size > MCP_READ_LIMIT_BYTES) {
        return {
          ok: false,
          output: `Could not update ${path}: it is ${size} bytes, too large to read as a config file`,
        };
      }
      text = readFileSync(path, 'utf8');
    }
  } catch (err) {
    return {
      ok: false,
      output: `Could not update ${path}: ${describeError(err)}`,
    };
  }
  const patched = patchMcpServerText(text, name, patch, { override });
  if ('error' in patched) {
    return { ok: false, output: `Could not update ${path}: ${patched.error}` };
  }
  if (!patched.changed) return { ok: true, savedTo: path, unchanged: true };
  try {
    writeTextAtomic(path, patched.text);
  } catch (err) {
    return {
      ok: false,
      output: `Could not update ${path}: ${describeError(err)}`,
    };
  }
  return { ok: true, savedTo: path };
}

/**
 * Write through a temporary file and rename it over the target.
 *
 * pi writes this same file without holding a lock Amulet could see, so a concurrent write is possible
 * (a `/mcp` in a terminal, a second window on the same agent directory). What must never happen is pi
 * reading a half-written `mcp.json` — a corrupt config is a server that silently never connects — and a
 * rename is atomic within a directory, so pi sees either the old file or the new one.
 */
function writeTextAtomic(path: string, text: string): void {
  const temp = `${path}.amulet-tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(temp, text, 'utf8');
    renameSync(temp, path);
  } catch (err) {
    try {
      rmSync(temp, { force: true });
    } catch {
      /* the temp file is not the problem being reported */
    }
    throw err;
  }
}

/** The row a click addressed, or the reason the click is refused. */
function findRow(
  files: { global: McpFile; project?: McpFile; trusted: boolean },
  dirs: McpDirs,
  name: string,
): { row: McpServerRow } | { error: string } {
  const row = mergeMcpFiles(files).find((candidate) => candidate.name === name);
  if (!row) {
    return {
      error: `Could not change "${name}": it is no longer configured in ${files.global.path} or ${projectMcpFile(dirs)}.`,
    };
  }
  return { row };
}

function refused(
  op: McpOperation,
  opId: number,
  name: string,
  output: string,
): McpOpResult {
  return { op, opId, name, ok: false, output };
}

/** `setMcpEnabled` and `setMcpExposure` differ only in the patch they carry and the target they allow. */
function applyPatch(
  op: Extract<McpOperation, 'enable' | 'disable' | 'exposure'>,
  options: {
    dirs: McpDirs;
    name: string;
    opId: number;
    patch: { enabled?: boolean; exposure?: McpExposure };
    inProject: boolean;
  },
): McpOpResult {
  const { dirs, name, opId, patch, inProject } = options;
  const files = readMcpFiles(dirs);
  const found = findRow(files, dirs, name);
  if ('error' in found) return refused(op, opId, name, found.error);
  const row = found.row;
  if (inProject && !files.trusted) {
    return refused(
      op,
      opId,
      name,
      `The project folder ${dirs.cwd} is not trusted, so pi would not read its ${PI_CONFIG_DIR}/mcp.json. Change it globally, or trust the folder in a pi terminal first.`,
    );
  }
  if (inProject && !mcpCanOverrideInProject(row, files.trusted)) {
    return refused(
      op,
      opId,
      name,
      row.override
        ? `"${name}" already has a project override, and the override is where its setting is saved.`
        : `"${name}" is defined by the project itself, so there is no global setting to override.`,
    );
  }
  const target = mcpWriteTargetOf(row, projectMcpFile(dirs), inProject);
  const result = writePatch(target.path, name, patch, target.override);
  return { op, opId, name, ...result };
}

/**
 * Flip one server between connected and skipped. {@link inProject} is pi's "…in this project": a
 * project entry carrying only `enabled`, which replaces the global server's value and keeps its
 * credentials, rather than a copy of the whole entry.
 */
export function setMcpEnabled(options: {
  dirs: McpDirs;
  name: string;
  enabled: boolean;
  inProject: boolean;
  opId: number;
}): McpOpResult {
  return applyPatch(options.enabled ? 'enable' : 'disable', {
    dirs: options.dirs,
    name: options.name,
    opId: options.opId,
    patch: { enabled: options.enabled },
    inProject: options.inProject,
  });
}

/**
 * Change one server's exposure — the control that fixes "this server declared 250 tools". It saves
 * to the file that already owns the setting, exactly as `/mcp`'s Exposure menu does, and never offers a
 * project target: pi's own menu does not either.
 */
export function setMcpExposure(options: {
  dirs: McpDirs;
  name: string;
  exposure: McpExposure;
  opId: number;
}): McpOpResult {
  return applyPatch('exposure', {
    dirs: options.dirs,
    name: options.name,
    opId: options.opId,
    patch: { exposure: options.exposure },
    inProject: false,
  });
}
