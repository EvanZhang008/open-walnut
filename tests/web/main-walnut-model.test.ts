/**
 * Remote Hosts > More settings > Main Walnut's words (web/src/components/settings/sections/leader/main-walnut-model.ts):
 * the witnesses' line in every state the page can be in (none set up, a setup waiting for its restart, not read, a read
 * that failed, all confirming, some not), each witness's details row, the takeover switch off and unavailable while a
 * main Walnut it moved could not move back (or set in config.yaml by hand), the two rules, and More settings' summary.
 * Host names are neutral stand-ins (cloud-box, spare-box).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LeaderHostsFacts } from '../../web/src/api/leader-hosts';
import type { Names } from '../../web/src/components/settings/sections/leader/leader-hosts-model';
import { TAKEOVER_AFTER_CHOICES_S, TAKEOVER_MAX_BEHIND_CHOICES_S } from '../../web/src/api/leader-hosts';
import * as server from '../../src/core/leader/switch/takeover-limits';
import { WHEN_IT_ACTS, lastTurnOff, mainWitnesses, minutesText, moreSummary, takeoverLimitRows, takeoverRow, whatEndsPermission, withTurnOff } from '../../web/src/components/settings/sections/leader/main-walnut-model';

const ORIGINAL_TZ = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/Los_Angeles'; });
afterAll(() => { process.env.TZ = ORIGINAL_TZ; });

const names: Names = { local: 'This Mac', localWords: 'this Mac', host: (a) => a };
const AT = Date.parse('2026-12-02T05:41:00.000Z'); // 9:41 PM in Los Angeles
const SINCE = Date.parse('2026-12-02T05:38:00.000Z'); // 9:38 PM

function facts(over: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts {
  return {
    on: true,
    canAct: true,
    at: AT,
    section: { ok: true, relayCommit: false, takeover: null, takeoverRefusal: 'one-way' },
    here: { machine: 'm-a', name: 'home-mac', leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 } },
    standby: { host: 'cloud-box', dir: '/srv/standby', behindS: 12 },
    witnesses: { answered: 3, of: 3, need: 2, naming: 3, unconfirmed: [], at: AT },
    witnessPlaces: [{ id: 'w1', host: 'cloud-box' }, { id: 'w2', host: 'spare-box' }, { id: 'w3', doorHost: 'box.example.test', companion: true }],
    ...over,
  };
}

describe('the witnesses', () => {
  it('all confirming: where each one is, and a details row each that confirms', () => {
    const w = mainWitnesses(facts(), names);
    expect(w.line).toBe('3 of 3 answer: on cloud-box, spare-box and the Cloud companion.');
    expect(w.tone).toBeNull();
    expect(w.details.map((d) => [d.label, d.word, d.tone])).toEqual([['On cloud-box', 'Confirms', 'ok'], ['On spare-box', 'Confirms', 'ok'], ['On the Cloud companion', 'Confirms', 'ok']]);
  });

  it('one not confirming: the count, when it was read and how many are needed; its row says since when, the companion\'s points to Phones & Cloud', () => {
    const w = mainWitnesses(facts({ witnesses: { answered: 2, of: 3, need: 2, naming: 2, unconfirmed: [{ id: 'w3', since: SINCE }], at: AT } }), names);
    expect(w.line).toBe('2 of 3 confirm this Mac, as it reads them at 9:41 PM; 2 are needed.');
    expect(w.tone).toBeNull();
    expect(w.details[2]).toEqual({ id: 'w3', label: 'On the Cloud companion', word: 'Not confirming', tone: 'warn', help: 'Has not confirmed this Mac since 9:38 PM.', phones: true });
    const two = mainWitnesses(facts({ witnesses: { answered: 1, of: 3, need: 2, naming: 1, unconfirmed: [{ id: 'w2', since: null }, { id: 'w3', since: SINCE }], at: AT } }), names);
    expect(two.tone).toBe('warn');
    expect(two.details[1]).toMatchObject({ help: 'Has not confirmed this Mac since Walnut started here.', phones: false });
  });

  it('a witness on this machine, at a door that is not the companion\'s, and one the config does not place', () => {
    const w = mainWitnesses(facts({ witnessPlaces: [{ id: 'w1', here: true }, { id: 'w2', doorHost: 'door.example.test' }, { id: 'w3' }] }), names);
    expect(w.line).toBe('3 of 3 answer: on this Mac, door.example.test and witness w3.');
    expect(w.details.map((d) => d.label)).toEqual(['On this Mac', 'At door.example.test', 'Witness w3']);
    // A door others are relayed through is the companion's (the setup by hand names it so).
    expect(mainWitnesses(facts({ witnessPlaces: [{ id: 'w1', doorHost: 'x.example.test', relays: 1 }] }), names).details[0]!.label).toBe('On the Cloud companion');
  });

  it('none set up, a section typed wrong, a setup waiting for its restart, not read, a read that failed', () => {
    expect(mainWitnesses(facts({ section: { ok: false, relayCommit: false, takeover: null }, witnessPlaces: [], witnesses: null }), names))
      .toEqual({ line: 'None yet: setting up a standby copy from a host\'s Details picks three.', tone: null, details: [] });
    // A phone reads only: it is told where the setup is made.
    const phone: Names = { local: 'home-mac', localWords: 'home-mac', host: (a) => a };
    expect(mainWitnesses(facts({ canAct: false, section: { ok: false, relayCommit: false, takeover: null }, witnessPlaces: [], witnesses: null }), phone).line)
      .toBe('None yet: setting up a standby copy from a host\'s Details in Walnut on home-mac picks three.');
    expect(mainWitnesses(facts({ section: { ok: false, problem: 'leader_switch.witnesses lists 0; at least three are needed', relayCommit: false, takeover: null } }), names))
      .toMatchObject({ line: 'Not read: leader_switch.witnesses lists 0; at least three are needed.', tone: 'warn' });
    const record = { v: 1 as const, host: 'cloud-box', machine: 'm-b', savedAt: 1, witnesses: [] };
    const waiting = mainWitnesses(facts({ witnesses: null, setup: { record, permitLoaded: false, canRestart: true, startedAt: 1 } }), names);
    expect(waiting.line).toBe('Not set up yet: the setup under cloud-box shows each step.');
    expect(waiting.details.every((d) => d.word === 'Not read')).toBe(true);
    expect(mainWitnesses(facts({ witnesses: null }), names).line).toBe('Not read: this Walnut does not run the write permission now.');
    expect(mainWitnesses(facts({ witnesses: { answered: 0, of: 3, need: 2, naming: 0, unconfirmed: [], at: AT, error: 'the witnesses did not answer within 3 s' } }), names))
      .toMatchObject({ line: 'Could not be read: the witnesses did not answer within 3 s.', tone: 'warn' });
  });

  it('never says undefined or NaN in any state above', () => {
    const states: Array<Partial<LeaderHostsFacts>> = [{}, { witnesses: null }, { witnessPlaces: undefined }, { section: undefined }, { standby: null }, { standby: undefined, witnesses: undefined }];
    for (const s of states) {
      const f = facts(s);
      const words = [mainWitnesses(f, names).line, ...mainWitnesses(f, names).details.map((d) => `${d.label} ${d.help ?? ''}`), takeoverRow(f, names).help];
      for (const w of words) expect(w).not.toMatch(/undefined|NaN|null/);
    }
  });
});

describe('the standby takes over by itself', () => {
  it('off and not available while a main Walnut it moved could not move back, naming the standby', () => {
    expect(takeoverRow(facts(), names)).toEqual({ on: false, word: 'Not available', tone: 'muted', help: 'Off. Not available: cloud-box would take over for good, because the main Walnut could not move back to this Mac yet.' });
    expect(takeoverRow(facts({ standby: null }), names).help).toBe('Off. Not available: there is no standby copy yet, and your main Walnut could not move back to this Mac after a takeover.');
    // An older server says no reason: the same, since this window never turns it on.
    expect(takeoverRow(facts({ section: { ok: true, relayCommit: false, takeover: null } }), names).word).toBe('Not available');
  });

  it('no recent readiness check, no standby, and the way back found: each says so, still off here', () => {
    const at = (takeoverRefusal: 'no-standby' | 'unchecked' | null) => takeoverRow(facts({ section: { ok: true, relayCommit: false, takeover: null, takeoverRefusal } }), names);
    expect(at('unchecked')).toEqual({ on: false, word: 'Not available', tone: 'muted', help: 'Off. Not available until Check readiness on cloud-box finds a way back to this Mac.' });
    expect(at('no-standby').help).toBe('Off. Not available: there is no standby copy to take over with yet.');
    expect(at(null).help).toBe('Off. Turning it on from this window comes later; config.yaml and the command line do it now.');
  });

  const ON = { ok: true, relayCommit: false, takeover: { afterS: 600, maxBehindS: 300 }, takeoverRefusal: 'one-way' as const };
  const OFF_HERE = { ok: true, relayCommit: false, takeover: null, takeoverRefusal: 'one-way' as const };

  it('turned on in config.yaml: the window at the main Walnut turns it off; any other reads it, changed in config.yaml', () => {
    expect(takeoverRow(facts({ section: ON }), names)).toEqual({ on: true, word: 'On', tone: 'muted', canTurnOff: true, help: 'On: cloud-box takes over 10 min after your main Walnut is gone. You can turn it off here, but not back on.' });
    const read = { on: true, word: 'In config.yaml', tone: 'muted', help: 'On in config.yaml: cloud-box takes over 10 min after your main Walnut is gone. Change it there.' };
    expect(takeoverRow(facts({ section: ON, canAct: false }), names)).toEqual(read);
    expect(takeoverRow(facts({ section: ON, here: { machine: 'm-b', name: 'cloud-box', leads: false, permit: null } }), names)).toEqual(read);
  });

  it('turned off here, the standby not confirming yet: still active, with why and when it was last asked', () => {
    const t = takeoverRow(facts({ section: OFF_HERE, takeoverOff: { confirmed: false, host: 'cloud-box', at: AT, code: 'not-yet', why: 'x', turnedOff: true } }), names);
    expect(t).toEqual({
      on: false, word: 'Still active', tone: 'warn',
      help: "Turned off here. cloud-box hasn't confirmed yet, so it may still take over.",
      standby: { label: 'On cloud-box', word: 'Not confirmed', tone: 'warn', help: 'Last asked at 9:41 PM: cloud-box has not checked since it was turned off; it checks when the next copy arrives.' },
    });
    expect(takeoverRow(facts({ section: OFF_HERE, takeoverOff: { confirmed: false, host: 'cloud-box', at: AT, code: 'active', step: 'gone', why: 'x', turnedOff: false } }), names).standby?.help)
      .toBe('Last asked at 9:41 PM: when it last checked, cloud-box found your main Walnut gone and may take over.');
  });

  it('a takeover already under way is said apart: turning it off does not stop it', () => {
    const t = takeoverRow(facts({ section: OFF_HERE, takeoverOff: { confirmed: false, host: 'cloud-box', at: AT, code: 'active', step: 'started', why: 'x', turnedOff: true } }), names);
    expect([t.word, t.tone, t.help, t.standby?.word, t.standby?.tone]).toEqual(['Takeover started', 'error', 'Turned off here, but cloud-box had started a takeover: turning it off does not stop one already under way.', 'Taking over', 'error']);
  });

  it('turned off here and confirmed: off, with when the standby read it', () => {
    const t = takeoverRow(facts({ section: OFF_HERE, takeoverOff: { confirmed: true, host: 'cloud-box', at: AT, readBack: '2026-12-02T05:40:30.000Z', turnedOff: true } }), names);
    expect(t).toEqual({ on: false, word: 'Off', tone: 'ok', help: "Off. cloud-box confirmed at 9:40 PM that it won't take over automatically. Only config.yaml turns it on again." });
  });

  it('a press\'s own answer stands in while the page could not read its facts again, never over newer facts', () => {
    // Answered after the page's facts were read (both by the server's clock).
    const r = { confirmed: false as const, host: 'cloud-box', at: AT + 1, code: 'not-yet', why: 'x', turnedOff: true };
    expect(takeoverRow(withTurnOff(facts({ section: ON }), r), names).word).toBe('Still active');
    expect(withTurnOff(facts({ section: ON }), null).section?.takeover).toEqual({ afterS: 600, maxBehindS: 300 });
    const newer = facts({ section: OFF_HERE, takeoverOff: { confirmed: true, host: 'cloud-box', at: AT + 2, readBack: '2026-12-02T05:41:00.000Z', turnedOff: false } });
    expect(takeoverRow(withTurnOff(newer, r), names).word).toBe('Off');
    // Facts read later than the answer win, even with no turn-off in them: the takeover turned on again by hand.
    const onAgain = facts({ section: ON, at: AT + 5, takeoverOff: null });
    expect(takeoverRow(withTurnOff(onAgain, { confirmed: true, host: 'cloud-box', at: AT + 1, readBack: '2026-12-02T05:41:00.000Z', turnedOff: true }), names).word).toBe('On');
  });

  it('an older main Walnut (no takeoverOff) says the turn-off only in a refused stop: read as not confirmed', () => {
    const stop = { stopped: false as const, host: 'cloud-box', at: AT, code: 'no-note', why: 'x', takeoverTurnedOff: true };
    expect(lastTurnOff(facts({ section: OFF_HERE, standbyStop: stop }))).toEqual({ confirmed: false, host: 'cloud-box', at: AT, code: 'no-note', why: 'x', turnedOff: true });
    expect(takeoverRow(facts({ section: OFF_HERE, standbyStop: stop }), names).word).toBe('Still active');
    // A refused stop that turned nothing off, a stop that went through, and a server that says takeoverOff: as they say.
    expect(lastTurnOff(facts({ standbyStop: { ...stop, takeoverTurnedOff: false } }))).toBeNull();
    expect(lastTurnOff(facts({ standbyStop: { stopped: true, host: 'cloud-box', at: AT, readBack: null } }))).toBeNull();
    expect(lastTurnOff(facts({ standbyStop: stop, takeoverOff: null }))).toBeNull();
  });

  it('a read back of another standby, or one turned on again in config.yaml since: the row says its own state', () => {
    const other = { confirmed: false as const, host: 'spare-box', at: AT, code: 'no-note', why: 'x', turnedOff: true };
    expect(takeoverRow(facts({ section: OFF_HERE, takeoverOff: other }), names).word).toBe('Not available');
    expect(takeoverRow(facts({ section: ON, takeoverOff: { ...other, host: 'cloud-box' } }), names).word).toBe('On');
  });
});

describe('the rules and the summary', () => {
  it('when it would act, what ends the permission (quitting and shutting down too)', () => {
    expect(WHEN_IT_ACTS).toBe('All three: most witnesses agree the permission ran out, for the whole wait, and the copy is fresh enough.');
    expect(whatEndsPermission(names)).toBe('A crash, a lost network, a long sleep, and also quitting Walnut or shutting this Mac down.');
  });

  it('More settings\' summary: as before with the experiment off, Main Walnut first with it on', () => {
    expect(moreSummary({ main: false, relay: true })).toBe('Relay and secrets. A host\'s own settings are in its Details.');
    expect(moreSummary({ main: false, relay: false })).toBe('Secrets. A host\'s own settings are in its Details.');
    expect(moreSummary({ main: true, relay: true })).toBe('Main Walnut, relay and secrets. A host\'s own settings are in its Details.');
    expect(moreSummary({ main: true, relay: false })).toBe('Main Walnut and secrets. A host\'s own settings are in its Details.');
  });
});

describe('the takeover\'s wait and copy limit while it is on', () => {
  // The design's section 10: what is saved, and what the standby still uses until its next verified copy.
  const n: Names = { local: 'This Mac', localWords: 'this Mac', host: (a) => (a === 'cloud-box' ? 'Cloud box' : a) };
  const on = (inUse: unknown, over: Partial<LeaderHostsFacts> = {}): LeaderHostsFacts => ({
    on: true, canAct: true, at: 1,
    section: { ok: true, relayCommit: false, takeover: { afterS: 1_800, maxBehindS: 300 }, takeoverInUse: inUse as never },
    standby: { host: 'cloud-box', dir: '/srv/standby', behindS: 12 }, ...over,
  });

  it('off: no rows', () => {
    expect(takeoverLimitRows({ on: true, section: { ok: true, relayCommit: false, takeover: null } }, n)).toBeNull();
  });

  it('saved and taken by the copy', () => {
    const rows = takeoverLimitRows(on({ standby: { afterS: 1_800, maxBehindS: 300 }, savedAt: null }), n)!;
    expect(rows.map((r) => [r.label, r.help, r.inUse, r.value])).toEqual([
      ['Wait before takeover', 'Saved and in use on Cloud box: 30 min.', null, 1_800],
      ['Copy behind by at most', 'Saved and in use on Cloud box: 5 min.', null, 300],
    ]);
    expect(rows[0]!.choices).toEqual([300, 600, 1_800]);
    expect(rows[1]!.choices).toEqual([60, 300, 900]);
  });

  it('a save the copy has not taken: both values, with "Uses" while they differ', () => {
    const rows = takeoverLimitRows(on({ standby: { afterS: 600, maxBehindS: 300 }, savedAt: 5 }), n)!;
    expect(rows.map((r) => [r.help, r.inUse])).toEqual([
      ['Saved: 30 min. Cloud box still uses 10 min until its next verified copy.', 600],
      ['Saved and in use on Cloud box: 5 min.', null],
    ]);
  });

  it('not known (changed by hand since the copy\'s batch, or no batch yet), an older server, a copy in a folder here', () => {
    // Nothing is claimed of the copy, unless a save of the page is still to be taken.
    expect(takeoverLimitRows(on({ standby: null, savedAt: null }), n)![0]!.help).toBe('Saved: 30 min.');
    expect(takeoverLimitRows(on({ standby: null, savedAt: 5 }), n)![0]!.help).toBe('Saved: 30 min. Cloud box takes it from its next verified copy.');
    expect(takeoverLimitRows(on(undefined), n)![0]!.help).toBe('Saved: 30 min.');
    expect(takeoverLimitRows(on(null, { standby: { host: null, dir: '/srv/standby', behindS: 1 } }), n)![1]!.help).toBe('Saved: 5 min.');
  });

  it('the page offers exactly the choices the server takes (a drift would be answered 400)', () => {
    expect([...TAKEOVER_AFTER_CHOICES_S]).toEqual([...server.TAKEOVER_AFTER_CHOICES_S]);
    expect([...TAKEOVER_MAX_BEHIND_CHOICES_S]).toEqual([...server.TAKEOVER_MAX_BEHIND_CHOICES_S]);
  });

  it('a value set by hand off the choices says its minutes', () => {
    expect(minutesText(420)).toBe('7 min');
    expect(minutesText(90)).toBe('1.5 min');
  });
});
