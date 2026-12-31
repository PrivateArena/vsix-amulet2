// Timestamped `pi --mode rpc` capture: records the arrival ms of every wire event, so the client's
// own stamps for one response (its `message_start`, its first output delta, the runtime's
// `durationMs`) can be read beside the server's log line for the same call.
//   node scripts/rate-probe.mjs "<prompt>" /tmp/rate-events.jsonl && node scripts/rate-analyze.mjs /tmp/rate-events.jsonl
// PROBE_TIMEOUT raises the run's length; PI_BIN / PROBE_CWD pick the runtime and workspace.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { writeFileSync } from 'node:fs';

const promptText = process.argv[2] || 'Reply with exactly: OK';
const outPath = process.argv[3] || '/tmp/rate-events.jsonl';
const child = spawn(process.env.PI_BIN || 'pi', ['--mode', 'rpc'], {
  cwd: process.env.PROBE_CWD || '/tmp',
  stdio: ['pipe', 'pipe', 'pipe'],
});

const rows = [];
const t0 = Date.now();
const rl = createInterface({ input: child.stdout });
rl.on('line', (line) => {
  let obj;
  try {
    obj = JSON.parse(line);
  } catch {
    return;
  }
  rows.push({ t: Date.now() - t0, e: obj });
});
child.stderr.on('data', (d) =>
  console.log('[stderr]', String(d).trim().slice(0, 200)),
);

const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
setTimeout(() => send({ id: 'p1', type: 'prompt', message: promptText }), 1200);
const timeoutMs = Number(process.env.PROBE_TIMEOUT || 120000);
setTimeout(() => {
  writeFileSync(outPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  child.kill('SIGTERM');
  console.log('[done] events=' + rows.length, outPath);
  setTimeout(() => process.exit(0), 400);
}, timeoutMs);
