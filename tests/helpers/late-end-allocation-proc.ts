/**
 * Child process of tests/core/org/late-end-allocation.test.ts: what the late branch of the turn-end
 * filing hook allocates (session-hooks/builtins.ts turnCompleteTriageHook, `p.late`): the turn's
 * messages read from the transcript (org/turn-lines-durable.ts lateTurnMessages), handed on in the
 * order the ends happened (org/turn-end-late.ts inEndOrder) to the one filing entry
 * (org/reply-card.ts turnEndedWith).
 *
 * Run with the collector off (BUN_JSC_useGC=0), as tests/helpers/window-read-allocation-proc.ts is:
 * the process's resident memory grows by everything allocated, garbage included, which is what a
 * server with a large heap shows while such work runs (its collector runs late).
 *
 * Made-up data only: one long transcript (LATE_TRANSCRIPT_MB, many turns, long tool outputs, text
 * past Latin-1, card lines on threads of the task) linked as the file of every session, a task with
 * Threads on, and its threads. Modes (LATE_MODE):
 *
 *   parts       one late end, its parts one by one on a session read by nothing before: the
 *               transcript reads (readSessionHistoryTail, as turn-lines-durable.ts transcriptRows
 *               reads them: the short tail, then the wide one), turnRows, then the filing
 *               (turnEndedWith, its writes awaited)
 *   concurrent  LATE_ENDS late ends over LATE_SESSIONS sessions at once through the hook itself,
 *               as a reconnect hands them; every write awaited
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

const MODE = process.env.LATE_MODE ?? 'concurrent';
const TRANSCRIPT_MB = Number(process.env.LATE_TRANSCRIPT_MB ?? 120);
const ENDS = Number(process.env.LATE_ENDS ?? 14);
const SESSIONS = Number(process.env.LATE_SESSIONS ?? 12);
const MB = 1024 * 1024;
const CWD = path.join(home, 'work');
const sid = (k: number) => `5e55104a-0000-4000-8000-${String(k).padStart(12, '0')}`;

// Files are read through a reader that reads only the range asked (the shared double reads the whole file per range).
const { mockLocalDaemonReader } = await import(path.join(ROOT, 'tests/helpers/mock-local-daemon-reader.ts'));
const readerModule = mockLocalDaemonReader();
const proto = readerModule.DaemonFileReader.prototype as { resolve(p: string): Promise<string | null>; readRangeBytes: unknown };
/** Transcript reads by the reader, started and at most at once. */
const io = { reads: 0, inFlight: 0, maxInFlight: 0, bytes: 0 };
proto.readRangeBytes = async function (this: typeof proto, p: string, start: number, length: number) {
  const abs = await this.resolve(p);
  if (!abs) return null;
  io.reads++; io.inFlight++; io.maxInFlight = Math.max(io.maxInFlight, io.inFlight);
  const fh = await fsp.open(abs, 'r');
  try {
    const size = (await fh.stat()).size;
    const n = Math.max(0, Math.min(length, size - start));
    const buf = Buffer.alloc(n);
    if (n > 0) await fh.read(buf, 0, n, start);
    io.bytes += n;
    return { buf, fileSize: size, eof: start + n >= size };
  } finally { io.inFlight--; await fh.close(); }
};
/** A tail read: from `start` to the end of the file, and only that (as the real reader reads it). */
(proto as unknown as { readFileRangeBuffer: unknown }).readFileRangeBuffer = async function (this: typeof proto, p: string, start: number) {
  const abs = await this.resolve(p);
  if (!abs) return null;
  io.reads++; io.inFlight++; io.maxInFlight = Math.max(io.maxInFlight, io.inFlight);
  const fh = await fsp.open(abs, 'r');
  try {
    const size = (await fh.stat()).size;
    const n = Math.max(0, size - start);
    const buf = Buffer.alloc(n);
    if (n > 0) await fh.read(buf, 0, n, start);
    io.bytes += n;
    return { buf, fileSize: size };
  } finally { io.inFlight--; await fh.close(); }
};
for (const spec of ['src/core/daemon-file-reader.ts', 'src/core/daemon-file-reader.js']) mock.module(path.join(ROOT, spec), () => readerModule);

const { log } = await import(path.join(ROOT, 'src/logging/index.ts'));
/** What the filings wrote: each "reply card lines applied" row's threads. */
const filed: Array<{ sessionId: string; applied: string[]; refused: unknown }> = [];
const info = log.task.info.bind(log.task);
log.task.info = ((msg: string, meta?: Record<string, unknown>) => {
  if (msg === 'reply card lines applied') filed.push({ sessionId: String(meta?.sessionId), applied: (meta?.applied as string[]) ?? [], refused: meta?.refused });
  return info(msg, meta);
}) as typeof log.task.info;
const { setExperimentConfigReader } = await import(path.join(ROOT, 'src/core/experimental-cache.ts'));
// After config-manager loads (it hands its own reader over when it does): the switches a production Mac runs with.
await import(path.join(ROOT, 'src/core/config-manager.ts'));
setExperimentConfigReader(async () => ({ experimental: { threads_reply_tag: true, reply_turn_threads: true } }));
const { createSessionRecord } = await import(path.join(ROOT, 'src/core/session-tracker.ts'));
const { addTask, updateTask, getTask } = await import(path.join(ROOT, 'src/core/task-manager.ts'));
const { openNodeThread } = await import(path.join(ROOT, 'src/core/org/threads-store.ts'));
const { readSessionHistoryTail } = await import(path.join(ROOT, 'src/core/session-history.ts'));
const { turnRows, LATE_FIRST_READ_BYTES } = await import(path.join(ROOT, 'src/core/org/turn-lines-durable.ts'));
const { turnEndedWith } = await import(path.join(ROOT, 'src/core/org/reply-card.ts'));
const { cardsWritten } = await import(path.join(ROOT, 'src/core/sessions/status-thread-carded.ts'));
const { turnCompleteTriageHook } = await import(path.join(ROOT, 'src/core/session-hooks/builtins.ts'));
const { detachedTurnWorkSettled } = await import(path.join(ROOT, 'src/core/session-hooks/detached-turn-work.ts'));
const { EventNames } = await import(path.join(ROOT, 'src/core/event-bus.ts'));

const encoded = CWD.replace(/[^a-zA-Z0-9]/g, '-');
const fileOf = (k: number) => path.join(home, '.claude', 'projects', encoded, `${sid(k)}.jsonl`);
/** Sessions: the measured ones, one read by nothing below (`parts`), and one that warms the modules. */
const ALL = Math.max(SESSIONS, 1) + 2;
/** The newest bytes of each transcript are written; what lies before them is a hole in the file (never read by a tail read: the reader counts every byte it reads). */
const TAIL_MB = Math.min(TRANSCRIPT_MB, Number(process.env.LATE_TAIL_MB ?? 16));

/** The reply of turn `n`: a few paragraphs past Latin-1, and every turn a card line on one of `threads`. */
const replyOf = (threads: readonly string[], n: number) => [`Turn ${n}: the rows are measured \u4e2d\u6587\u7684\u56de\u7b54 `.repeat(30),
  '', `<walnut-card thread="${threads[n % threads.length]}" state="answered" summary="Row ${n} is done."/>`].join('\n');

const t0 = Date.UTC(2026, 10, 1);
const endedAt = (n: number) => t0 + n * 60_000 + 3000;

/** The transcript of a session whose task keeps `threads`: `bytes` long, its newest TAIL_MB written as turns. Answers its turn count. */
function writeTranscript(file: string, threads: readonly string[], bytes: number, tail: number): number {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(file, 'w');
  let pos = bytes - tail, size = 0, n = 0, chunk: string[] = [];
  const flush = () => { const b = Buffer.from(chunk.join('')); fs.writeSync(fd, b, 0, b.length, pos); pos += b.length; chunk = []; };
  const push = (o: unknown) => { const l = JSON.stringify(o) + '\n'; chunk.push(l); size += Buffer.byteLength(l); };
  const base = { sessionId: 'any', cwd: CWD, version: '2.1.300', isSidechain: false, userType: 'external' };
  // The hole ends in a line end, so the tail's first line is a whole one.
  fs.writeSync(fd, Buffer.from('\n'), 0, 1, pos - 1);
  while (size < tail) {
    const at = (s: number) => new Date(t0 + n * 60_000 + s * 1000).toISOString();
    push({ ...base, type: 'user', uuid: `u${n}`, parentUuid: n ? `z${n - 1}` : null, timestamp: at(0), message: { role: 'user', content: `please plant part ${n}` } });
    push({ ...base, type: 'assistant', uuid: `a${n}`, parentUuid: `u${n}`, timestamp: at(1), message: { id: `m${n}a`, role: 'assistant', content: [{ type: 'text', text: `Looking at part ${n}.` }, { type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command: `cat part-${n}.log` } }] } });
    push({ ...base, type: 'user', uuid: `r${n}`, parentUuid: `a${n}`, timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'log line with output \u00e9\u4e2d '.repeat(1500) }] }, toolUseResult: { stdout: 'x'.repeat(20_000), stderr: '' } });
    push({ ...base, type: 'assistant', uuid: `z${n}`, parentUuid: `r${n}`, timestamp: at(3), message: { id: `m${n}z`, role: 'assistant', content: [{ type: 'text', text: replyOf(threads, n) }] } });
    n++;
    if (chunk.length > 400) flush();
  }
  flush();
  fs.closeSync(fd);
  return n;
}

/** Each session's own task (a task has one session), with Threads on and three threads its replies' card lines name. */
const sessions: Array<{ task: Awaited<ReturnType<typeof getTask>>; threads: string[]; turns: number }> = [];
for (let k = 0; k < ALL; k++) {
  const { task: made } = await addTask({ title: `Plant orchard row ${k}` });
  await updateTask(made.id, { threads_on: true });
  const task = await getTask(made.id);
  const threads: string[] = [];
  for (const title of ['Apple rootstock', 'Pear spacing', 'Plum netting']) {
    threads.push((await openNodeThread(task.id, { title, text: `What about ${title.toLowerCase()}?`, from: 'node', state: 'answered', reply: `The ${title.toLowerCase()} is planned.` }, 'agent')).id);
  }
  const turns = writeTranscript(fileOf(k), threads, TRANSCRIPT_MB * MB, TAIL_MB * MB);
  await createSessionRecord(sid(k), task.id, 'orchard', CWD);
  sessions.push({ task, threads, turns });
}
const turns = sessions[0]!.turns;

const rss = () => process.memoryUsage().rss;
const mbOf = (b: number) => Math.round(b / MB);

/** The hook's payload for a late end of session `k` whose turn `n` ended (as the channel hands it). */
const latePayload = (k: number, n: number) => ({
  taskId: sessions[k]!.task.id, task: sessions[k]!.task, sessionId: sid(k), session: undefined, result: replyOf(sessions[k]!.threads, n), timestamp: new Date(endedAt(n)).toISOString(),
  late: true, event: EventNames.SESSION_RESULT, turnIndex: n, isPlanSession: false, traceId: `trace-${k}-${n}`,
});

const out0: Record<string, unknown> = {};
// Warm: the modules and every path of a late end, on a session measured by nothing below.
await turnCompleteTriageHook.handler(latePayload(ALL - 1, turns - 1) as never);
await detachedTurnWorkSettled();
await cardsWritten(sid(ALL - 1), 30_000);
out0.warmFiled = filed.length; out0.warmReads = io.reads; filed.length = 0;

const out: Record<string, unknown> = { mode: MODE, transcriptMb: TRANSCRIPT_MB, tailMb: TAIL_MB, turns, ...out0 };
if (MODE === 'parts') {
  const k = ALL - 2, n = turns - 1;
  const { task, threads } = sessions[k]!;
  const until = endedAt(n);
  // The short tail a late end reads first, then the wide one (turnFromTranscript).
  let at = rss(); const ion = io.bytes;
  const near = await readSessionHistoryTail(sid(k), CWD, undefined, undefined, LATE_FIRST_READ_BYTES);
  out.nearReadMb = mbOf(rss() - at); out.nearReadBytesKb = Math.round((io.bytes - ion) / 1024); out.nearRows = near?.length ?? 0;
  at = rss(); const io0 = io.bytes;
  const rows = await readSessionHistoryTail(sid(k), CWD, undefined);
  out.readMb = mbOf(rss() - at); out.readBytesMb = mbOf(io.bytes - io0); out.rows = rows?.length ?? 0;
  at = rss();
  const turn = turnRows(rows ?? [], { words: replyOf(threads, n), untilMs: until, sinceMs: endedAt(n - 1) });
  out.turnRowsMb = mbOf(rss() - at); out.turnTexts = turn.texts.length; out.whole = turn.whole;
  at = rss(); const io1 = io.bytes, r1 = io.reads;
  await turnEndedWith({ task, sessionId: sid(k), reply: replyOf(threads, n), replies: turn.texts, replyIds: turn.ids, endedAt: new Date(until).toISOString(), prevEndedAt: new Date(endedAt(n - 1)).toISOString() });
  await cardsWritten(sid(k), 30_000);
  out.filingMb = mbOf(rss() - at); out.filingReads = io.reads - r1; out.filingBytesMb = mbOf(io.bytes - io1);
} else {
  // LATE_ENDS ends over LATE_SESSIONS sessions: each session its newest turn's end, the first few also the turn before, heard first (the order they ended).
  const twice = Math.max(0, ENDS - SESSIONS);
  const ends = [...Array.from({ length: twice }, (_, k) => ({ k, n: turns - 3 })), ...Array.from({ length: Math.min(ENDS, SESSIONS) }, (_, k) => ({ k, n: turns - 2 }))];
  const at = rss(); const r0 = io.reads, b0 = io.bytes; io.maxInFlight = 0;
  const t = performance.now();
  await Promise.all(ends.map(({ k, n }) => turnCompleteTriageHook.handler(latePayload(k, n) as never)));
  // The hook detaches its read and write (session-hooks/detached-turn-work.ts): wait for that work itself.
  await detachedTurnWorkSettled();
  for (let k = 0; k < SESSIONS; k++) await cardsWritten(sid(k), 30_000);
  Object.assign(out, { ends: ENDS, sessions: SESSIONS, grewMb: mbOf(rss() - at), ms: Math.round(performance.now() - t), reads: io.reads - r0, readMb: mbOf(io.bytes - b0), maxInFlight: io.maxInFlight });
}
out.filed = filed.length; out.applied = filed.reduce((a, f) => a + f.applied.length, 0);
process.stdout.write(`${JSON.stringify(out)}\n`);
process.exit(0);
