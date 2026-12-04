/**
 * Remote Hosts > More settings > Main Walnut at a machine that does not lead (after a switch, the old leader's window
 * acts through the main Walnut's console): the two rows that say what this window may do
 * (web/src/components/settings/sections/leader/main-walnut-model.ts windowActsRows), each from the facts the rest of
 * the page reads. The window that may start a switch, the one that may only check, the one that can do neither now, a
 * switch under way, and none at all at the main Walnut's own window, on a phone, while it is away or with the experiment
 * off. Host names are neutral stand-ins (cloud-box, home-mac).
 */
import { describe, expect, it } from 'vitest';
import type { LeaderHostsFacts, WindowSwitch } from '../../web/src/api/leader-hosts';
import type { Names } from '../../web/src/components/settings/sections/leader/leader-hosts-model';
import { takeoverRow, windowActsRows } from '../../web/src/components/settings/sections/leader/main-walnut-model';
import { switchEnded, switchView } from '../../web/src/components/settings/sections/leader/switch-model';

const AT = Date.parse('2026-12-02T05:41:00.000Z');
const LABELS: Record<string, string> = { 'cloud-box': 'Cloud box', 'home-mac': 'Home Mac' };
// At the old leader's window the main Walnut's machine is named by its own host row (leader-hosts-model.ts elsewhereName).
const n: Names = { local: 'Cloud box', localWords: 'Cloud box', host: (a) => LABELS[a] ?? a };

/** cloud-box leads after a switch from home-mac; the person sits at home-mac, whose window acts through the console. */
function after(over: Partial<LeaderHostsFacts> = {}, here: Partial<NonNullable<LeaderHostsFacts['here']>> = {}): LeaderHostsFacts {
  return {
    on: true, canAct: true, at: AT,
    section: { ok: true, relayCommit: false, takeover: null, takeoverRefusal: 'one-way' },
    here: { machine: 'm-b', name: 'ip-10-0-0-7', host: 'cloud-box', atCaller: false, leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 }, ...here },
    standby: { host: 'home-mac', dir: '/a/standby', behindS: 20 },
    hosts: { 'home-mac': { machine: 'm-a', role: 'standby', switchTarget: true } },
    check: null, switch: null, switchOffer: null, switchResume: null,
    ...over,
  };
}
const TAKEOVER_ON = { ok: true, relayCommit: false, takeover: { afterS: 600, maxBehindS: 300 }, takeoverRefusal: null } as const;
const readyCheck = { id: 'c1', host: 'home-mac', machine: 'm-a', startedAt: AT - 30_000, finishedAt: AT - 20_000, rows: [], verdict: 'ready' as const };
const words = (f: LeaderHostsFacts) => windowActsRows(f, n)?.map((r) => [r.label, r.help, r.value]) ?? null;
const switchRow = (f: LeaderHostsFacts) => windowActsRows(f, n)?.find((r) => r.key === 'switch') ?? null;
const takeoverActs = (f: LeaderHostsFacts) => windowActsRows(f, n)?.find((r) => r.key === 'takeover') ?? null;

describe('what this window may do, at a machine that does not lead', () => {
  it('may act and start: the takeover changed here (never turned on), a switch started and cancelled here', () => {
    const f = after({ section: TAKEOVER_ON, check: readyCheck, switchOffer: { host: 'home-mac', refusal: null } });
    // The same fact the takeover row draws its switch from.
    expect(takeoverRow(f, n).canTurnOff).toBe(true);
    expect(words(f)).toEqual([
      ['Automatic takeover settings', 'This window can change them now, except turning the takeover on. A phone only reads them.', 'Here'],
      ['Start, resume or cancel a switch', 'This window starts a switch, then resumes it or requests cancellation while those are safe.', 'Start, cancel here'],
    ]);
  });

  it('may only check: no fresh ready check with the gate open, so only the check from the standby row', () => {
    const check = ['Start, resume or cancel a switch', 'This window can check readiness; a ready check offers the switch.', 'Check here'];
    expect(words(after())).toEqual([
      ['Automatic takeover settings', 'This window reads them: it cannot turn the takeover on now.', 'Read only'],
      check,
    ]);
    // A one-way check (no way back), a ready one the server's gate refuses (older than 10 minutes), one still running.
    expect(switchRow(after({ check: { ...readyCheck, verdict: 'one-way' }, switchOffer: { host: 'home-mac', refusal: null } }))).toMatchObject({ value: 'Check here' });
    expect(switchRow(after({ check: readyCheck, switchOffer: { host: 'home-mac', refusal: { code: 'stale', why: 'the check is older than 10 minutes' } } }))).toMatchObject({ value: 'Check here' });
    expect(switchRow(after({ check: { ...readyCheck, finishedAt: undefined }, switchOffer: { host: 'home-mac', refusal: null } }))).toMatchObject({ value: 'Check here' });
    // Turned off here: from then on it only reads them, whatever the standby confirmed.
    const turnedOff = after({ takeoverOff: { confirmed: false, host: 'home-mac', at: AT, code: 'no-note', why: 'no note yet', turnedOff: true } });
    expect(takeoverActs(turnedOff)).toMatchObject({ value: 'Read only', help: 'This window reads them: it cannot turn the takeover on now.' });
  });

  it('cannot act now: the main Walnut does not hold the permission, the host is no switch target, or there is no standby', () => {
    const lost = after({ section: TAKEOVER_ON }, { leads: false, permit: { state: 'lost', mayAct: false, remainingMs: 0 } });
    expect(words(lost)).toEqual([
      ['Automatic takeover settings', 'This window reads them: it cannot change them now.', 'Read only'],
      ['Start, resume or cancel a switch', 'Cloud box does not hold the write permission now.', 'Not now'],
    ]);
    // The standby row's menu item is disabled: its reason, as the menu says it.
    const notTarget = after({ hosts: { 'home-mac': { machine: 'm-a', role: 'standby', switchTarget: false } } });
    expect(switchRow(notTarget)).toEqual({ key: 'switch', label: 'Start, resume or cancel a switch', value: 'Not now', help: 'Home Mac is not one of the machines the leader switch moves between.' });
    expect(switchRow(after({ standby: null }))?.help).toBe('There is no standby copy to move to yet.');
  });

  it('a switch under way: the row names the keys its own view draws, never one it lacks', () => {
    const sw: WindowSwitch = {
      id: 's1', to: 'm-a', host: 'home-mac', step: 'handover', running: true, cancellable: true, committed: false, cancelAsked: false,
      startedAt: new Date(AT - 10_000).toISOString(), startedBy: { machine: 'm-a', via: 'window' }, rollbackWhy: null, refused: null,
      last: { step: 'handover', at: new Date(AT - 5_000).toISOString() },
    };
    const open = { host: 'home-mac', refusal: null };
    const closed = { host: 'home-mac', refusal: { code: 'stale', why: 'the check is older than 10 minutes' } };
    const states: Array<[string, LeaderHostsFacts]> = [
      ['running, cancellable', after({ switch: sw })],
      ['running past the handover', after({ switch: { ...sw, step: 'wait-target', cancellable: false, committed: true } })],
      ['stopped, gate open, cancellable', after({ switch: { ...sw, running: false }, switchResume: open })],
      ['stopped, gate open, no cancel', after({ switch: { ...sw, running: false, cancellable: false }, switchResume: open })],
      ['stopped, gate closed', after({ switch: { ...sw, running: false }, switchResume: closed })],
      ['stopped after the commit', after({ switch: { ...sw, step: 'wait-target', running: false, cancellable: false, committed: true } })],
    ];
    for (const [name, f] of states) {
      const v = switchView(f, n)!;
      const r = switchRow(f)!;
      // The row's word says exactly the keys SwitchPanel.tsx draws from the same view.
      expect(/Resume/.test(r.value), name).toBe(v.resume === 'recheck');
      expect(/Finish/.test(r.value), name).toBe(v.finish);
      expect(/[Cc]ancel/.test(r.value), name).toBe(v.cancel === 'offer');
      expect(/Start|Check/.test(r.value), name).toBe(false);
      expect(r.help.length, r.help).toBeLessThanOrEqual(120);
    }
    expect(switchRow(states[0][1])).toMatchObject({ value: 'Cancel here', help: 'This window requests cancellation while the handover runs.' });
    expect(switchRow(states[1][1])).toMatchObject({ value: 'Follow here', help: 'This window follows the switch under Home Mac\'s row.' });
    expect(switchRow(states[2][1])).toMatchObject({ value: 'Resume, cancel here', help: 'This window rechecks and resumes the stopped switch, or requests cancellation.' });
    expect(switchRow(states[4][1])?.help).toMatch(/^The stopped switch goes on by a command on Cloud box\./);
  });

  it('a switch that ended falls back to what the window may start or check', () => {
    const ended: WindowSwitch = {
      id: 's2', to: 'm-a', host: 'home-mac', step: 'rolled-back', running: false, cancellable: false, committed: false, cancelAsked: false,
      // Ended a moment ago by the real clock: its view stays for an hour (switch-model.ts SHOW_ENDED_MS).
      startedAt: new Date(Date.now() - 60_000).toISOString(), startedBy: { machine: 'm-a', via: 'window' }, rollbackWhy: 'cancelled by hand', refused: null,
      last: { step: 'rolled-back', at: new Date(Date.now() - 30_000).toISOString() },
    };
    const f = after({ switch: ended });
    expect(switchEnded(switchView(f, n)!)).toBe(true);
    expect(switchRow(f)).toMatchObject({ value: 'Check here' });
    // A ready check of a host that is not the standby offers nothing from here.
    expect(switchRow(after({ check: { ...readyCheck, host: 'other-box' }, switchOffer: { host: 'home-mac', refusal: null } }))).toMatchObject({ value: 'Check here' });
  });

  it('a reason too long for one line points at the menu that says it', () => {
    const long = after({ section: { ok: false, relayCommit: false, takeover: null, takeoverRefusal: null, problem: 'x'.repeat(200) } as LeaderHostsFacts['section'] });
    const r = switchRow(long)!;
    expect(r).toMatchObject({ value: 'Not now', help: 'Not offered now: "Move main Walnut here..." in Home Mac\'s menu says why.' });
  });

  it('every help line is one short line (standard.md: at most 120 characters)', () => {
    const states = [
      after({ section: TAKEOVER_ON, check: readyCheck, switchOffer: { host: 'home-mac', refusal: null } }),
      after(),
      after({ section: TAKEOVER_ON }, { leads: false, permit: { state: 'lost', mayAct: false, remainingMs: 0 } }),
    ];
    for (const f of states) for (const r of windowActsRows(f, n)!) expect(r.help.length, r.help).toBeLessThanOrEqual(120);
  });

  it('no rows at the main Walnut\'s own window, on a window that acts on nothing (a phone), away, on an older server, or off', () => {
    expect(windowActsRows(after({}, { atCaller: true }), n)).toBeNull();
    // An older server says no atCaller: the window as it was.
    expect(windowActsRows(after({}, { atCaller: undefined }), n)).toBeNull();
    expect(windowActsRows(after({ canAct: false }), n)).toBeNull();
    expect(windowActsRows(after({ away: { readAt: AT, keeps: true, watch: null, stale: false } }), n)).toBeNull();
    expect(windowActsRows({ on: false }, n)).toBeNull();
  });
});
