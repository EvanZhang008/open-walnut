/**
 * Child process of tests/core/org/thread-answers-allocation.test.ts: what the thread answer reader
 * (org/thread-answers.ts rowsSinceRead, which runs on every turn end of a node with a message
 * waiting) allocates and reads on one long transcript.
 *
 * Run with the collector off (BUN_JSC_useGC=0), as tests/helpers/last-turn-allocation-proc.ts is: the
 * process's resident memory grows by everything allocated, garbage included.
 *
 * Made-up data only: one transcript of ANS_TRANSCRIPT_MB (its newest ANS_TAIL_MB written as turns of a
 * long tool output and a reply, a turn a minute, the rest a hole never read), the file of a session
 * of a task. Modes (ANS_MODE):
 *
 *   quiet  the last turn ends after six quiet hours; the read goes back to just before the turn
 *          before the quiet (a message waiting since then)
 *   busy   the read goes back ANS_BUSY_TURNS turns of the busy chat (about 12 MB), past the 4 MB tail and the 600 rows a page holds
 *   longturn  the chat ends in one tool turn of LONG_MB (a step a second, no answer), his message sent in
 *          its middle about 900 KB before the end (no new turn); the read goes back to just before it,
 *          the turn's start thousands of messages further back. A 22.5 MB file: its last window is 2.5 MB.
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

const MODE = process.env.ANS_MODE ?? 'quiet';
const TRANSCRIPT_MB = Number(process.env.ANS_TRANSCRIPT_MB ?? (MODE === 'longturn' ? 22.5 : 24));
const LONG_MB = 6;
/** How far before the end his mid-turn message sits (longturn). */
const LONG_HIS_BYTES = 900 * 1024;
const TAIL_MB = Math.min(TRANSCRIPT_MB, Number(process.env.ANS_TAIL_MB ?? 20));
const BUSY_TURNS = Number(process.env.ANS_BUSY_TURNS ?? 250);
const MB = 1024 * 1024;
const CWD = path.join(home, 'work');
const sid = (k: number) => `5e55104b-0000-4000-8000-${String(k).padStart(12, '0')}`;
const QUIET_MS = 6 * 3600_000;
/** longturn: when his mid-turn message was sent, per transcript. */
const hisAt: number[] = [];

// Files are read through a reader that reads only the range asked, counted (as last-turn-allocation-proc.ts).
const { mockLocalDaemonReader } = await import(path.join(ROOT, 'tests/helpers/mock-local-daemon-reader.ts'));
const readerModule = mockLocalDaemonReader();
const proto = readerModule.DaemonFileReader.prototype as { resolve(p: string): Promise<string | null>; readRangeBytes: unknown };
const io = { reads: 0, bytes: 0 };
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
for (const spec of ['src/core/daemon-file-reader.ts', 'src/core/daemon-file-reader.js']) mock.module(path.join(ROOT, spec), () => readerModule);

await import(path.join(ROOT, 'src/core/config-manager.ts'));
const { createSessionRecord } = await import(path.join(ROOT, 'src/core/session-tracker.ts'));
const { addTask } = await import(path.join(ROOT, 'src/core/task-manager.ts'));
const answers = await import(path.join(ROOT, 'src/core/org/thread-answers.ts'));

const encoded = CWD.replace(/[^a-zA-Z0-9]/g, '-');
const fileOf = (k: number) => path.join(home, '.claude', 'projects', encoded, `${sid(k)}.jsonl`);
// Old enough that every page is settled (a page of the live turn is not shared: transcript-page-share.ts).
const t0 = Date.now() - 20 * 24 * 3600_000;

/** A transcript `bytes` long, its newest `tail` written as turns; the last turn after six quiet hours. Returns each turn's start. */
function writeTranscript(file: string, bytes: number, tail: number): number[] {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  let pos = bytes - tail, size = 0, n = 0, chunk: string[] = [];
  const starts: number[] = [];
  const flush = () => { const b = Buffer.from(chunk.join('')); fs.writeSync(fd, b, 0, b.length, pos); pos += b.length; chunk = []; };
  const push = (o: unknown) => { const l = JSON.stringify(o) + '\n'; chunk.push(l); size += Buffer.byteLength(l); };
  const base = { sessionId: 'any', cwd: CWD, version: '2.1.300', isSidechain: false, userType: 'external' };
  fs.writeSync(fd, Buffer.from('\n'), 0, 1, pos - 1);
  const turn = (startMs: number) => {
    const at = (s: number) => new Date(startMs + s * 1000).toISOString();
    starts.push(startMs);
    push({ ...base, type: 'user', uuid: `u${n}`, parentUuid: n ? `z${n - 1}` : null, timestamp: at(0), message: { role: 'user', content: `please water bed ${n}` } });
    push({ ...base, type: 'assistant', uuid: `a${n}`, parentUuid: `u${n}`, timestamp: at(1), message: { id: `m${n}a`, role: 'assistant', content: [{ type: 'text', text: `Checking bed ${n}.` }, { type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command: `cat bed-${n}.log` } }] } });
    push({ ...base, type: 'user', uuid: `r${n}`, parentUuid: `a${n}`, timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'soil reading \u00e9\u4e2d '.repeat(1500) }] }, toolUseResult: { stdout: 'x'.repeat(20_000), stderr: '' } });
    push({ ...base, type: 'assistant', uuid: `z${n}`, parentUuid: `r${n}`, timestamp: at(3), message: { id: `m${n}z`, role: 'assistant', content: [{ type: 'text', text: `Bed ${n} is watered \u4e2d\u6587 `.repeat(20) }] } });
    n++;
    if (chunk.length > 400) flush();
  };
  const last = 60_000;
  if (MODE === 'longturn') {
    while (size < tail - LONG_MB * MB) turn(t0 + n * last);
    // One long tool turn: a call and its output a second, his message among them, no answer yet.
    let ms = t0 + n * last;
    push({ ...base, type: 'user', uuid: 'long-u', parentUuid: `z${n - 1}`, timestamp: new Date(ms).toISOString(), message: { role: 'user', content: 'sort every seed packet' } });
    let k = 0, his = false;
    while (size < tail) {
      ms += 1000;
      const at = new Date(ms).toISOString();
      if (!his && size >= tail - LONG_HIS_BYTES) {
        his = true;
        hisAt.push(ms);
        push({ ...base, type: 'user', uuid: `his${k}`, parentUuid: `lr${k - 1}`, timestamp: at, message: { role: 'user', content: 'and the tulip bulbs?' } });
      }
      push({ ...base, type: 'assistant', uuid: `la${k}`, parentUuid: k ? `lr${k - 1}` : 'long-u', timestamp: at, message: { id: `lm${k}`, role: 'assistant', content: [{ type: 'tool_use', id: `lt${k}`, name: 'Bash', input: { command: `sort packet-${k}` } }] } });
      push({ ...base, type: 'user', uuid: `lr${k}`, parentUuid: `la${k}`, timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `lt${k}`, content: `packet ${k} sorted `.repeat(50) }] } });
      k++;
      if (chunk.length > 400) flush();
    }
  } else {
    while (size < tail - 60_000) turn(t0 + n * last);
    // The turn that ended now: after six quiet hours.
    turn(t0 + n * last + QUIET_MS);
  }
  flush();
  fs.closeSync(fd);
  return starts;
}

// Each session its own task (a task has one active session).
const starts: number[][] = [];
for (const k of [0, 1]) {
  const { task } = await addTask({ title: `Water bed row ${k}` });
  starts.push(writeTranscript(fileOf(k), TRANSCRIPT_MB * MB, TAIL_MB * MB));
  await createSessionRecord(sid(k), task.id, 'garden', CWD);
}
const rss = () => process.memoryUsage().rss;
const mbOf = (b: number) => Math.round(b / MB);
/** Where the read goes back to (rowsFromFor's `since`): a minute before a turn's start. */
const sinceOf = (s: number[], k: number) => new Date((MODE === 'busy' ? s[s.length - 1 - BUSY_TURNS]! : MODE === 'longturn' ? hisAt[k]! : s[s.length - 2]!) - 60_000).toISOString();

// Warm the modules and every path, on a session measured by nothing below.
const warm = await answers._rowsSinceReadForTesting(sid(1), sinceOf(starts[1]!, 1));
const out: Record<string, unknown> = { mode: MODE, transcriptMb: TRANSCRIPT_MB, tailMb: TAIL_MB, warmRows: warm.rows.length };
const since = sinceOf(starts[0]!, 0);
const at = rss(); const r0 = io.reads, b0 = io.bytes;
const t = performance.now();
const got = await answers._rowsSinceReadForTesting(sid(0), since);
Object.assign(out, {
  grewMb: mbOf(rss() - at), ms: Math.round(performance.now() - t), reads: io.reads - r0, readMb: mbOf(io.bytes - b0), readKb: Math.round((io.bytes - b0) / 1024),
  rows: got.rows.length, reached: got.reached, cut: got.cut,
  first: got.rows[0]?.timestamp, firstBeforeSince: !!got.rows[0] && got.rows[0].timestamp <= since,
  last: got.rows[got.rows.length - 1]?.text?.slice(0, 30),
  // The rows from `since` on: the ones the answers come from.
  sinceRows: got.rows.filter((r: { timestamp: string }) => r.timestamp >= since).length,
});
process.stdout.write(`${JSON.stringify(out)}\n`);
process.exit(0);
