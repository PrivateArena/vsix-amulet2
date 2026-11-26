// Parity harness for `shared/pi-mcp.ts` + `src/mcp/mcp-service.ts` — the two files that edit pi's
// `mcp.json` in place of any API (pi 1.5.2 has none: no `mcp` RPC command, no extension API for
// configured servers, no `pi mcp` subcommand for enable/disable/scope).
//
//   node scripts/mcp-probe.mjs          # pi's own reader and writer vs Amulet's, on temp fixtures
//   node scripts/mcp-probe.mjs --cli    # also ask the real `pi mcp list --json` about the same files
//
// Nothing here needs a model or an API key: `mcp.json` is read and written by pi's config module, and
// `pi mcp list` is a shell command that loads no extensions and no provider. Fixtures live in a temp
// directory, so this never touches the user's own `~/.pi/agent/mcp.json`.
//
// It exits non-zero on the first difference it cannot explain, because a parity check that shrugs is
// worth nothing — which is the whole reason Amulet mirrors pi's code instead of trusting the docs.
import { spawnSync } from 'node:child_process';
import {
  cpSync,
  realpathSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = resolve(import.meta.dirname, '..');
const PI_BIN = process.env.PI_BIN || 'pi';
const wantCli = process.argv.includes('--cli');

// ---------------------------------------------------------------------------
// pi's own module, and Amulet's, side by side
// ---------------------------------------------------------------------------

/** The install the `pi` binary points at — a bundle-only or Bun-compiled install has no dist tree. */
function resolvePiConfigModule() {
  const found = spawnSync(PI_BIN, ['--version'], { encoding: 'utf8' });
  if (found.error || found.status !== 0) {
    return {
      error: `\`${PI_BIN} --version\` failed (${found.error ?? `exit ${found.status}`}). Set PI_BIN to the pi install to check against.`,
    };
  }
  const real = spawnSync('sh', ['-c', `command -v ${PI_BIN}`], {
    encoding: 'utf8',
  });
  const bin = (real.stdout || '').trim();
  if (!bin) return { error: `could not locate the \`${PI_BIN}\` executable` };
  // The launcher is a symlink into the package, so the *target* names the install.
  let dir = dirname(realpathSync(resolve(bin)));
  for (let up = 0; up < 6; up++, dir = dirname(dir)) {
    const manifest = join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    let name = '';
    try {
      name = JSON.parse(readFileSync(manifest, 'utf8')).name ?? '';
    } catch {
      continue;
    }
    if (!name.endsWith('pi-coding-agent')) continue;
    const config = join(dir, 'dist', 'extensions', 'mcp', 'config.js');
    if (!existsSync(config)) {
      return {
        error: `${dir} has no dist/extensions/mcp/config.js (a bundled or single-file install): pi's own reader cannot be reached.`,
      };
    }
    return { module: config, packageDir: dir, version: found.stdout.trim() };
  }
  return { error: `${bin} is not inside a pi-coding-agent package` };
}

/** Amulet's half, bundled on the spot: the probe reads no build artifact that could be stale. */
async function loadAmulet() {
  const outDir = join(root, 'tmp', 'probe-mcp');
  const bundle = (entry, name) =>
    build({
      entryPoints: [entry],
      bundle: true,
      format: 'esm',
      platform: 'node',
      outfile: join(outDir, `${name}.mjs`),
      logLevel: 'error',
    });
  await Promise.all([
    bundle('shared/pi-mcp.ts', 'pi-mcp'),
    bundle('src/mcp/mcp-service.ts', 'mcp-service'),
  ]);
  return {
    shared: await import(pathToFileURL(join(outDir, 'pi-mcp.mjs')).href),
    service: await import(pathToFileURL(join(outDir, 'mcp-service.mjs')).href),
  };
}

const piRef = resolvePiConfigModule();
if (piRef.error) {
  console.error(`SKIP-FAIL: ${piRef.error}`);
  process.exit(1);
}
const piConfig = await import(pathToFileURL(piRef.module).href);
const amulet = await loadAmulet();
console.log(`pi ${piRef.version} — reader/writer: ${piRef.module}`);

// ---------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------

const sandbox = mkdtempSync(join(tmpdir(), 'amulet-mcp-probe-'));
// The parity run is a lot of assertions away from this line, and a throw in between must not leave
// the fixtures on the ramdisk.
process.once('exit', () => rmSync(sandbox, { recursive: true, force: true }));
const agentDir = join(sandbox, 'agent');
const cwd = join(sandbox, 'project');
mkdirSync(join(cwd, '.pi'), { recursive: true });
// pi needs a stored yes: a folder with a `.pi/mcp.json` is trust-requiring, so it never trusts itself.
mkdirSync(agentDir, { recursive: true });
writeFileSync(join(agentDir, 'trust.json'), JSON.stringify({ [cwd]: true }));

const GLOBAL_SERVERS = {
  // The user's own case: a global server, disabled, with a description.
  rea: {
    command: '/opt/re/bin/rea',
    args: ['mcp'],
    description: 'Reverse Engineer Anything',
    enabled: false,
  },
  docs: {
    url: 'https://example.com/mcp',
    headers: { Authorization: 'Bearer ${DOCS_TOKEN}' },
    exposure: 'deferred',
    toolExposure: { search_code: 'direct', 'delete_*': 'hidden' },
  },
  // pi resolves this alias to `codemode` and rewrites the config copy it returns.
  aliased: {
    command: 'node',
    args: ['-e', '0'],
    exposure: 'codemode-deferred',
  },
  // A disabled http server: `pi mcp list` can report it without connecting to anything.
  off: { url: 'http://127.0.0.1:1/mcp', enabled: false },
  legacy: { type: 'sse', url: 'https://example.com/sse' },
  broken: {},
};

const PROJECT_SERVERS = {
  rea: { enabled: true },
  own: { command: 'uvx', args: ['tools-mcp'], enabled: false },
};

writeFileSync(
  join(agentDir, 'mcp.json'),
  `${JSON.stringify({ mcpServers: GLOBAL_SERVERS }, null, 2)}\n`,
);
writeFileSync(
  join(cwd, '.pi', 'mcp.json'),
  `${JSON.stringify({ mcpServers: PROJECT_SERVERS }, null, 2)}\n`,
);

const dirs = { agentDir, cwd };
let failures = 0;
const fail = (line) => {
  failures++;
  console.error(`  MISMATCH ${line}`);
};
const ok = (line) => console.log(`  ok  ${line}`);

// ---------------------------------------------------------------------------
// 1. the reader
// ---------------------------------------------------------------------------

console.log('\nreader: pi loadMcpConfig() vs Amulet listMcpServers()');
{
  const mine = amulet.service.listMcpServers({
    dirs,
    baseline: null,
    requestId: 1,
  });
  const theirs = piConfig.loadMcpConfig({
    agentDir,
    cwd,
    projectTrusted: true,
  });
  const shape = (row) => ({
    name: row.name,
    scope: row.scope,
    source: row.source,
    ...(row.override ? { override: row.override } : {}),
    enabled: row.enabled,
    exposure: row.exposure,
    transport: row.transport,
  });
  const mineRows = mine.servers.map(shape);
  const theirRows = theirs.servers.map((entry) =>
    shape({
      name: entry.name,
      scope: entry.scope,
      source: entry.source,
      override: entry.override,
      enabled: entry.config.enabled !== false,
      exposure: entry.config.exposure ?? 'codemode',
      transport:
        'url' in entry.config
          ? entry.config.url
          : [entry.config.command, ...(entry.config.args ?? [])].join(' '),
    }),
  );
  // pi *drops* an entry it cannot use and prints a diagnostic; Amulet lists it with the reason, the
  // way the Packages dialog lists a declaration pi skipped — a broken row is the answer to the
  // question that made the human open the dialog. So: the accepted rows must be identical, and the
  // rejected ones must be the same set, reported the same way.
  const accepted = new Set(theirRows.map((row) => row.name));
  const ourRejected = mineRows.filter((row) => !accepted.has(row.name));
  const compare = (a, b, label) => {
    if (JSON.stringify(a) === JSON.stringify(b))
      return ok(`${label}: ${a.length} rows identical`);
    console.error(
      `  --- pi\n${JSON.stringify(b, null, 2)}\n  --- amulet\n${JSON.stringify(a, null, 2)}`,
    );
    fail(label);
  };
  compare(
    mineRows.filter((row) => accepted.has(row.name)),
    theirRows,
    'accepted rows',
  );
  compare(
    ourRejected.map((row) => row.name),
    mine.servers.filter((row) => row.error).map((row) => row.name),
    'rejected entries listed with a reason',
  );
  for (const error of mine.errors) {
    if (
      !theirs.errors.some((line) =>
        error.endsWith(line.split(': ').slice(-1)[0]),
      )
    ) {
      fail(`error Amulet reports and pi does not: ${error}`);
    }
  }
  if (mine.errors.length)
    ok(`${mine.errors.length} entry problems, all of them pi's own sentences`);
  const extra = theirs.errors.filter(
    (line) =>
      !mine.errors.some((ours) => ours.endsWith(line.split(': ').slice(-1)[0])),
  );
  if (extra.length) {
    console.log(
      `  note  diagnostics only pi produces (fields Amulet does not check):\n        ${extra.join('\n        ')}`,
    );
  }
  if (mine.autoEnableCodemode !== (theirs.autoEnableCodemode ?? true)) {
    fail('autoEnableCodemode differs');
  }
  if (mine.projectFile !== theirs.projectConfig)
    fail('project file path differs');
}

// ---------------------------------------------------------------------------
// 2. the writer
// ---------------------------------------------------------------------------

console.log(
  '\nwriter: pi updateMcpServerConfig() vs Amulet patchMcpServerText()',
);
{
  const cases = [
    {
      label: 'disable a global server',
      file: 'agent',
      name: 'docs',
      patch: { enabled: false },
    },
    {
      label: 'enable it again (default key is deleted)',
      file: 'agent',
      name: 'rea',
      patch: { enabled: true },
    },
    {
      label: 'exposure to hidden',
      file: 'agent',
      name: 'rea',
      patch: { exposure: 'hidden' },
    },
    {
      label: 'exposure back to codemode (default)',
      file: 'agent',
      name: 'docs',
      patch: { exposure: 'codemode' },
    },
    {
      label: 'no-op write of the value it already has',
      file: 'agent',
      name: 'off',
      patch: { enabled: false },
    },
    {
      label: 'new project override of a global server',
      file: 'project',
      name: 'own2',
      patch: { enabled: false },
      override: true,
    },
    {
      label: 'override entry keeps an explicit default',
      file: 'project',
      name: 'rea',
      patch: { enabled: true },
    },
    {
      label: 'refused: file does not define the server',
      file: 'project',
      name: 'docs',
      patch: { enabled: false },
    },
  ];
  for (const testCase of cases) {
    const source =
      testCase.file === 'agent'
        ? join(agentDir, 'mcp.json')
        : join(cwd, '.pi', 'mcp.json');
    const copy = join(
      sandbox,
      `copy-${testCase.file}-${cases.indexOf(testCase)}.json`,
    );
    cpSync(source, copy);
    let theirs;
    try {
      piConfig.updateMcpServerConfig(copy, testCase.name, testCase.patch, {
        override: !!testCase.override,
      });
      theirs = { text: readFileSync(copy, 'utf8') };
    } catch (err) {
      theirs = { error: String(err.message ?? err) };
    }
    const mine = amulet.shared.patchMcpServerText(
      readFileSync(source, 'utf8'),
      testCase.name,
      testCase.patch,
      { override: !!testCase.override },
    );
    const mineText =
      'error' in mine
        ? { error: mine.error }
        : { text: mine.changed ? mine.text : readFileSync(source, 'utf8') };
    if ('error' in theirs && 'error' in mine) {
      ok(`${testCase.label}: both refuse (pi: ${theirs.error.split('\n')[0]})`);
      continue;
    }
    if ('error' in theirs || 'error' in mineText) {
      fail(
        `${testCase.label}: one side refused (pi=${'error' in theirs ? theirs.error : 'wrote'}, amulet=${'error' in mineText ? mineText.error : 'wrote'})`,
      );
      continue;
    }
    if (theirs.text === mineText.text) ok(testCase.label);
    else {
      console.error(`  --- pi\n${theirs.text}\n  --- amulet\n${mineText.text}`);
      fail(testCase.label);
    }
  }

  // And the file Amulet wrote must still be the file pi reads back with the value it was given.
  const written = amulet.shared.patchMcpServerText(
    readFileSync(join(agentDir, 'mcp.json'), 'utf8'),
    'docs',
    { exposure: 'direct' },
  );
  writeFileSync(join(agentDir, 'mcp.json'), written.text);
  const back = piConfig
    .loadMcpConfig({ agentDir, cwd, projectTrusted: true })
    .servers.find((entry) => entry.name === 'docs');
  if (back?.config.exposure === 'direct') ok('pi reads back what Amulet wrote');
  else
    fail(
      `pi read exposure=${back?.config.exposure} after Amulet wrote "direct"`,
    );
}

// ---------------------------------------------------------------------------
// 3. the real CLI, if asked
// ---------------------------------------------------------------------------

if (wantCli) {
  console.log('\ncli: pi mcp list --json on the same two files');
  const run = spawnSync(PI_BIN, ['mcp', 'list', '--json'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
    shell: false,
  });
  const stdout = (run.stdout || '').trim();
  const jsonStart = stdout.indexOf('{');
  if (jsonStart < 0) {
    console.error(`  --- stdout\n${stdout}\n  --- stderr\n${run.stderr}`);
    fail('pi mcp list --json printed no JSON');
  } else {
    const report = JSON.parse(stdout.slice(jsonStart));
    const mine = amulet.service.listMcpServers({
      dirs,
      baseline: null,
      requestId: 2,
    });
    const theirNames = report.servers.map((row) => row.name).sort();
    // The same allowance as above: Amulet also lists what pi skipped, and `pi mcp list` has already
    // proved which of those it refuses to connect to.
    const ourNames = mine.servers
      .filter((row) => !row.error)
      .map((row) => row.name)
      .sort();
    if (JSON.stringify(theirNames) === JSON.stringify(ourNames)) {
      ok(`same servers: ${ourNames.join(', ')}`);
    } else {
      fail(`pi lists [${theirNames}] and Amulet [${ourNames}]`);
    }
    for (const row of report.servers) {
      const ours = mine.servers.find(
        (candidate) => candidate.name === row.name,
      );
      if (!ours) continue;
      for (const field of ['enabled', 'exposure', 'scope', 'transport']) {
        if (ours[field] !== row[field])
          fail(`${row.name}.${field}: pi ${row[field]}, amulet ${ours[field]}`);
      }
      if ((ours.override ?? undefined) !== (row.override ?? undefined)) {
        fail(
          `${row.name}.override: pi ${row.override}, amulet ${ours.override}`,
        );
      }
    }
    ok('every field pi reports matches the row Amulet built');
    if (report.note) console.log(`  note  ${report.note}`);
  }
}

rmSync(sandbox, { recursive: true, force: true });
if (failures > 0) {
  console.error(`\n${failures} difference(s) from pi's own implementation.`);
  process.exit(1);
}
console.log(
  '\nAmulet reads and writes mcp.json exactly as the installed pi does.',
);
