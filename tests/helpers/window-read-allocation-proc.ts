/**
 * Child process of tests/core/history-window-read-allocation.test.ts: how much one older-history
 * read allocates per byte of transcript it reads. Run with the collector off (BUN_JSC_useGC=0), so
 * the process's resident memory grows by everything the read allocated, garbage included: what a
 * server with a large heap shows as growth while such a read runs (its collector runs late).
 *
 * It writes a transcript of WINDOWS older-history windows (long tool outputs, text past Latin-1,
 * request copies), reads a first window to warm the modules, then reads the rest through
 * session-history.ts readSessionHistoryRange (the read every older page of a long chat makes),
 * and prints one JSON line: { bytesRead, grewBytes, messages }. The parent gives it an empty HOME
 * (OPEN_WALNUT_HOME and WALNUT_DAEMON_DIR inside it) and removes it after.
 *
 * Files are read through a reader that reads only the range asked (tests/helpers/
 * mock-local-daemon-reader.ts reads the whole file for each range, which would be the cost here).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock } from 'bun:test';

const ROOT = path.resolve(import.meta.dir, '../..');
// The parent names an empty home (HOME, OPEN_WALNUT_HOME, WALNUT_DAEMON_DIR under it): ~/.claude is read from it.
const home = process.env.HOME!;
if (!home || !process.env.OPEN_WALNUT_HOME?.startsWith(home) || os.homedir() !== home) throw new Error('run me with HOME and OPEN_WALNUT_HOME set to a temp dir');

const SID = 'sess-window-alloc';
const CWD = path.join(home, 'work');
const WINDOW = 4 * 1024 * 1024;
const WINDOWS = 7;

/** A transcript of `bytes` or a little more: turns of a person's message, a reply, a tool call and its long result. */
function writeTranscript(file: string, bytes: number): void {
  const out: string[] = [];
  let size = 0;
  let n = 0;
  const t0 = Date.UTC(2026, 10, 1);
  const push = (o: unknown) => { const l = JSON.stringify(o); out.push(l); size += Buffer.byteLength(l) + 1; };
  // Words past Latin-1 (CJK), as a real chat has: such a line is a two-byte-per-character string.
  const words = (k: number) => `step ${k} \u4e2d\u6587\u7684\u56de\u7b54 `.repeat(40);
  while (size < bytes) {
    const at = (s: number) => new Date(t0 + n * 60_000 + s * 1000).toISOString();
    const base = { sessionId: SID, cwd: CWD, version: '2.1.300', isSidechain: false, userType: 'external' };
    push({ ...base, type: 'user', uuid: `u${n}`, parentUuid: n ? `r${n - 1}` : null, timestamp: at(0), message: { role: 'user', content: `please look at part ${n}` } });
    push({ ...base, type: 'assistant', uuid: `a${n}`, parentUuid: `u${n}`, timestamp: at(1), message: { id: `m${n}`, role: 'assistant', content: [{ type: 'text', text: words(n) }, { type: 'tool_use', id: `t${n}`, name: 'Bash', input: { command: `cat part-${n}.log` } }] } });
    // A long tool output: most of a real transcript's bytes.
    push({ ...base, type: 'user', uuid: `r${n}`, parentUuid: `a${n}`, timestamp: at(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'log line with output \u00e9\u4e2d '.repeat(1500) }] }, toolUseResult: { stdout: 'x'.repeat(20_000), stderr: '' } });
    if (n % 3 === 0) out.push(`{"type":"api-request-blob","sessionId":"${SID}","hash":"h${n}","message":${JSON.stringify({ role: 'user', content: 'copy '.repeat(20_000) })}}`), size += out[out.length - 1]!.length + 1;
    n++;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, out.join('\n') + '\n');
}

const { mockLocalDaemonReader } = await import(path.join(ROOT, 'tests/helpers/mock-local-daemon-reader.ts'));
const readerModule = mockLocalDaemonReader();
const proto = readerModule.DaemonFileReader.prototype as { resolve(p: string): Promise<string | null>; readRangeBytes: unknown };
proto.readRangeBytes = async function (this: typeof proto, p: string, start: number, length: number) {
  const abs = await this.resolve(p);
  if (!abs) return null;
  const fh = await fsp.open(abs, 'r');
  try {
    const size = (await fh.stat()).size;
    const n = Math.max(0, Math.min(length, size - start));
    const buf = Buffer.alloc(n);
    if (n > 0) await fh.read(buf, 0, n, start);
    return { buf, fileSize: size, eof: start + n >= size };
  } finally { await fh.close(); }
};
for (const spec of ['src/core/daemon-file-reader.ts', 'src/core/daemon-file-reader.js']) mock.module(path.join(ROOT, spec), () => readerModule);

const { createSessionRecord } = await import(path.join(ROOT, 'src/core/session-tracker.ts'));
const { readSessionHistoryRange } = await import(path.join(ROOT, 'src/core/session-history.ts'));
// Where Claude Code keeps a cwd's transcripts: the path with every other character a dash.
const encoded = CWD.replace(/[^a-zA-Z0-9]/g, '-');
writeTranscript(path.join(home, '.claude', 'projects', encoded, `${SID}.jsonl`), (WINDOWS + 1) * WINDOW);
await createSessionRecord(SID, 'task-window-alloc', 'alloc', CWD);

// Warm: the modules, the session record, the transcript's place.
const warm = await readSessionHistoryRange(SID, CWD, undefined, 0, WINDOW);
if (!warm?.messages.length) throw new Error('the warm-up window read nothing');

const rss0 = process.memoryUsage().rss;
let messages = 0;
for (let k = 1; k <= WINDOWS; k++) {
  const got = await readSessionHistoryRange(SID, CWD, undefined, k * WINDOW, (k + 1) * WINDOW);
  messages += got?.messages.length ?? 0;
}
const grewBytes = process.memoryUsage().rss - rss0;
process.stdout.write(`${JSON.stringify({ bytesRead: WINDOWS * WINDOW, grewBytes, messages })}\n`);
process.exit(0);
