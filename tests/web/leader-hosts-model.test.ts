/**
 * Settings > Remote Hosts' words for the main Walnut (web/src/components/settings/sections/leader/leader-hosts-model.ts):
 * the Hosts line of every state the design names that this server can say now, each row's tag, state and menu item,
 * the readiness check's head and rows. Host names are neutral stand-ins (cloud-box, spare-box, home-pc).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LeaderHostsFacts, ReadinessCheck } from '../../web/src/api/leader-hosts';
import { ago, checkHead, hostsLine, readinessRowWords, rowBits, witnessName, HELP_LINE, type Names } from '../../web/src/components/settings/sections/leader/leader-hosts-model';

const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { process.env.TZ = ORIGINAL_TZ; });

const names: Names = { local: 'This Mac', localWords: 'this Mac', host: (a) => a };
const AT = Date.parse('2026-12-02T05:41:00.000Z'); // 9:41 PM in Los Angeles

function facts(over: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts {
  return {
    on: true,
    canAct: true,
    at: AT,
    section: { ok: true, relayCommit: false, takeover: null },
    here: { machine: 'm-a', name: 'home-mac', leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 } },
    standby: { host: 'cloud-box', dir: '/srv/standby', held: { batch: 9, takenAt: '2026-12-02T05:40:48.000Z' }, behindS: 12 },
    witnesses: { answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [], at: AT },
    witnessPlaces: [{ id: 'w-b', host: 'cloud-box' }, { id: 'w-k', doorHost: 'companion.example.net', relays: 1 }, { id: 'w-s', host: 'spare-box' }],
    hosts: { 'cloud-box': { machine: 'm-b', role: 'standby', switchTarget: true }, 'spare-box': { role: null, switchTarget: false }, 'home-pc': { role: null, switchTarget: false } },
    check: null,
    ...over,
  };
}

describe('the Hosts line', () => {
  it('off: nothing (the page as it was)', () => {
    expect(hostsLine({ on: false }, names)).toBeNull();
  });

  it('Ready, with the help line that names the leader', () => {
    expect(hostsLine(facts(), names)).toEqual({ word: 'Ready', tone: 'ok', text: 'Your main Walnut runs on this Mac; its standby copy is on cloud-box. 3 of 3 witnesses answer.', help: HELP_LINE });
  });

  it('a phone reads only: the help line names the machine to open', () => {
    // Away from it the page's names are the main Walnut's machine (LeaderHostsContext.tsx elsewhereName).
    expect(hostsLine(facts({ canAct: false }), { ...names, local: 'home-mac', localWords: 'home-mac' })?.help).toBe('Your main Walnut is the leader. To move it, open Remote Hosts in Walnut on home-mac.');
  });

  it('Not set up: no standby copy; a copy with no leader_switch section says why', () => {
    expect(hostsLine(facts({ standby: null }), names)).toMatchObject({ word: 'Not set up', tone: 'muted', text: 'Your main Walnut runs on this Mac, with no standby copy yet.' });
    expect(hostsLine(facts({ section: { ok: false, problem: 'leader_switch.witnesses lists 0; at least three are needed', relayCommit: false, takeover: null } }), names)?.text)
      .toBe('Your main Walnut runs on this Mac; its standby copy is on cloud-box. The leader switch is not set up: leader_switch.witnesses lists 0; at least three are needed.');
  });

  it('Restart needed: the section is set but this Walnut started without the permission', () => {
    expect(hostsLine(facts({ here: { machine: 'm-a', name: 'home-mac', leads: true, permit: null } }), names)).toMatchObject({ word: 'Restart needed', tone: 'warn', text: 'Restart Walnut on this Mac to load the permission: it is loaded only when Walnut starts.' });
  });

  it('Sending the first copy, then Copy stopped with its reason', () => {
    const sending = facts({ standby: { host: 'cloud-box', dir: '/s', held: null, underWay: { since: AT, sentBytes: 6.2 * 1024 ** 3, stagedBytes: 7e9 }, behindS: null } });
    expect(hostsLine(sending, names)).toMatchObject({ word: 'Sending', tone: 'live', text: 'Sending the first copy to cloud-box: 6.2 GB sent so far.' });
    const stopped = facts({ standby: { host: 'cloud-box', dir: '/s', held: null, lastFailure: { at: AT, reason: 'the link dropped' }, behindS: null } });
    expect(hostsLine(stopped, names)).toMatchObject({ word: 'Copy stopped', tone: 'error', text: 'The first copy to cloud-box stopped. This Mac runs as usual.', help: 'The link dropped.' });
  });

  it('Copy behind past the switch\'s five minutes', () => {
    expect(hostsLine(facts({ standby: { host: 'cloud-box', dir: '/s', held: { batch: 1, takenAt: 't' }, behindS: 540 } }), names))
      .toMatchObject({ word: 'Copy behind', text: 'This Mac runs as usual. cloud-box\'s copy is 9 min behind; try again once it catches up.' });
  });

  it('Needs a look: a witness that has not confirmed this Mac, named by where it is kept', () => {
    const since = Date.parse('2026-12-02T05:38:00.000Z');
    const f = facts({ witnesses: { answered: 3, of: 3, need: 2, naming: 2, unconfirmed: [{ id: 'w-k', since }], at: AT } });
    expect(hostsLine(f, names)).toMatchObject({ word: 'Needs a look', text: 'The Cloud companion\'s witness has not confirmed this Mac since 9:38 PM; 2 of 3 still do (2 needed).' });
  });

  it('Not ready: the last check of the standby refused', () => {
    const check: ReadinessCheck = { id: 'x', host: 'cloud-box', machine: 'm-b', startedAt: AT, finishedAt: AT, verdict: 'refused', rows: [{ key: 'witnesses-there', state: 'refused' }, { key: 'copy', state: 'ready' }] };
    expect(hostsLine(facts({ check }), names)).toMatchObject({ word: 'Not ready', text: 'This Mac runs as usual. cloud-box cannot take over yet: one check refused.' });
  });
});

describe('a host row', () => {
  it('This Mac is the main Walnut; cloud-box keeps the copy, 12 s behind, and offers the move', () => {
    expect(rowBits(facts(), { alias: '__local__', local: true }, names)).toEqual({ tag: 'main', state: null, item: null });
    expect(rowBits(facts(), { alias: 'cloud-box', local: false }, names)).toEqual({
      tag: 'standby', state: 'standby copy 12 s behind', item: { key: 'leader-move', label: 'Move main Walnut here...', disabled: false },
    });
  });

  it('another host while the copy is on cloud-box: moving the copy is not offered here, with why', () => {
    expect(rowBits(facts(), { alias: 'spare-box', local: false }, names)).toEqual({
      tag: null, state: null, item: { key: 'leader-standby-here', label: 'Move the standby copy here...', disabled: true, why: 'Walnut keeps one standby copy, on cloud-box; moving it is not offered here.' },
    });
  });

  it('the move disabled with its reason: no section, no machine, no permission', () => {
    const noSection = rowBits(facts({ section: { ok: false, problem: 'config.yaml has no leader_switch section', relayCommit: false, takeover: null } }), { alias: 'cloud-box', local: false }, names);
    expect(noSection?.item).toMatchObject({ disabled: true, why: 'The leader switch is not set up: config.yaml has no leader_switch section.' });
    const noMachine = rowBits(facts({ hosts: { 'cloud-box': { role: 'standby', switchTarget: false } } }), { alias: 'cloud-box', local: false }, names);
    expect(noMachine?.item?.why).toBe('cloud-box is not one of the machines the leader switch moves between.');
    const noPermit = rowBits(facts({ here: { machine: 'm-a', name: 'x', leads: true, permit: null } }), { alias: 'cloud-box', local: false }, names);
    expect(noPermit?.item?.why).toBe('Restart Walnut on this Mac first: it loads the permission only when it starts.');
  });

  it('a phone: tags and lines, no menu item', () => {
    expect(rowBits(facts({ canAct: false }), { alias: 'cloud-box', local: false }, names)).toEqual({ tag: 'standby', state: 'standby copy 12 s behind', item: null });
  });

  it('off: nothing', () => {
    expect(rowBits({ on: false }, { alias: 'cloud-box', local: false }, names)).toBeNull();
  });
});

describe('the readiness check', () => {
  const finished = (rows: ReadinessCheck['rows'], verdict: ReadinessCheck['verdict']): ReadinessCheck => ({ id: 'x', host: 'cloud-box', machine: 'm-b', startedAt: AT, finishedAt: AT, verdict, rows });

  it('one-way today: no move offered, and why until when', () => {
    const c = finished([{ key: 'way-back', state: 'not-yet', facts: { alone: 1, of: 3, need: 2, relayNeeded: true, relayCommit: false } }], 'one-way');
    expect(checkHead(c, 'cloud-box', names)).toEqual({ tone: 'warn', text: 'Checked 9:41 PM. Moving is not offered here yet: your main Walnut could not move back to this Mac. This stays so until the way back was run on real machines.' });
    expect(readinessRowWords(c.rows[0]!, 'cloud-box', names)).toMatchObject({
      title: 'A way back to this Mac', word: 'Not yet', line: 'This Mac would reach 1 of 3 witnesses: the relay a way back needs stays off until it was run on real machines.',
    });
  });

  it('the rows of a check that passed, in the design\'s words', () => {
    const r = (key: ReadinessCheck['rows'][number]['key'], f: ReadinessCheck['rows'][number]['facts']) => readinessRowWords({ key, state: 'ready', facts: f }, 'cloud-box', names);
    expect(r('permit', {})).toMatchObject({ title: 'This Mac holds the write permission', line: 'Only your running main Walnut can hand it over.', word: 'Ready' });
    expect(r('witnesses-here', { answered: 3, of: 3, need: 2, naming: 3 }).line).toBe('3 of 3 answer and name this Mac.');
    expect(r('copy', { landedAgoS: 12 }).line).toBe('Last copy 12 s ago. It verifies; nothing in it was changed by hand.');
    expect(r('witnesses-there', { alone: 3, of: 3, need: 2 })).toMatchObject({ title: 'Witnesses cloud-box reaches without this Mac', line: '3 of 3 on its own (2 needed).' });
    expect(r('run', { freeBytes: 11 * 1024 ** 3, needBytes: 4.1 * 1024 ** 3, version: '0.6.40', ourVersion: '0.6.40' }).line).toBe('11.0 GB free where the new home goes, 4.1 GB needed. Walnut 0.6.40, the same as this Mac.');
    expect(r('caught-up', { windowMs: 300_000 }).line).toBe('The last part of the copy fits the 5 minute switch window.');
    expect(r('sessions', { moves: 3, ends: [{ title: 'Scratch', why: 'x' }] }).line).toBe('3 move to cloud-box. 1 ends: Scratch.');
    expect(r('way-back', { alone: 2, of: 3, need: 2 }).line).toBe('This Mac reaches 2 of 3 witnesses on its own (2 needed).');
  });

  it('a refused row: its counts, and the product\'s own sentence under them', () => {
    const w = readinessRowWords({ key: 'witnesses-there', state: 'refused', facts: { alone: 1, of: 3, need: 2 }, why: 'the new leader cannot reach a majority of the witnesses on its own' }, 'cloud-box', names);
    expect(w).toMatchObject({ word: 'Refused', tone: 'error', line: '1 of 3 on its own (2 needed).', detail: 'The new leader cannot reach a majority of the witnesses on its own.' });
  });

  it('running, refused and ready heads', () => {
    expect(checkHead({ id: 'x', host: 'cloud-box', machine: 'm-b', startedAt: AT, rows: [] }, 'cloud-box', names).text).toBe('Checking. Nothing changes while it checks.');
    expect(checkHead(finished([{ key: 'copy', state: 'refused' }, { key: 'run', state: 'refused' }], 'refused'), 'cloud-box', names).text).toBe('Checked 9:41 PM. Not ready: 2 checks refused. Nothing changed; this Mac runs as usual.');
    expect(checkHead(finished([], 'ready'), 'cloud-box', names).text).toBe('Checked 9:41 PM. Ready: cloud-box can take over, and this Mac could lead again after it.');
  });
});

describe('no row says a number it does not have', () => {
  it('every row, in every state, with no facts: no "undefined" or "NaN"', () => {
    const keys: ReadinessCheck['rows'][number]['key'][] = ['permit', 'witnesses-here', 'copy', 'witnesses-there', 'run', 'caught-up', 'sessions', 'way-back', 'other'];
    const states: ReadinessCheck['rows'][number]['state'][] = ['checking', 'ready', 'refused', 'not-yet', 'waits'];
    for (const key of keys) for (const state of states) {
      const w = readinessRowWords({ key, state, why: 'a reason' }, 'cloud-box', names);
      expect(`${w.title} ${w.line} ${w.detail ?? ''}`, `${key} ${state}`).not.toMatch(/undefined|NaN/);
    }
  });

  it('a check refused with no row refused (parts that could not run) says so; a one-way with a reason says the reason', () => {
    const at = { id: 'x', host: 'cloud-box', machine: 'm-b', startedAt: AT, finishedAt: AT };
    expect(checkHead({ ...at, verdict: 'refused', rows: [{ key: 'copy', state: 'waits' }] }, 'cloud-box', names).text).toBe('Checked 9:41 PM. Not ready: some checks could not run. Nothing changed; this Mac runs as usual.');
    expect(checkHead({ ...at, verdict: 'one-way', rows: [{ key: 'way-back', state: 'not-yet', why: 'config.yaml has no leader_switch section' }] }, 'cloud-box', names).text)
      .toBe('Checked 9:41 PM. Moving is not offered here yet: your main Walnut could not move back to this Mac: config.yaml has no leader_switch section.');
    // A verdict this window does not know is never read as ready.
    expect(checkHead({ ...at, verdict: 'later' as never, rows: [] }, 'cloud-box', names).text).toMatch(/Not ready/);
  });
});

describe('small words', () => {
  it('how long ago, and a witness named by where it is', () => {
    expect([ago(12), ago(540), ago(7200)]).toEqual(['12 s', '9 min', '2 h']);
    expect(witnessName('w-b', facts(), names)).toBe('cloud-box\'s witness');
    expect(witnessName('w-x', facts(), names)).toBe('Witness w-x');
  });
});
