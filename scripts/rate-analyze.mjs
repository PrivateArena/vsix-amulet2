// Analyze a `scripts/rate-probe.mjs` capture: per assistant message, the stamps the client has,
// the pair the runtime reported, and the rate each formula gives — `ours(dur-ttft)` is what the
// "Working" bar prints, and it should match the server log's `gen=<n>t/s` for the same call.
import { readFileSync } from 'node:fs';

const rows = readFileSync(process.argv[2] || '/tmp/rate-events.jsonl', 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));

const msgs = [];
let cur = null;
for (const { t, e } of rows) {
  if (e.type === 'message_start') {
    const m = e.message ?? e.partial ?? e;
    if ((m.role ?? e.role) !== 'assistant') {
      cur = null;
      continue;
    }
    cur = { startAt: t, firstOut: null, lastOut: null };
    msgs.push(cur);
    continue;
  }
  if (e.type === 'message_update' && cur) {
    const ae = e.assistantMessageEvent;
    const ty = ae?.type;
    if (
      ty === 'text_delta' ||
      ty === 'thinking_delta' ||
      ty === 'toolcall_delta'
    ) {
      if (cur.firstOut == null) cur.firstOut = t;
      cur.lastOut = t;
    }
    continue;
  }
  if (e.type === 'message_end' && cur) {
    const m = e.message ?? {};
    cur.endAt = t;
    cur.out = m.usage?.output;
    cur.ms = m.durationMs;
    cur.stop = m.stopReason;
    cur.ts = m.timestamp;
    cur.types = (m.content || []).map((b) => b.type).join(',');
    cur.chunks = e.assistantMessageEvent?.type;
    cur = null;
  }
}

const r = (x) => (x == null ? '-' : Math.round(x * 10) / 10);
console.log(
  'msg  start  first  last   end   out  durMs  ttftCli spanCli  out/dur  ours(dur-ttft)  out/span  hop(end-last)',
);
msgs.forEach((m, i) => {
  const ttftCli =
    m.firstOut != null && m.startAt != null ? m.firstOut - m.startAt : null;
  const spanCli =
    m.firstOut != null && m.lastOut != null ? m.lastOut - m.firstOut : null;
  const naive = m.out && m.ms ? (m.out * 1000) / m.ms : null;
  const ours =
    m.out && m.ms && ttftCli != null && m.ms - ttftCli > 0
      ? (m.out * 1000) / (m.ms - ttftCli)
      : null;
  const span = m.out && spanCli > 0 ? (m.out * 1000) / spanCli : null;
  const hop = m.endAt != null && m.lastOut != null ? m.endAt - m.lastOut : null;
  console.log(
    [
      i,
      m.startAt,
      m.firstOut,
      m.lastOut,
      m.endAt,
      m.out,
      m.ms,
      ttftCli,
      spanCli,
      r(naive),
      r(ours),
      r(span),
      hop,
      m.stop,
      m.types,
    ]
      .map((v) => String(v ?? '-'))
      .join('  '),
  );
});
console.log(
  'event types seen:',
  [...new Set(rows.map((x) => x.e.type))].join(','),
);
