/**
 * A session stays findable by the files it touched however long its transcript grew
 * (src/core/search/session-ledger.ts).
 *
 * 2026-12-14: a session appended to a golden-cases file with `cat >>` 210 MB before the end of its
 * 1.1 GB transcript. Its search document held only the transcript's end (the newest 4 MB read, then
 * the newest 50 KB of text), so a search for the file's name never named it. These tests drive the
 * real read pipeline (transcript on disk, the real index) with a transcript past both bounds.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';
import { mockLocalDaemonReader } from '../../helpers/mock-local-daemon-reader.js';

vi.mock('../../../src/constants.js', () => createMockConstants());
vi.mock('../../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader());
/**
 * The process manager of host 'remote-b' (connected, with 'ledger-v1'); 'remote-a' is not connected.
 * This machine's own ('__local__') answers `ledger.scan` as the daemon does (localLedgerConnection).
 */
const hosts = vi.hoisted(() => ({
  sent: [] as Array<Record<string, unknown>>,
  answer: null as null | ((cmd: Record<string, unknown>) => Promise<Record<string, unknown>>),
  local: null as null | { sent: Array<Record<string, unknown>> },
}));
vi.mock('../../../src/providers/daemon-connection.js', async () => {
  const { localLedgerConnection } = await import('../../helpers/mock-local-ledger-daemon.js');
  const local = localLedgerConnection();
  hosts.local = local;
  return {
    getConnectedDaemonConnection: (host: string) => host === '__local__' ? local : host !== 'remote-b' ? null : {
      hasCapability: (c: string) => c === 'ledger-v1',
      send: async (cmd: string, params: Record<string, unknown>) => { hosts.sent.push({ cmd, ...params }); return hosts.answer!(params); },
    },
  };
});

import { CLAUDE_HOME, WALNUT_HOME } from '../../../src/constants.js';
import { encodeProjectPath, _resetHistoryCacheForTesting } from '../../../src/core/session-history.js';
import { createSearchIndex, type SearchIndex } from '../../../src/lib/hybrid-search/index.js';
import { readSessionBody } from '../../../src/core/search/build.js';
import { sessionToDoc } from '../../../src/core/search/serializers.js';
import {
  _setLedgerStepBytesForTesting, advanceSessionLedger, fileNameOf, fileNamesOfTool, ledgerCursorOf, ledgerNamesOf,
  readSessionLedger, scanLines,
} from '../../../src/core/search/session-ledger.js';
import { ledgerStepOfFile } from '../../../src/providers/session-ledger-core.js';
import { MANIFEST_SUFFIX } from '../../../src/providers/transcript-archive-names.js';
import { DaemonFileReader } from '../../../src/core/daemon-file-reader.js';
import { createLedgerWalk } from '../../../src/core/search/session-ledger-walk.js';
import type { SessionRecord } from '../../../src/core/types.js';

const CWD = '/tmp/ledger-test-project';
const GOLDEN = 'golden-cases.local.yaml';
let index: SearchIndex;
let seq = 0;

const transcriptOf = (sid: string) => path.join(CLAUDE_HOME as string, 'projects', encodeProjectPath(CWD), `${sid}.jsonl`);
const row = (sid: string, extra: Partial<SessionRecord> = {}) => ({ claudeSessionId: sid, cwd: CWD, title: 'Thread view work', ...extra }) as SessionRecord;
const ts = (min: number) => new Date(Date.UTC(2026, 11, 9, 0, min)).toISOString();
const user = (text: string, min: number) => ({ type: 'user', uuid: `u-${++seq}`, timestamp: ts(min), message: { role: 'user', content: text } });
const said = (text: string, min: number) => ({ type: 'assistant', uuid: `a-${++seq}`, timestamp: ts(min), message: { role: 'assistant', id: `m-${seq}`, content: [{ type: 'text', text }] } });
const tool = (name: string, input: Record<string, unknown>, min: number) => ({
  type: 'assistant', uuid: `a-${++seq}`, timestamp: ts(min),
  message: { role: 'assistant', id: `m-${seq}`, content: [{ type: 'tool_use', id: `tu-${seq}`, name, input }] },
});
/** Later turns: `mb` megabytes of talk, past both the 4 MB read and the 50 KB body. */
const laterTurns = (mb: number) => {
  const out: unknown[] = [];
  for (let i = 0; i < mb * 64; i++) out.push(user(`later question ${i} ${'q'.repeat(8000)}`, 100 + i), said(`later answer ${i} ${'a'.repeat(8000)}`, 100 + i));
  return out;
};
const lines = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
async function write(sid: string, rows: unknown[]): Promise<void> {
  await fsp.mkdir(path.dirname(transcriptOf(sid)), { recursive: true });
  await fsp.writeFile(transcriptOf(sid), lines(rows));
}
const searchSessions = (q: string) => index.search(q, { kinds: ['session'] }).map((h) => h.ref);

async function indexSession(sid: string, withLedger: boolean): Promise<void> {
  const session = row(sid);
  const content = await readSessionBody(session);
  if (withLedger) while ((await advanceSessionLedger(index, session))?.behind);
  const doc = sessionToDoc({ session, body: content.body, commitShas: content.commitShas, fileNames: ledgerNamesOf(index, sid) });
  index.upsert(doc!);
}

beforeEach(async () => {
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true });
  await fsp.mkdir(WALNUT_HOME as string, { recursive: true });
  _resetHistoryCacheForTesting();
  index = createSearchIndex({ dbPath: path.join(WALNUT_HOME as string, `ledger-${Date.now()}-${seq}.sqlite`) });
});
afterEach(async () => {
  _setLedgerStepBytesForTesting(null);
  index.close();
  await fsp.rm(CLAUDE_HOME as string, { recursive: true, force: true }).catch(() => {});
});

describe('file names a tool call names', () => {
  it('takes the file a Bash command writes from its first line, never from its heredoc body', () => {
    expect(fileNamesOfTool('Bash', { command: `cat >> ~/.claude/${GOLDEN} <<'EOF'\n# see other-notes.md and run.sh\nEOF` })).toEqual([GOLDEN]);
    expect(fileNamesOfTool('Bash', { command: `git -C ~/.claude diff --stat -- ${GOLDEN}; ls src/core` })).toEqual([GOLDEN]);
  });

  it('reads a command up to its heredoc, every line of it, and keeps only file-like bare words', () => {
    expect(fileNamesOfTool('Bash', { command: `cd /repo\nbun run test tests/a.test.ts && python3 -c "import os.path; console.log(1)" <<'PY'\nopen('b.md')\nPY` }))
      .toEqual(['a.test.ts']);
    expect(fileNamesOfTool('Bash', { command: 'git log github.com user@example.com abc123..def456 src/x.ts:42' })).toEqual(['x.ts']);
    expect(fileNamesOfTool('Read', { file_path: '', path: '/w/real.md' })).toEqual(['real.md']);
  });

  it('takes a file named after the heredoc marker, dotfiles, and no URL or git range', () => {
    expect(fileNamesOfTool('Bash', { command: `cat <<'EOF' >> ~/.claude/cedar.yaml\nbody.md\nEOF` })).toEqual(['cedar.yaml']);
    expect(fileNamesOfTool('Bash', { command: 'echo "x" >> ~/.zshrc && cp a .env.local' })).toEqual(['.zshrc', '.env.local']);
    expect(fileNamesOfTool('Edit', { file_path: '/repo/.gitignore' })).toEqual(['.gitignore']);
    expect(fileNamesOfTool('Bash', { command: 'git log origin/main..HEAD; curl https://api.example.com/v1/x.json' })).toEqual([]);
  });

  it('takes a path input by its file name, and no directory or number', () => {
    expect(fileNamesOfTool('Read', { file_path: '/repo/src/core/search.ts' })).toEqual(['search.ts']);
    expect(fileNamesOfTool('Grep', { path: '/repo/src/core', pattern: 'x' })).toEqual([]);
    expect(fileNameOf('1.5')).toBeNull();
    expect(fileNameOf('e.g.')).toBeNull();
    expect(fileNameOf('README.MD')).toBe('readme.md');
  });
});

describe('a session past the transcript bounds', () => {
  it('is found by a file an early turn wrote, which its body no longer holds', async () => {
    const sid = 'ledger-whale';
    await write(sid, [
      user('add the thread search note to the golden file', 1),
      tool('Bash', { command: `cat >> ~/.claude/${GOLDEN} <<'EOF'\n# note\nEOF` }, 2),
      ...laterTurns(6),
    ]);
    expect(fs.statSync(transcriptOf(sid)).size).toBeGreaterThan(5 * 1024 * 1024);

    // The class: the body is the transcript's end, so the early turn is gone from it.
    await indexSession(sid, false);
    expect(index.getDoc('session', sid)!.note.toLowerCase()).not.toContain(GOLDEN);
    expect(searchSessions(GOLDEN)).not.toContain(sid);

    await indexSession(sid, true);
    expect(ledgerNamesOf(index, sid)).toContain(GOLDEN);
    expect(searchSessions(GOLDEN)).toContain(sid);
    expect(searchSessions(`~/.claude/${GOLDEN}`)).toContain(sid);
  });

  it('keeps its cursor: an unchanged file reads nothing again, an appended turn is read from there', async () => {
    const sid = 'ledger-grow';
    await write(sid, [tool('Write', { file_path: '/w/first-file.ts', content: 'x' }, 1)]);
    const session = row(sid);
    expect((await advanceSessionLedger(index, session))?.added).toEqual(['first-file.ts']);
    const at = ledgerCursorOf(index, sid)!.at;
    expect(at).toBe(fs.statSync(transcriptOf(sid)).size);
    expect(await advanceSessionLedger(index, session)).toMatchObject({ added: [], behind: false, moved: false });

    await fsp.appendFile(transcriptOf(sid), lines([tool('Edit', { file_path: '/w/second-file.ts' }, 2)]));
    expect((await advanceSessionLedger(index, session))?.added).toEqual(['second-file.ts']);
    expect(ledgerNamesOf(index, sid)).toEqual(['first-file.ts', 'second-file.ts']);
  });

  it('leaves a line still being written for the next step', async () => {
    const sid = 'ledger-partial';
    await write(sid, [tool('Read', { file_path: '/w/done.ts' }, 1)]);
    const whole = fs.statSync(transcriptOf(sid)).size;
    const half = JSON.stringify(tool('Read', { file_path: '/w/later.ts' }, 2));
    await fsp.appendFile(transcriptOf(sid), half.slice(0, 40));
    const r = await advanceSessionLedger(index, row(sid));
    expect(r).toMatchObject({ added: ['done.ts'], behind: true });
    expect(ledgerCursorOf(index, sid)!.at).toBe(whole);
    await fsp.appendFile(transcriptOf(sid), `${half.slice(40)}\n`);
    expect((await advanceSessionLedger(index, row(sid)))?.added).toEqual(['later.ts']);
  });

  it('reads a replaced file from its start', async () => {
    const sid = 'ledger-replaced';
    await write(sid, [said('x'.repeat(5000), 1), tool('Read', { file_path: '/w/old.ts' }, 2)]);
    await advanceSessionLedger(index, row(sid));
    await fsp.rm(transcriptOf(sid));
    await write(sid, [tool('Read', { file_path: '/w/new.ts' }, 3)]);
    expect((await advanceSessionLedger(index, row(sid)))?.added).toEqual(['new.ts']);
  });

  it('reads a large transcript in steps, each bounded', async () => {
    const sid = 'ledger-steps';
    // Three steps' worth (a step of 2 MB here), with the file name in the last one.
    _setLedgerStepBytesForTesting(2 * 1024 * 1024);
    const pad = said('p'.repeat(512 * 1024), 1);
    const rows: unknown[] = [];
    for (let i = 0; i < 9; i++) rows.push(pad);
    rows.push(tool('Read', { file_path: '/w/at-the-end.ts' }, 2));
    await write(sid, rows);
    const steps: Array<Awaited<ReturnType<typeof advanceSessionLedger>>> = [];
    for (let i = 0; i < 6; i++) { const r = await advanceSessionLedger(index, row(sid)); steps.push(r); if (!r?.behind) break; }
    expect(steps.length).toBe(3);
    expect(steps.at(-1)).toMatchObject({ added: ['at-the-end.ts'], behind: false });
  }, 60_000);
});

describe('a session archived on this machine', () => {
  // 2026-12-14: the walk found this machine's sessions through the daemon's fs.stat, which restores,
  // and brought archived sessions back from remote storage one every 3 seconds (about 4 GB written in
  // 10 minutes, 24,672 sessions queued). A search read never brings history back.
  it('answers missing and stays archived: no plain transcript, the manifest kept, no restoring read', async () => {
    const sid = 'ledger-archived-here';
    const dir = path.dirname(transcriptOf(sid));
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(path.join(dir, `${sid}${MANIFEST_SUFFIX}`), '{}');
    await fsp.writeFile(path.join(dir, `${sid}.jsonl.gz`), '');
    // Each daemon file command restores an archived session: the ledger asks none of them.
    const reads = (['stat', 'readFileRange', 'readRangeBytes', 'readFile'] as const)
      .filter((m) => typeof (DaemonFileReader.prototype as unknown as Record<string, unknown>)[m] === 'function')
      .map((m) => vi.spyOn(DaemonFileReader.prototype as never, m as never));
    expect(reads.length).toBeGreaterThan(1);
    hosts.local!.sent.length = 0;
    expect(await readSessionLedger(row(sid), null)).toEqual({ missing: true });
    expect(await advanceSessionLedger(index, row(sid))).toBeNull();
    expect(ledgerCursorOf(index, sid)?.missingAt).toBeGreaterThan(0);
    expect(hosts.local!.sent[0]).toMatchObject({ cmd: 'ledger.scan', sid, cwd: CWD });
    expect(fs.existsSync(path.join(dir, `${sid}.jsonl`))).toBe(false);
    expect(fs.existsSync(path.join(dir, `${sid}${MANIFEST_SUFFIX}`))).toBe(true);
    for (const spy of reads) { expect(spy).not.toHaveBeenCalled(); spy.mockRestore(); }
  });

  it('the walk over every session leaves each archived one as it is', async () => {
    const plain = 'ledger-walk-plain';
    await write(plain, [tool('Read', { file_path: '/w/walked.ts' }, 1)]);
    const archived = ['ledger-walk-archived-1', 'ledger-walk-archived-2'];
    for (const sid of archived) {
      await fsp.writeFile(path.join(path.dirname(transcriptOf(plain)), `${sid}${MANIFEST_SUFFIX}`), '{}');
    }
    const sessions = [plain, ...archived].map((sid) => row(sid));
    const walk = createLedgerWalk({
      index: () => index, sessions: async () => sessions, sessionOf: async () => null,
      indexed: () => true, resync: () => {}, pauseMs: () => 0,
    });
    await walk.idle();
    expect(ledgerNamesOf(index, plain)).toEqual(['walked.ts']);
    for (const sid of archived) {
      expect(ledgerCursorOf(index, sid)?.missingAt).toBeGreaterThan(0);
      expect(fs.existsSync(transcriptOf(sid))).toBe(false);
    }
  });
});

describe('reading lines from a cursor', () => {
  it('joins a line across windows and passes over one past the line ceiling', async () => {
    const file = path.join(WALNUT_HOME as string, 'scan.jsonl');
    const big = 'b'.repeat(5 * 1024 * 1024);
    const across = 'c'.repeat(1024 * 1024 + 10);
    await fsp.writeFile(file, `one\n${big}\n${across}\ntwo\n`);
    const reader = { async readRangeBytes(p: string, start: number, length: number) {
      const buf = await fsp.readFile(p);
      const slice = buf.subarray(start, start + length);
      return { buf: Buffer.from(slice), fileSize: buf.length, eof: start + slice.length >= buf.length };
    } };
    const seen: string[] = [];
    const at = await scanLines(reader, file, 0, fs.statSync(file).size, (l) => seen.push(...l.map((x) => x.slice(0, 3) + x.length)));
    expect(seen).toEqual(['one3', `ccc${across.length}`, 'two3']);
    expect(at).toBe(fs.statSync(file).size);
  });
});

describe('a session on another host', () => {
  it('is never scanned from the leader (its transcript would cross the link)', async () => {
    const sid = 'ledger-remote';
    await write(sid, [tool('Read', { file_path: '/w/remote.ts' }, 1)]);
    expect(await readSessionLedger(row(sid, { host: 'remote-a' }), null)).toBeNull();
    // No verdict on its transcript: nothing is marked, so the walk asks again once its host answers.
    expect(await advanceSessionLedger(index, row(sid, { host: 'remote-a' }))).toBeNull();
    expect(ledgerCursorOf(index, sid)).toBeNull();
  });

  it('a host with no Walnut server of its own: its process manager reads the transcript, only names cross', async () => {
    const sid = 'ledger-on-host';
    await write(sid, [tool('Bash', { command: `cat >> ~/.claude/${GOLDEN} <<'EOF'` }, 1), ...laterTurns(5)]);
    // The host's own answer: the same core reading the file on its disk.
    hosts.answer = async (p) => ({ ok: true, ...(await ledgerStepOfFile(transcriptOf(String(p.sid)), (p.from as never) ?? null, Number(p.stepBytes))) });
    hosts.sent = [];
    const session = row(sid, { host: 'remote-b' });
    while ((await advanceSessionLedger(index, session))?.behind);
    expect(ledgerNamesOf(index, sid)).toEqual([GOLDEN]);
    expect(ledgerCursorOf(index, sid)!.at).toBe(fs.statSync(transcriptOf(sid)).size);
    expect(hosts.sent[0]).toMatchObject({ cmd: 'ledger.scan', sid, cwd: CWD });
    // The second step goes on from the cursor the host answered.
    hosts.sent = [];
    await advanceSessionLedger(index, session);
    expect(hosts.sent[0]?.from).toMatchObject({ at: fs.statSync(transcriptOf(sid)).size });

    // No transcript there: marked missing. A failed step: no verdict, nothing marked.
    hosts.answer = async () => ({ ok: true, missing: true });
    expect(await advanceSessionLedger(index, row('ledger-host-gone', { host: 'remote-b' }))).toBeNull();
    expect(ledgerCursorOf(index, 'ledger-host-gone')?.missingAt).toBeGreaterThan(0);
    // Found missing a moment ago: the next sync does not ask the host again.
    hosts.sent = [];
    expect(await advanceSessionLedger(index, row('ledger-host-gone', { host: 'remote-b' }))).toBeNull();
    expect(hosts.sent).toEqual([]);
    hosts.answer = async () => ({ ok: false, error: 'unknown command: ledger.scan' });
    expect(await advanceSessionLedger(index, row('ledger-host-old', { host: 'remote-b' }))).toBeNull();
    expect(ledgerCursorOf(index, 'ledger-host-old')).toBeNull();

    // A step the host did not answer in time: that host is let be for a while, so a sync of many
    // sessions does not wait on each.
    hosts.answer = async () => { throw new Error('daemon command timeout: ledger.scan'); };
    hosts.sent = [];
    expect(await advanceSessionLedger(index, row('ledger-host-slow-1', { host: 'remote-b' }))).toBeNull();
    expect(await advanceSessionLedger(index, row('ledger-host-slow-2', { host: 'remote-b' }))).toBeNull();
    expect(hosts.sent.map((c) => c.sid)).toEqual(['ledger-host-slow-1']);
    expect(ledgerCursorOf(index, 'ledger-host-slow-1')).toBeNull();
  }, 60_000);

  it('a mark the first release wrote for a host that did not answer is walked again', async () => {
    const sid = 'ledger-old-mark';
    await write(sid, [tool('Read', { file_path: '/w/after-mark.ts' }, 1)]);
    await indexSession(sid, false);
    index.writeHostMeta(`session-ledger-at:${sid}`, JSON.stringify({ epoch: null, at: 0, size: 0, missAt: Date.now() }));
    const walk = createLedgerWalk({
      index: () => index, sessions: async () => [row(sid)], sessionOf: async (s) => row(s),
      indexed: () => true, resync: () => {}, pauseMs: () => 0,
    });
    await walk.idle();
    expect(ledgerNamesOf(index, sid)).toEqual(['after-mark.ts']);
    walk.stop();
  });
});

describe('the catch-up walk', () => {
  it('reads every indexed session once and resyncs the one whose document lacks the names', async () => {
    await write('walk-old', [tool('Bash', { command: `cat >> ~/.claude/${GOLDEN} <<'EOF'` }, 1), ...laterTurns(5)]);
    await write('walk-small', [said('edited notes.md here', 1), tool('Edit', { file_path: '/w/notes.md' }, 2)]);
    await write('walk-unindexed', [tool('Edit', { file_path: '/w/never.md' }, 1)]);
    await indexSession('walk-old', false);
    await indexSession('walk-small', false);
    const resynced: string[] = [];
    const walk = createLedgerWalk({
      index: () => index,
      sessions: async () => [row('walk-old'), row('walk-small'), row('walk-unindexed'), row('walk-gone')],
      sessionOf: async (sid) => row(sid),
      indexed: (sid) => index.getDoc('session', sid) !== null || sid === 'walk-gone',
      resync: (sid) => resynced.push(sid),
      pauseMs: () => 0,
    });
    await walk.idle();
    expect(ledgerNamesOf(index, 'walk-old')).toContain(GOLDEN);
    expect(ledgerNamesOf(index, 'walk-small')).toEqual(['notes.md']);
    expect(ledgerCursorOf(index, 'walk-unindexed')).toBeNull();
    expect(resynced).toEqual(['walk-old']);
    // No transcript: marked, so the next start's walk does not look for it again for a day.
    expect(ledgerCursorOf(index, 'walk-gone')?.missingAt).toBeGreaterThan(0);
    walk.stop();
  }, 60_000);

  it('a session that throws is skipped; the walk goes on to the next', async () => {
    await write('walk-ok', [tool('Edit', { file_path: '/w/after-bad.md' }, 1)]);
    await indexSession('walk-ok', false);
    const walk = createLedgerWalk({
      index: () => index,
      sessions: async () => [row('walk-bad'), row('walk-ok')],
      sessionOf: async (sid) => row(sid),
      indexed: (sid) => { if (sid === 'walk-bad') throw new Error('SQLITE_IOERR'); return true; },
      resync: () => {},
      pauseMs: () => 0,
    });
    await walk.idle();
    expect(ledgerNamesOf(index, 'walk-ok')).toEqual(['after-bad.md']);
    walk.stop();
  });
});

describe('every session document carries the ledger', () => {
  it('each sessionToDoc call in src passes the file names', () => {
    const root = path.resolve(__dirname, '../../..');
    const callers: string[] = [];
    const walkDir = (dir: string) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const rel = path.join(dir, e.name);
        if (e.isDirectory()) walkDir(rel);
        else if (rel.endsWith('.ts')) {
          const text = fs.readFileSync(path.join(root, rel), 'utf8');
          for (const m of text.matchAll(/sessionToDoc\(\{([\s\S]*?)\n\s*\}\)/g)) callers.push(`${rel}:${m[1].includes('fileNames') ? 'ok' : 'MISSING fileNames'}`);
        }
      }
    };
    walkDir('src');
    expect(callers.length).toBeGreaterThanOrEqual(2);
    expect(callers.filter((c) => c.includes('MISSING'))).toEqual([]);
  });
});

describe('names in the index', () => {
  it('find a doc by the whole name only, never by a prefix of it', () => {
    index.upsert({ kind: 'session', ref: 's-names', title: 'Build work', updatedAt: 1, identifiers: ['s-names'], names: ['lanternhub-push-approval.md'] });
    index.upsert({ kind: 'task', ref: 't-ctx', title: 'LanternHub website', updatedAt: 1 });
    expect(index.search('lanternhub-push-approval.md').map((h) => h.ref)).toContain('s-names');
    expect(index.search('lanternhub').map((h) => h.ref)).not.toContain('s-names');
  });

  it('keep the hash of a doc without names, and travel to a copy of the index', async () => {
    const { exportReplicaDocs } = await import('../../../src/lib/hybrid-search/replica.js');
    const plain = { kind: 'task', ref: 't-plain', title: 'Plain', updatedAt: 1, identifiers: ['t-plain'] };
    index.upsert(plain);
    const hash = (index.db.prepare(`SELECT hash FROM doc WHERE ref = 't-plain'`).get() as { hash: string }).hash;
    expect(index.upsert({ ...plain, names: [] }).changed).toBe(false);
    index.upsert({ kind: 'session', ref: 's-copy', title: 'Copy', updatedAt: 1, identifiers: ['s-copy'], names: ['plan-notes.md'] });
    const [doc] = exportReplicaDocs(index.db, [{ kind: 'session', ref: 's-copy' }]);
    expect(doc.idents).toEqual(['s-copy']);
    expect(doc.names).toEqual(['plan-notes.md']);
    const copy = createSearchIndex({ dbPath: path.join(WALNUT_HOME as string, `copy-${Date.now()}.sqlite`) });
    try {
      copy.replica.importDocs([{ ...doc, tag: 't1' }]);
      expect(copy.search('plan-notes.md').map((h) => h.ref)).toContain('s-copy');
    } finally { copy.close(); }
    expect((index.db.prepare(`SELECT hash FROM doc WHERE ref = 't-plain'`).get() as { hash: string }).hash).toBe(hash);
  });
});
