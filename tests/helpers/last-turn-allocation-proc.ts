/**
 * Child process of tests/core/sessions/last-turn-allocation.test.ts: what the turn-end readers of a
 * session's last words allocate (sessions/session-request-notify.ts readLastTurn, readLastWords,
 * readLastTurnWroteWords; sessions/reply-language-stop.ts and approvals/asker-context.ts read the same
 * way), on one long transcript.
 *
 * Run with the collector off (BUN_JSC_useGC=0), as tests/helpers/late-end-allocation-proc.ts is: the
 * process's resident memory grows by everything allocated, garbage included.
 *
 * Made-up data only: one transcript of LAST_TRANSCRIPT_MB (its newest LAST_TAIL_MB written as turns of
 * a long tool output and a reply, the rest a hole never read), the file of a session of a task.
 * Modes (LAST_MODE):
 *
 *   one    one readLastTurn, on a session read by nothing before
 *   edge   the readers one turn end runs at once (the request watch, the report's phase, the turn-end
 *          ask, a handoff): readLastTurn twice, readLastWords, readLastTurnWroteWords
 *   pages  LAST_SESSIONS sessions paged back to their start in turn, one page of each at a time, as an
 *          agent's script reads many tasks' history (tests/core/sessions/older-pages-read.test.ts)
 *
 * Prints one JSON line. The parent gives it an empty HOME (OPEN_WALNUT_HOME and WALNUT_DAEMON_DIR
 * inside it) and removes it after.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'bun:test';

const ROOT = path.resolve(import.meta.dir, '../..');
const home = process.env.HOME!;
if (!home || !process.env.OPEN_WALNUT_HOME?.startsWith(home) || os.homedir() !== home) throw new Error('run me with HOME and OPEN_WALNUT_HOME set to a temp dir');

const MODE = process.env.LAST_MODE ?? 'edge';
const TRANSCRIPT_MB = Number(process.env.LAST_TRANSCRIPT_MB ?? 34);
const TAIL_MB = Math.min(TRANSCRIPT_MB, Number(process.env.LAST_TAIL_MB ?? 12));
const MB = 1024 * 1024;
/** MB of the CLI's own request records written after the last turn (`api-request` and its kin, LAST_NOISE_MB). */
const NOISE_MB = Number(process.env.LAST_NOISE_MB ?? 0);
const CWD = path.join(home, 'work');
const sid = (k: number) => `5e55104b-0000-4000-8000-${String(k).padStart(12, '0')}`;

// Files are read through a reader that reads only the range asked, counted (as late-end-allocation-proc.ts).
const { mockLocalDaemonReader } = await import(path.join(ROOT, 'tests/helpers/mock-local-daemon-reader.ts'));
const readerModule = mockLocalDaemonReader();
const proto = readerModule.DaemonFileReader.prototype as { resolve(p: string): Promise<string | null>; readRangeBytes: unknown };
const io = { reads: 0, bytes: 0, whole: 0 };
async function readFrom(abs: string, start: number, length: number) {
  io.reads++;
  const fh = await fsp.open(abs, 'r');
  try {
    const size = (await fh.stat()).size;
    const n = Math.max(0, Math.min(length, size - start));
    const buf = Buffer.alloc(n);
    if (n > 0) await fh.read(buf, 0, n, start);
    io.bytes += n;
    return { buf, size, n };
  } finally { await fh.close(); }
}
proto.readRangeBytes = async function (this: typeof proto, p: string, start: number, length: number) {
  const abs = await this.resolve(p);
  if (!abs) return null;
  const { buf, size, n } = await readFrom(abs, start, length);
  return { buf, fileSize: size, eof: start + n >= size };
};
(proto as unknown as { readFileRangeBuffer: unknown }).readFileRangeBuffer = async function (this: typeof proto, p: string, start: number) {
  const abs = await this.resolve(p);
  if (!abs) return null;
  const { buf, size } = await readFrom(abs, start, Number.MAX_SAFE_INTEGER);
  return { buf, fileSize: size };
};
// A whole-file read is another method: counted too, or a reader that reads whole files reads "nothing".
const whole = proto as unknown as { readFile(p: string): Promise<string | null> };
const readWhole = whole.readFile;
whole.readFile = async function (this: typeof proto, p: string) {
  const text = await readWhole.call(this, p);
  if (text !== null) { if (p.endsWith('.jsonl')) io.whole++; io.reads++; io.bytes += Buffer.byteLength(text); }
  return text;
};
for (const spec of ['src/core/daemon-file-reader.ts', 'src/core/daemon-file-reader.js']) mock.module(path.join(ROOT, spec), () => readerModule);

await import(path.join(ROOT, 'src/core/config-manager.ts'));
const { createSessionRecord } = await import(path.join(ROOT, 'src/core/session-tracker.ts'));
const { addTask } = await import(path.join(ROOT, 'src/core/task-manager.ts'));
const notify = await import(path.join(ROOT, 'src/core/sessions/session-request-notify.ts'));
const { noteTurnEnd } = await import(path.join(ROOT, 'src/core/sessions/turn-ends.ts'));

const encoded = CWD.replace(/[^a-zA-Z0-9]/g, '-');
const fileOf = (k: number) => path.join(home, '.claude', 'projects', encoded, `${sid(k)}.jsonl`);
const t0 = Date.UTC(2026, 10, 1);

/** A transcript `bytes` long, its newest `tail` written as turns (his message, a tool call, a long output, the reply). */
function writeTranscript(file: string, bytes: number, tail: number): number {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  let pos = Math.max(1, bytes - tail), size = 0, n = 0, chunk: string[] = [];
  const flush = () => { const b = Buffer.from(chunk.join('')); fs.writeSync(fd, b, 0, b.length, pos); pos += b.length; chunk = []; };
  const push = (o: unknown) => { const l = JSON.stringify(o) + '\n'; chunk.push(l); size += Buffer.byteLength(l); };
  const base = { sessionId: 'any', cwd: CWD, version: '2.1.300', isSidechain: false, userType: 'external' };
  fs.writeSync(fd, Buffer.from('\n'), 0, 1, pos - 1);
  const noise = NOISE_MB * MB;
  while (size < tail - noise) {
    const at = (s: number) => new Date(t0 + n * 60_000 + s * 1000).toISOString();
    push({ ...base, type: 'user', uuid: `u${n}`, parentUuid: n ? `z${n - 1}` : null, timestamp: at(0), message: { role: 'user', content: `please water bed ${n}` } });
    push({ ...base, type: 'assistant', uuid: `a${n}`, parentUuid: `u${n}`, timestamp: at(1), message: { id: `m${n}a`, role: 'assistant', content: [{ type: 'text', text: `Checking bed ${n}.` }, { type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command: `cat bed-${n}.log` } }] } });
    push({ ...base, type: 'user', uuid: `r${n}`, parentUuid: `a${n}`, timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'soil reading \u00e9\u4e2d '.repeat(1500) }] }, toolUseResult: { stdout: 'x'.repeat(20_000), stderr: '' } });
    push({ ...base, type: 'assistant', uuid: `z${n}`, parentUuid: `r${n}`, timestamp: at(3), message: { id: `m${n}z`, role: 'assistant', content: [{ type: 'text', text: `Bed ${n} is watered \u4e2d\u6587 `.repeat(20) }] } });
    n++;
    if (chunk.length > 400) flush();
  }
  // What the CLI writes for each request it sends: parameters and digests of every message, no words.
  for (let i = 0; size < tail; i++) {
    push({ type: 'api-request', sessionId: 'any', timestamp: new Date(t0 + n * 60_000 + i).toISOString(), requestId: `req${i}`, digests: Array.from({ length: 600 }, (_, d) => ({ i: d, sha: `${i}-${d}-0123456789abcdef0123456789abcdef` })) });
  }
  flush();
  fs.closeSync(fd);
  return n;
}

// Each session its own task (a task has one active session).
let turnsOf = 0;
const SESSIONS = Number(process.env.LAST_SESSIONS ?? 3);
for (let k = 0; k < SESSIONS; k++) {
  const { task } = await addTask({ title: `Water bed row ${k}` });
  turnsOf = writeTranscript(fileOf(k), TRANSCRIPT_MB * MB, TAIL_MB * MB);
  await createSessionRecord(sid(k), task.id, 'garden', CWD);
}
const rss = () => process.memoryUsage().rss;
const mbOf = (b: number) => Math.round(b / MB);

// Warm the modules and every path, on a session measured by nothing below.
const warm = await notify.readLastTurn(sid(Math.min(2, SESSIONS - 1)));
const out: Record<string, unknown> = { mode: MODE, transcriptMb: TRANSCRIPT_MB, tailMb: TAIL_MB, warmWords: !!warm?.words?.text };
const k = MODE === 'one' ? 0 : 1;
const at = rss(); const r0 = io.reads, b0 = io.bytes;
const t = performance.now();
if (MODE === 'one') {
  const got = await notify.readLastTurn(sid(k));
  out.words = got?.words?.text?.slice(0, 40);
} else if (MODE === 'pages') {
  const { buildSessionTranscript } = await import(path.join(ROOT, 'src/core/session-projection.ts'));
  type Row = { role: string; text: string; timestamp: string; msgId?: string; kind?: string };
  const place = new Map<number, { before: string; beforeId?: string }>();
  const said = new Map<number, Set<string>>();
  let pages = 0;
  const open = new Set(Array.from({ length: SESSIONS }, (_, i) => i));
  while (open.size) {
    for (const i of [...open]) {
      const at0 = place.get(i);
      const page = await buildSessionTranscript(sid(i), { visible: 200, ids: true, ...(at0 ?? {}) }) as { messages: Row[]; truncated?: boolean };
      pages++;
      const words = said.get(i) ?? new Set<string>();
      for (const m of page.messages) if (m.role === 'user' && !m.kind) words.add(m.text);
      said.set(i, words);
      const first = page.messages[0];
      if (!first || !page.truncated || (at0 && first.timestamp === at0.before && first.msgId === at0.beforeId)) { open.delete(i); continue; }
      place.set(i, { before: first.timestamp, ...(first.msgId ? { beforeId: first.msgId } : {}) });
    }
  }
  Object.assign(out, { pages, turns: turnsOf, said: [...said.values()].map((w) => w.size) });
} else {
  // The readers of one turn end run after its triage noted that end (session-hooks/builtins.ts noteTurnEnd).
  noteTurnEnd(sid(k), Date.now() - 1_000);
  const got = await Promise.all([notify.readLastTurn(sid(k)), notify.readLastTurn(sid(k)), notify.readLastWords(sid(k)), notify.readLastTurnWroteWords(sid(k))]);
  out.words = (got[0] as { words?: { text?: string } } | undefined)?.words?.text?.slice(0, 40);
  out.wrote = got[3];
}
// maxRSS is in KB on Linux and in bytes on macOS.
const peakMb = Math.round(process.resourceUsage().maxRSS / (process.platform === 'darwin' ? MB : 1024));
Object.assign(out, { wholeReads: io.whole, peakMb, grewMb: mbOf(rss() - at), ms: Math.round(performance.now() - t), reads: io.reads - r0, readMb: mbOf(io.bytes - b0), readKb: Math.round((io.bytes - b0) / 1024) });
process.stdout.write(`${JSON.stringify(out)}\n`);
process.exit(0);
