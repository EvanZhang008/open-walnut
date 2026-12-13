/**
 * What a host's session was told, when the leader tells it too (sessions/told-copies.ts).
 *
 * 2026-11-24: the leader's records of what it told a host's session were left out of the row (host
 * fields), so it told the same thing again at every line: one session got the same folder move five
 * times in 33 minutes, and the same rule change at 04:01, 07:18 and 13:00. The leader keeps its own
 * copies now, and a reader takes what either copy says.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs/promises';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMockConstants } from '../../helpers/mock-constants.js';
vi.mock('../../../src/constants.js', () => createMockConstants('walnut-told-copies'));
import { WALNUT_HOME } from '../../../src/constants.js';
import { addTask } from '../../../src/core/task-manager.js';
import { SESSION_FIELD_OWNER, sessionFieldOwner } from '../../../src/core/sessions/session-row-owner.js';
import { LEADER_NESTED_TOLD, LEADER_TOLD_COPY, leaderToldAtBoundary, nestedToldOf, restartToldOf, toldIntoLeaderCopies } from '../../../src/core/sessions/told-copies.js';
import { pendingRestartNotice } from '../../../src/core/sessions/restart-notice.js';
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord, _resetSessionTrackerForTesting } from '../../../src/core/session-tracker.js';
import { awaitsLeaderStatement } from '../../../src/core/sessions/instruction-held.js';
import { HOOK_BOUNDARY_MS } from '../../../src/core/sessions/hook-statement.js';
import { _resetLeaderPresenceForTesting, _resetServerRoleForTesting, setLeaderPresence } from '../../../src/core/server-role.js';
import { hash } from '../../../src/core/sessions/instruction-diff.js';
import { instructionNoticeFor } from '../../../src/core/sessions/instruction-notice.js';
import { promptHash as createPromptHash, toldPlaceOf } from '../../../src/core/sessions/place-notice.js';
import { buildSessionContext } from '../../../src/core/sessions/session-context.js';
import { TEAM_CHARTER_WORKER } from '../../../src/core/team-charter.js';
import type { SessionInstructionsNoted, SessionRecord } from '../../../src/core/types.js';

beforeEach(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true });
  await fs.mkdir(WALNUT_HOME, { recursive: true });
});

describe('every told record a host owns has a leader copy', () => {
  it('each host field that records what a session was told (…Noted, …Told, …HookAt) is in LEADER_TOLD_COPY', () => {
    // A new told record on a host's row: give the leader its copy in told-copies.ts, or its
    // writes of it are left out and it tells the same thing at every line.
    const told = Object.keys(SESSION_FIELD_OWNER).filter((k) => sessionFieldOwner(k) === 'host' && /(Noted|Told|HookAt)$/.test(k));
    expect(told.sort()).toEqual(Object.keys(LEADER_TOLD_COPY).sort());
  });

  it('each host field with a told mark inside it (a `told` member of its type) has a leader copy too', () => {
    // 2026-12-13: `restartLoss.told`, a mark inside a host field, was written by the leader and left
    // out, so one reboot was told on every message for a day (43 times in one session). The rule
    // above reads only field names; this one reads each host field's declared type in types.ts,
    // inline or named (an interface or a type alias), so a new such mark fails here.
    // Comments left out, so only braces of the code count.
    const types = readFileSync(new URL('../../../src/core/types.ts', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    /** From `from`: the brace block it opens (`block`), or the declaration up to its `;` outside braces (`decl`). */
    const until = (from: number, stop: 'block' | 'decl') => {
      let depth = 0;
      for (let i = from; i < types.length; i++) {
        const c = types[i];
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (stop === 'block' && depth === 0) return types.slice(from, i + 1); }
        else if (stop === 'decl' && depth === 0 && c === ';') return types.slice(from, i);
      }
      return '';
    };
    const named = (name: string) => {
      const at = types.search(new RegExp(`export (?:interface ${name}\\b|type ${name}\\s*=)`));
      if (at < 0) return '';
      // An alias with no braces (a union of strings) holds no member.
      const brace = types.indexOf('{', at), semi = types.indexOf(';', at);
      return semi >= 0 && semi < brace ? '' : until(brace, 'block');
    };
    const recordStart = types.search(/export interface SessionRecord \{/);
    const recordAt = types.indexOf('{', recordStart);
    const record = until(recordAt, 'block');
    const TOLD = /(?:^|[\s{;,])told\??:\s*(?:boolean|true)\b/;
    const declOf = (k: string) => {
      // A field of SessionRecord itself is indented two spaces (a member of an inline type, more).
      const m = new RegExp(`\\n  '?${k}'?\\??:`).exec(record);
      return m ? until(recordAt + m.index + m[0].length, 'decl') : '';
    };
    // The parse reads every field's declaration (the table names every key of the type).
    expect(Object.keys(SESSION_FIELD_OWNER).filter((k) => !declOf(k).trim())).toEqual([]);
    const nested = Object.keys(SESSION_FIELD_OWNER).filter((k) => {
      if (sessionFieldOwner(k) !== 'host') return false;
      const decl = declOf(k);
      return TOLD.test(decl) || [...decl.matchAll(/\b([A-Z]\w+)\b/g)].some(([, n]) => TOLD.test(named(n)));
    });
    // The parse finds the marks it must (a named type, an inline one), and a field with none is left out.
    expect(nested).toEqual(expect.arrayContaining(['restartLoss', 'ownFolderMove', 'folderMoved']));
    expect(nested).not.toContain('cwd');
    // folderMoved is the host's own mark: its leader writer writes as that host (folder-gone.ts writingAsHost).
    expect(nested.filter((k) => k !== 'folderMoved').sort()).toEqual(Object.keys(LEADER_NESTED_TOLD).sort());
    for (const { copy } of Object.values(LEADER_NESTED_TOLD)) expect(sessionFieldOwner(copy)).toBe('leader');
  });

  it('a leader write of a told mark inside a host field goes to its copy, by what it is of', () => {
    const loss = { at: '2026-12-12T22:40:00.000Z', cause: 'machine_reboot', lost: [], state: 'skipped', told: true };
    expect(toldIntoLeaderCopies({ restartLoss: loss, title: 't' })).toEqual({ restartToldByLeader: loss.at, title: 't' });
    expect(toldIntoLeaderCopies({ ownFolderMove: { from: '/r', why: 'history-conflict', at: 'x', told: true } }))
      .toEqual({ ownFolderMoveToldByLeader: 'history-conflict:/r' });
    // A write that is not a told mark is left for the owner rule.
    const untold = { restartLoss: { ...loss, told: false } };
    expect(toldIntoLeaderCopies(untold)).toBe(untold);
    expect(nestedToldOf({ ownFolderMove: { from: '/r', why: 'history-conflict', at: 'y' }, ownFolderMoveToldByLeader: 'history-conflict:/r' }, 'ownFolderMove')).toBe(true);
    expect(nestedToldOf({ ownFolderMove: { from: '/other', why: 'history-conflict', at: 'y' }, ownFolderMoveToldByLeader: 'history-conflict:/r' }, 'ownFolderMove')).toBe(false);
  });

  it('each copy is the leader\'s, and a write moves only told fields into them', () => {
    for (const copy of Object.values(LEADER_TOLD_COPY)) expect(sessionFieldOwner(copy)).toBe('leader');
    expect(toldIntoLeaderCopies({ taskRoutingNoted: 1, title: 't', placeNoted: undefined }))
      .toEqual({ taskRoutingNotedByLeader: 1, title: 't', placeNotedByLeader: undefined });
    const plain = { title: 't' };
    expect(toldIntoLeaderCopies(plain)).toBe(plain);
  });
});

type Rec = Pick<SessionRecord, 'appliedAppendSystemPrompt' | 'engine' | 'lastCompactUuid' | 'lastCompactAt' | 'taskRoutingNoted' | 'taskRoutingNotedByLeader' | 'judge'>;
const RULE = TEAM_CHARTER_WORKER.split('\n').find((l) => l.startsWith('- ') && l.length > 60)!;

/** A host's session spawned before RULE was in its instructions. */
async function before(): Promise<{ task: Awaited<ReturnType<typeof addTask>>['task']; record: Rec }> {
  const { task } = await addTask({ title: 'Told copies' });
  const prompt = (await buildSessionContext(task.id)).systemPrompt.split('\n').filter((l) => l.trim() !== RULE.trim()).join('\n');
  return { task, record: { appliedAppendSystemPrompt: prompt, judge: 'host' } };
}
const toldRule = (prompt: string, toldAt: string, extra: Partial<SessionInstructionsNoted> = {}): SessionInstructionsNoted =>
  ({ version: 'v', promptHash: hash(prompt), lines: [hash(RULE)], blocks: {}, toldAt, ...extra });

describe('a host\'s session is told a change once, whichever server told it', () => {
  it('the rule is due while neither copy says it was told', async () => {
    const { task, record } = await before();
    expect(instructionNoticeFor(record, task)).toContain(RULE.slice(2, 40));
  });

  it('told by the leader (its copy), or by the host (the row\'s own): not told again', async () => {
    const { task, record } = await before();
    const at = new Date().toISOString();
    expect(instructionNoticeFor({ ...record, taskRoutingNotedByLeader: toldRule(record.appliedAppendSystemPrompt!, at) }, task)).toBeNull();
    expect(instructionNoticeFor({ ...record, taskRoutingNoted: toldRule(record.appliedAppendSystemPrompt!, at) }, task)).toBeNull();
  });

  it('the newer copy counts: an older one that lacks the rule does not make it due again', async () => {
    const { task, record } = await before();
    const p = record.appliedAppendSystemPrompt!;
    const older = toldRule(p, new Date(Date.now() - 4 * 3_600_000).toISOString(), { lines: [] });
    expect(instructionNoticeFor({ ...record, taskRoutingNoted: older, taskRoutingNotedByLeader: toldRule(p, new Date().toISOString()) }, task)).toBeNull();
  });

  it('either copy\'s lines count, whichever is newer: a host that had not seen the leader\'s copy does not make its rule due again', async () => {
    const { task, record } = await before();
    const p = record.appliedAppendSystemPrompt!;
    const leader = toldRule(p, new Date(Date.now() - 60_000).toISOString());
    const host = toldRule(p, new Date().toISOString(), { lines: [] });
    expect(instructionNoticeFor({ ...record, taskRoutingNoted: host, taskRoutingNotedByLeader: leader }, task)).toBeNull();
  });

  it('once the row is the leader\'s own again, its old copy counts for nothing', async () => {
    const { task, record } = await before();
    const leaderCopy = toldRule(record.appliedAppendSystemPrompt!, new Date().toISOString());
    expect(instructionNoticeFor({ ...record, judge: undefined, taskRoutingNotedByLeader: leaderCopy }, task)).toContain(RULE.slice(2, 40));
  });

  it('a hook statement on the boundary before counts for none after a compaction, until carried onto the one it answered', async () => {
    const { task, record } = await before();
    const p = record.appliedAppendSystemPrompt!;
    const hookAt = new Date(Date.now() - 60_000).toISOString();
    const stated = toldRule(p, hookAt, { byHookAt: hookAt, compactUuid: 'b0' });
    const compacted: Rec = { ...record, lastCompactUuid: 'b1', lastCompactAt: new Date(Date.now() - 30_000).toISOString(), taskRoutingNotedByLeader: stated };
    expect(instructionNoticeFor(compacted, task)).toContain(RULE.slice(2, 40));
    // Where the leader applies the host's boundary, the statement made for it is carried onto it.
    const beforeRow = { ...record, claudeSessionId: 's', lastCompactUuid: 'b0', lastCompactAt: new Date(Date.now() - 3_600_000).toISOString(), taskRoutingNotedByLeader: stated } as SessionRecord;
    const next = { ...beforeRow, lastCompactUuid: 'b1', lastCompactAt: compacted.lastCompactAt } as SessionRecord;
    leaderToldAtBoundary(beforeRow, next);
    expect(next.taskRoutingNotedByLeader?.compactUuid).toBe('b1');
    expect(instructionNoticeFor(next, task)).toBeNull();
    // One made for an earlier boundary (before the boundary before this one) is not carried.
    const old = { ...beforeRow, lastCompactAt: new Date(Date.now() - 20_000).toISOString() } as SessionRecord;
    const next2 = { ...old, lastCompactUuid: 'b1', lastCompactAt: new Date().toISOString() } as SessionRecord;
    leaderToldAtBoundary(old, next2);
    expect(next2.taskRoutingNotedByLeader?.compactUuid).toBe('b0');
  });
});

describe('the place a host\'s session was told', () => {
  it('the leader\'s copy counts', () => {
    const prompt = 'You are a coding session opened by Walnut';
    const told = toldPlaceOf({ appliedAppendSystemPrompt: prompt, project: 'Old', judge: 'host', placeNotedByLeader: { promptHash: createPromptHash(prompt), project: 'New' } }, 't1');
    expect(told.project).toBe('New');
  });
});

describe('the leader\'s told state follows a boundary the host read', () => {
  const row = (over: Partial<SessionRecord> = {}) => ({ claudeSessionId: 's', judge: 'host', lastCompactUuid: 'b0', lastCompactAt: '2026-11-24T10:00:00.000Z', output_mode_injected: 'rich', ...over }) as SessionRecord;
  it('the rich-output instruction is due again, unless the hook restated it for that boundary; a hint the hook stated moves onto it', () => {
    const next = row({ lastCompactUuid: 'b1', lastCompactAt: '2026-11-24T12:00:00.000Z' });
    leaderToldAtBoundary(row(), next, Date.parse('2026-11-24T12:30:00.000Z'));
    expect(next.output_mode_injected).toBeUndefined();
    const hinted = row({ outputModeHookAtByLeader: '2026-11-24T11:59:00.000Z', hintState: { told: { 'rich-output': { byHookAt: '2026-11-24T11:59:00.000Z', compact: 'b0' } } } as never });
    const next2 = row({ lastCompactUuid: 'b1', lastCompactAt: '2026-11-24T12:00:00.000Z' });
    leaderToldAtBoundary(hinted, next2, Date.parse('2026-11-24T12:30:00.000Z'));
    expect(next2.output_mode_injected).toBe('rich');
    expect(next2.hintState?.told['rich-output']).toMatchObject({ compact: 'b1' });
  });

  it('a change on the same boundary, or an older one replayed after it, changes nothing', () => {
    const next = row();
    leaderToldAtBoundary(row(), next);
    expect(next.output_mode_injected).toBe('rich');
    const older = row({ lastCompactUuid: 'b-old', lastCompactAt: '2026-11-24T09:00:00.000Z' });
    leaderToldAtBoundary(row(), older);
    expect(older.output_mode_injected).toBe('rich');
  });
});

describe('a host replica adds no notice of its own before the leader\'s told record of a compaction is here', () => {
  // 2026-12-10: the leader answered the compaction hook and stated every changed rule (13 KB) in its
  // copy; a host replica that had not received that copy yet told the same 13 KB again on its next
  // line, 34 s later (4 min in another session). The leader's own line (1129 characters) carried none.
  const asReplica = () => { process.env.WALNUT_ROLE = 'replica'; _resetServerRoleForTesting(); setLeaderPresence(true, 'test'); };
  afterEach(() => { delete process.env.WALNUT_ROLE; _resetServerRoleForTesting(); _resetLeaderPresenceForTesting(); });

  /** A host's session that compacted `agoMs` ago; its host copy is on the boundary before. */
  async function compacted(agoMs: number) {
    const { task, record } = await before();
    const p = record.appliedAppendSystemPrompt!;
    const row = { ...record, lastCompactUuid: 'b1', lastCompactAt: new Date(Date.now() - agoMs).toISOString(),
      taskRoutingNoted: toldRule(p, new Date(Date.now() - 4 * 3_600_000).toISOString(), { lines: [], compactUuid: 'b0' }) };
    return { task, row, p };
  }

  it('waits on the replica until a told record for the boundary is here', async () => {
    const { task, row, p } = await compacted(30_000);
    expect(awaitsLeaderStatement(row)).toBe(false); // the leader never waits
    asReplica();
    expect(awaitsLeaderStatement(row)).toBe(true);
    // What would be told meanwhile is what the hook stated: the rule is due by the record alone.
    expect(instructionNoticeFor(row, task)).toContain(RULE.slice(2, 40));
    // The leader's hook statement for the boundary is here: no wait, and the rule it said is not due.
    const at = new Date(Date.now() - 29_000).toISOString();
    const stated = { ...row, taskRoutingNotedByLeader: toldRule(p, at, { byHookAt: at, compactUuid: 'b1' }) };
    expect(awaitsLeaderStatement(stated)).toBe(false);
    expect(instructionNoticeFor(stated, task)).toBeNull();
    // A record on another prompt is no record of this boundary.
    expect(awaitsLeaderStatement({ ...row, taskRoutingNotedByLeader: { ...toldRule('another prompt', at, { compactUuid: 'b1' }) } })).toBe(true);
  });

  it('only while the boundary is new and the leader answers', async () => {
    const late = await compacted(HOOK_BOUNDARY_MS + 1_000);
    const { row } = await compacted(30_000);
    asReplica();
    expect(awaitsLeaderStatement(late.row)).toBe(false);
    setLeaderPresence(false, 'test');
    expect(awaitsLeaderStatement(row)).toBe(false);
  });

  it('the one place a server adds a notice of its own to a line is the one that waits', () => {
    // A second way to put a notice on a line would add it without the wait: it waits too, or the
    // replica tells again what the leader's hook said.
    const read = (f: string) => readFileSync(new URL(`../../../src/${f}`, import.meta.url), 'utf8');
    const callers = (src: string) => (src.match(/\bwithInstructionNotice\(/g) ?? []).length;
    const notice = read('core/sessions/instruction-notice.ts');
    expect(callers(notice)).toBe(2); // its definition and the attach in instructionNoticeForSession
    const root = fileURLToPath(new URL('../../../src/', import.meta.url));
    const elsewhere = (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && f.split(path.sep).join('/') !== 'core/sessions/instruction-notice.ts')
      .filter((f) => callers(readFileSync(path.join(root, f), 'utf8')) > 0);
    expect(elsewhere).toEqual([]);
    expect(notice).toMatch(/lookup\(sessionId, Date\.now\(\), true\)/);
    expect(notice).toMatch(/ownLine && awaitsLeaderStatement\(record, now\)/);
  });
});

describe('a host\'s session is told of a restart once, on the leader', () => {
  // 2026-12-13: clouddev rebooted once (12-12 22:27 UTC); the leader's `restartLoss.told` write on
  // that host's row was left out (a host field), so one session read the notice on 43 messages in a day.
  const SID = 'told-restart-host-row';
  const loss = { at: '2026-12-12T22:40:00.000Z', bootAt: '2026-12-12T22:27:00.000Z', cause: 'machine_reboot' as const, lost: [], state: 'skipped' as const, told: false };
  beforeEach(() => { _resetSessionTrackerForTesting(); });

  it('the leader tells it once and keeps its own mark; a new loss is told again', async () => {
    const { task } = await addTask({ title: 'Host row restart' });
    await createSessionRecord(SID, task.id, 'p', '/tmp', { host: 'devbox' } as never);
    await updateSessionRecord(SID, { judge: 'host', restartLoss: loss } as never);
    expect((await getSessionByClaudeId(SID))?.restartLoss?.at).toBe(loss.at);
    const first = await pendingRestartNotice(SID);
    expect(first?.text).toContain('This computer rebooted');
    await first!.markTold();
    const rec = await getSessionByClaudeId(SID);
    // The host's own field is left as the host wrote it (the tracker moved the leader's mark into
    // its copy); the leader's copy says it was told.
    expect(rec?.restartLoss?.told).toBe(false);
    expect(rec?.restartToldByLeader).toBe(loss.at);
    expect(restartToldOf(rec!)).toBe(true);
    for (let i = 0; i < 3; i++) expect(await pendingRestartNotice(SID)).toBeNull();
    // Another death on the host: a new loss, told once more.
    expect(restartToldOf({ ...rec!, restartLoss: { ...loss, at: '2026-12-13T10:00:00.000Z' } })).toBe(false);
    // The leader took the row back: its mark of this loss still counts, so it is not told again.
    expect(restartToldOf({ ...rec!, judge: undefined })).toBe(true);
  });
});
