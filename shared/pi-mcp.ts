/**
 * pi's MCP configuration, mirrored — the single owner of every `mcp.json` rule in Amulet.
 *
 * pi 1.5.2 has **no API for this**. There is no `mcp` RPC command (`docs/rpc-commands.md` names none),
 * the ExtensionAPI only lets an extension *add* a server for its own session
 * (`pi.registerMcpServer` / `getMcpServers`, `dist/core/extensions/types.d.ts:1420-1437`), the built-in
 * MCP extension publishes nothing on a shared symbol, and the shell half — `pi mcp add|remove|list|
 * login|logout` — cannot enable, disable, or move scope at all (`docs/cli.md:341-356`). So the file is
 * the interface, exactly as it is for pi's own `/mcp` TUI and for Amulet's packages dialog: pi reads
 * `mcp.json` at session start and `/mcp` writes `enabled`/`exposure` back into it.
 *
 * What is mirrored here is pi's reader and writer, not a paraphrase of them:
 * `dist/extensions/mcp/config.js` (`loadMcpConfig`, `updateMcpServerConfig`, `editMcpServers`), which
 * delegates the entry shape to `@earendil-works/pi-mcp/dist/{config,naming}.js` and the exposure fields
 * to `dist/core/mcp-servers.js`. `shared/pi-mcp.test.ts` pins each rule to a line of that code, and
 * `node scripts/mcp-probe.mjs` replays the writer against pi's **own module** in the installed runtime
 * — the parity proof a paraphrase cannot give itself.
 *
 * Nothing here touches the filesystem, so the whole rule set is unit-testable and shareable with the
 * webview.
 */

/** Which `mcp.json` a server comes from: pi's "global" (agent dir) and "project" (`.pi/`). */
export type McpScope = 'global' | 'project';

/** How a server's tools reach the model (`docs/mcp.md`, `dist/core/mcp-servers.js:44`). */
export type McpExposure = 'codemode' | 'deferred' | 'direct' | 'hidden';

/** pi's default: callable from codemode scripts, never declared to the model. */
export const MCP_DEFAULT_EXPOSURE: McpExposure = 'codemode';

/** Older name accepted in configs and rewritten by pi's validator (`dist/core/mcp-servers.js:47`). */
const MCP_EXPOSURE_ALIASES: Record<string, McpExposure> = {
  'codemode-deferred': 'codemode',
};

/**
 * The exposure menu of `/mcp`: pi's own `EXPOSURE_DESCRIPTIONS`
 * (`dist/extensions/mcp/index.js:46-50`) plus `hidden`, which is a valid `McpExposure` and is described
 * by the table in `docs/mcp.md` but is missing from that object.
 */
export const MCP_EXPOSURES: {
  value: McpExposure;
  label: string;
  hint: string;
}[] = [
  {
    value: 'codemode',
    label: 'codemode',
    hint: 'called from codemode scripts, which find them with searchTools()',
  },
  {
    value: 'deferred',
    label: 'deferred',
    hint: 'not declared until tool_search loads them, then called directly; no codemode needed',
  },
  {
    value: 'direct',
    label: 'direct',
    hint: 'declared to the model like built-in tools',
  },
  { value: 'hidden', label: 'hidden', hint: 'registered but unreachable' },
];

/** Fields a project entry may set on a server the global file defines (`config.js:34`). */
export const MCP_OVERRIDE_KEYS = [
  'enabled',
  'exposure',
  'toolExposure',
] as const;

/** `SERVER_NAME` of `@earendil-works/pi-mcp/dist/config.js:22`. */
const MCP_SERVER_NAME = /^[A-Za-z0-9_-]+$/;

/** One `mcpServers` entry, kept as written. Only the fields pi's `/mcp` edits are ever changed. */
export type McpServerEntry = Record<string, unknown>;

/** One parsed `mcp.json`. `error` is set when the file exists but is unreadable or unparseable. */
export interface McpFile {
  path: string;
  scope: McpScope;
  exists: boolean;
  /** The `mcpServers` object in the file's own key order, empty when the file has none. */
  servers: Record<string, McpServerEntry>;
  /** Content alone, so an mtime-only rewrite by pi does not read as a pending change. */
  fingerprint: string;
  errors: string[];
  /** The file's own `autoEnableCodemode`, absent when the file does not set it. */
  autoEnableCodemode?: boolean;
}

/** A server as the dialog sees it: the global entry, with the project override folded in. */
export interface McpServerRow {
  name: string;
  /** The file that *defines* the server. */
  scope: McpScope;
  source: string;
  /** The project `mcp.json` when it overrides this global server (`config.js:36` `McpServerEntry.override`). */
  override?: string;
  /** Effective values, i.e. the override applied. */
  enabled: boolean;
  exposure: McpExposure;
  /** How many `toolExposure` entries the effective config carries. */
  toolOverrides: number;
  /** `command args…` or the URL — pi's `describeTransport` (`index.js:183-188`). */
  transport: string;
  description?: string;
  /** Why pi would refuse this entry, when it would. pi reports and skips; so does the dialog. */
  error?: string;
}

export interface McpPatch {
  enabled?: boolean;
  exposure?: McpExposure;
}

/** `stripBom`, as Amulet's other pi-file readers do it. */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `isMcpServerOverride` of `@earendil-works/pi-mcp/dist/config.js:151`. */
export function isMcpServerOverride(entry: Record<string, unknown>): boolean {
  return (
    entry.command === undefined &&
    entry.url === undefined &&
    entry.type === undefined
  );
}

/** `mcpNamespace` of `@earendil-works/pi-mcp/dist/naming.js:26`: names differing only in `-`/`_` collide. */
export function mcpNamespaceOf(name: string): string {
  return `mcp__${name.replace(/-/g, '_')}`;
}

/** An exposure with pi's alias resolved; unknown values come back unchanged. */
export function resolveMcpExposure(value: unknown): McpExposure | string {
  if (typeof value !== 'string') return MCP_DEFAULT_EXPOSURE;
  return MCP_EXPOSURE_ALIASES[value] ?? value;
}

/** `exposureOf` of `dist/extensions/mcp/index.js:60`, with the alias resolved. */
export function mcpExposureOf(config: Record<string, unknown>): McpExposure {
  const value = resolveMcpExposure(config.exposure);
  return MCP_EXPOSURES.some((exposure) => exposure.value === value)
    ? (value as McpExposure)
    : MCP_DEFAULT_EXPOSURE;
}

/** Whether the entry is a definition or an override of one. */
export function isMcpEnabled(config: Record<string, unknown>): boolean {
  return config.enabled !== false;
}

/** `describeTransport` of `dist/extensions/mcp/index.js:183`. */
export function mcpTransportOf(config: Record<string, unknown>): string {
  if (typeof config.url === 'string') return config.url;
  if (typeof config.command === 'string') {
    const args = Array.isArray(config.args)
      ? config.args.filter((arg): arg is string => typeof arg === 'string')
      : [];
    return [config.command, ...args].join(' ');
  }
  return '';
}

/** Deterministic key order, so a re-serialised file with the same content fingerprints the same. */
export function mcpStableKey(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) return `[${value.map(mcpStableKey).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${mcpStableKey(record[key])}`)
    .join(',')}}`;
}

/**
 * Read one `mcp.json` out of its text. Port of `readConfigFile` (`config.js:38-96`) minus the
 * filesystem and minus pi's full validator: an entry this file cannot name a transport for is reported
 * the way pi reports it and still listed, because a server pi skipped at startup is the main reason a
 * human opens the dialog.
 */
export function parseMcpFile(input: {
  path: string;
  scope: McpScope;
  text: string | null;
  readError?: string;
}): McpFile {
  const file: McpFile = {
    path: input.path,
    scope: input.scope,
    exists: input.text !== null,
    servers: {},
    fingerprint: '',
    errors: [],
  };
  if (input.readError) {
    file.errors.push(`${input.path}: ${input.readError}`);
    return file;
  }
  if (input.text === null) return file;

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripBom(input.text));
  } catch (err) {
    file.errors.push(
      `${input.path}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return file;
  }
  if (
    !isRecord(parsed) ||
    (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))
  ) {
    file.errors.push(
      `${input.path}: expected an object with an "mcpServers" object`,
    );
    return file;
  }
  if (typeof parsed.autoEnableCodemode === 'boolean') {
    file.autoEnableCodemode = parsed.autoEnableCodemode;
  } else if (parsed.autoEnableCodemode !== undefined) {
    file.errors.push(`${input.path}: autoEnableCodemode must be a boolean`);
  }
  const servers = parsed.mcpServers;
  if (servers === undefined) return file;
  file.fingerprint = mcpStableKey(servers);
  file.servers = servers as Record<string, McpServerEntry>;
  return file;
}

/** Why pi would skip an entry, or undefined when it connects to it. Mirrors pi's own messages. */
function entryProblem(name: string, entry: McpServerEntry): string | undefined {
  if (!MCP_SERVER_NAME.test(name)) {
    return `invalid server name "${name}" (use letters, digits, "_" and "-")`;
  }
  if (!isRecord(entry)) return `server "${name}" must be an object`;
  if (entry.type === 'sse') {
    return `server "${name}": legacy SSE transport is not supported; use the streamable HTTP URL`;
  }
  if (typeof entry.url === 'string') return undefined;
  if (typeof entry.command === 'string') return undefined;
  return `server "${name}" needs either "command" (stdio) or "url" (streamable HTTP)`;
}

function rowOf(
  name: string,
  config: McpServerEntry,
  scope: McpScope,
  source: string,
  override?: string,
  error?: string,
): McpServerRow {
  const description = config.description;
  const toolExposure = config.toolExposure;
  return {
    name,
    scope,
    source,
    ...(override ? { override } : {}),
    enabled: isMcpEnabled(config),
    exposure: mcpExposureOf(config),
    toolOverrides: isRecord(toolExposure)
      ? Object.keys(toolExposure).length
      : 0,
    transport: mcpTransportOf(config),
    ...(typeof description === 'string' && description.trim()
      ? { description: description.trim() }
      : {}),
    ...(error ? { error } : {}),
  };
}

/**
 * Fold the global file and the project file into the rows `/mcp` would list, in pi's precedence:
 * a project entry replaces a global one of the same name, a project entry that is only
 * `enabled`/`exposure`/`toolExposure` *overrides* a global server instead of replacing it, and a name
 * that shares a namespace with another is an error and is dropped (`config.js:63-95`).
 *
 * `projectAvailable` is the trusted project's `mcp.json` path — undefined when the project is not
 * trusted, which is also how pi decides whether "…in this project" is an option at all.
 */
export function mergeMcpFiles(files: {
  global: McpFile;
  project?: McpFile;
}): McpServerRow[] {
  // Config first, row last: an override folds into the *config*, the way pi folds it
  // (`{ ...base.config, ...value }`, config.js:79), not into the row it was rendered from.
  const loaded = new Map<
    string,
    {
      config: McpServerEntry;
      scope: McpScope;
      source: string;
      override?: string;
      error?: string;
    }
  >();
  const get = (name: string) => loaded.get(name);
  for (const file of [files.global, files.project]) {
    if (!file) continue;
    for (const [name, entry] of Object.entries(file.servers)) {
      const record = isRecord(entry) ? entry : {};
      if (file.scope === 'project' && isMcpServerOverride(record)) {
        const base = get(name);
        const extra = Object.keys(record).filter(
          (key) => !(MCP_OVERRIDE_KEYS as readonly string[]).includes(key),
        );
        if (!base) {
          file.errors.push(
            `${file.path}: server "${name}" needs "command" or "url", or a global server to override`,
          );
        } else if (extra.length > 0) {
          file.errors.push(
            `${file.path}: server "${name}": an override can only set ${MCP_OVERRIDE_KEYS.join(', ')}`,
          );
        } else {
          loaded.set(name, {
            ...base,
            config: { ...base.config, ...record },
            override: file.path,
          });
        }
        continue;
      }
      const problem = entryProblem(name, record);
      if (problem) {
        file.errors.push(`${file.path}: ${problem}`);
        loaded.set(name, {
          config: record,
          scope: file.scope,
          source: file.path,
          error: problem,
        });
        continue;
      }
      const clash = [...loaded.keys()].filter(
        (other) =>
          other !== name && mcpNamespaceOf(other) === mcpNamespaceOf(name),
      )[0];
      if (clash) {
        file.errors.push(
          `${file.path}: server "${name}" conflicts with "${clash}"`,
        );
        loaded.set(name, {
          config: record,
          scope: file.scope,
          source: file.path,
          error: `conflicts with "${clash}"`,
        });
        continue;
      }
      loaded.set(name, {
        config: record,
        scope: file.scope,
        source: file.path,
      });
    }
  }
  return [...loaded.entries()].map(([name, entry]) =>
    rowOf(
      name,
      entry.config,
      entry.scope,
      entry.source,
      entry.override,
      entry.error,
    ),
  );
}

/** The third field of pi's `/mcp` row description (`index.js:682`). */
export function mcpScopeLabelOf(row: McpServerRow): string {
  return row.override ? 'global, project override' : row.scope;
}

/** pi's `disabled` / `connected · N tools` / … for a config-only view: no connection, so two states. */
export function mcpStateLabelOf(row: McpServerRow): string {
  return row.enabled ? 'enabled' : 'disabled';
}

/** `${state} · ${exposure} · ${scope}` — the line of the `/mcp` server list. */
export function mcpRowSummaryOf(row: McpServerRow): string {
  return [mcpStateLabelOf(row), row.exposure, mcpScopeLabelOf(row)].join(' · ');
}

/**
 * The effective `autoEnableCodemode`: the project value over the global value over pi's default of
 * true (`config.js:56-60` — "a project value overrides the user-level value").
 */
export function mcpAutoEnableCodemode(files: {
  global: McpFile;
  project?: McpFile;
}): boolean {
  return (
    files.project?.autoEnableCodemode ?? files.global.autoEnableCodemode ?? true
  );
}

/** The hint line of one exposure, in pi's own words. */
export function mcpExposureHint(exposure: McpExposure): string {
  return (
    MCP_EXPOSURES.find((choice) => choice.value === exposure)?.hint ??
    "not one of pi's exposures"
  );
}

/** The `details` block of pi's `MCP server <name>` view (`index.js:736-741`). */
export function mcpDetailLinesOf(row: McpServerRow): string[] {
  return [
    row.transport || '(no command or url)',
    `${row.scope}: ${row.source}`,
    ...(row.override ? [`project override: ${row.override}`] : []),
    `State: ${mcpStateLabelOf(row)}`,
  ];
}

/**
 * Where a click on a row's control writes, in pi's own rule (`saveConfig`, `index.js:547-559`): the
 * project file when the human asked for a project override, else the file that already owns the
 * setting — which is the override when there is one, so a later change lands where the first did.
 */
export function mcpWriteTargetOf(
  row: McpServerRow,
  projectFile: string,
  inProject: boolean,
): { path: string; scope: McpScope; override: boolean } {
  if (row.override)
    return { path: row.override, scope: 'project', override: true };
  if (inProject) return { path: projectFile, scope: 'project', override: true };
  return { path: row.source, scope: row.scope, override: false };
}

/** Whether "…in this project" is offered for a row at all (`inProject`, `index.js:708`). */
export function mcpCanOverrideInProject(
  row: McpServerRow,
  projectAvailable: boolean,
): boolean {
  return (
    row.scope === 'global' && row.override === undefined && projectAvailable
  );
}

/**
 * `editMcpServers` + `updateMcpServerConfig` of `config.js:98-135,157-175`, as a pure text transform.
 *
 * The two rules worth reading twice:
 * - **Defaults are deleted, not written** — `enabled: true` and `exposure: "codemode"` remove the key,
 *   because both are pi's defaults and a file full of defaults hides the one thing a human set.
 *   An *override* entry is exempt: it replaces the global server, so it must state the default
 *   explicitly or it would inherit whatever the global file says next month (`keepDefaults`).
 * - **Unrelated content is kept**, including the file's own indentation, and a missing entry is added
 *   only when `override` allows it. pi throws otherwise; this returns the error instead of throwing.
 */
export function patchMcpServerText(
  text: string | null,
  name: string,
  patch: McpPatch,
  options: { override?: boolean } = {},
): { changed: boolean; text: string } | { error: string } {
  let parsed: unknown;
  try {
    parsed = text === null ? {} : JSON.parse(stripBom(text));
  } catch (err) {
    return {
      error: `expected a JSON object: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (
    !isRecord(parsed) ||
    (parsed.mcpServers !== undefined && !isRecord(parsed.mcpServers))
  ) {
    return { error: 'expected an object with an "mcpServers" object' };
  }
  let servers = isRecord(parsed.mcpServers) ? parsed.mcpServers : undefined;
  if (servers === undefined) {
    if (!options.override)
      return { error: `the file does not define MCP server "${name}"` };
    servers = {};
    parsed.mcpServers = servers;
  }
  let server = servers[name];
  if (server === undefined && options.override) {
    server = {};
    servers[name] = server;
  }
  if (!isRecord(server)) {
    return { error: `the file does not define MCP server "${name}"` };
  }
  const keepDefaults = isMcpServerOverride(server);
  const next: McpServerEntry = { ...server };
  let changed = false;
  if (patch.enabled !== undefined) {
    const before = isMcpEnabled(server);
    if (patch.enabled && !keepDefaults) delete next.enabled;
    else next.enabled = patch.enabled;
    changed = changed || before !== isMcpEnabled(next);
  }
  if (patch.exposure !== undefined) {
    const before = mcpExposureOf(server);
    if (patch.exposure === MCP_DEFAULT_EXPOSURE && !keepDefaults)
      delete next.exposure;
    else next.exposure = patch.exposure;
    changed = changed || before !== mcpExposureOf(next);
  }
  if (!changed) return { changed: false, text: text ?? '' };
  servers[name] = next;
  const indent = (text && /^([ \t]+)\S/m.exec(text)?.[1]) || '  ';
  return { changed: true, text: `${JSON.stringify(parsed, null, indent)}\n` };
}
