/**
 * After a leader switch the person may sit at the old leader (its window reaches the new one through its console,
 * docs/reference/leader-switch-console.md): the page names the main Walnut's machine by its own host row
 * (leader-hosts-model.ts elsewhereName), the old leader's row promises no copy while it is not connected (rowBits,
 * hostsLine), and the "Your Walnut runs on" line names the main Walnut and the copy going back (strip-leader.ts,
 * cloud/walnut-servers.ts). Host names are neutral stand-ins (cloud-box, home-mac).
 */
import { describe, expect, it } from 'vitest';
import type { LeaderHostsFacts } from '../../web/src/api/leader-hosts';
import { elsewhereName, hostsLine, rowBits, type Names } from '../../web/src/components/settings/sections/leader/leader-hosts-model';
import { stripLeader } from '../../web/src/components/settings/sections/leader/strip-leader';
import { walnutServerRows } from '../../web/src/components/settings/sections/cloud/walnut-servers';
import type { HostServerEntry } from '../../web/src/components/settings/sections/host-servers-status';
import { CopyStateKeeper } from '../../src/core/standby/copy-state';
import { behindSeconds } from '../../src/core/leader/switch/hosts-view';

const AT = Date.parse('2026-12-02T05:41:00.000Z');
const LABELS = { 'cloud-box': 'Cloud box', 'home-mac': 'Home Mac' };

/** What the runner's keeper says, as GET /api/leader-hosts sends it (routes/leader-hosts.ts: the copy state and behindS). */
type Progress = { stagedBytes: number; sentBytes: number };
function standby(steps: (k: CopyStateKeeper, sent: (p: Progress) => void) => void): NonNullable<LeaderHostsFacts['standby']> {
  let progress: Progress | null = null;
  const k = new CopyStateKeeper('home-mac', '/a/standby', () => progress);
  steps(k, (p) => { progress = p; });
  const copy = k.read();
  return { ...copy, behindS: behindSeconds(copy, AT) } as NonNullable<LeaderHostsFacts['standby']>;
}
/** A batch that ended with the host out of reach (runner.ts: the link never opened in its 2 min wait). */
const NOT_CONNECTED = 'Error: home-mac is not connected';
const outOfReach = (k: CopyStateKeeper) => { k.started(AT - 120_000); k.ended({ landed: false, reason: NOT_CONNECTED, unreachable: true }, AT - 1_000); };

/** cloud-box leads after a switch from home-mac; the standby copy goes back to home-mac, not connected yet. */
function after(over: Partial<LeaderHostsFacts> = {}, here: Partial<NonNullable<LeaderHostsFacts['here']>> = {}): LeaderHostsFacts {
  return {
    on: true, canAct: true, at: AT,
    section: { ok: true, relayCommit: false, takeover: null },
    here: { machine: 'm-b', name: 'ip-10-0-0-7', host: 'cloud-box', atCaller: false, leads: true, permit: { state: 'leading', mayAct: true, remainingMs: 55_000 }, ...here },
    standby: standby(outOfReach),
    hosts: { 'home-mac': { machine: 'm-a', role: 'standby', switchTarget: true } },
    check: null,
    ...over,
  };
}

describe('the main Walnut named where the person sits', () => {
  it('at the old leader\'s window: by the main Walnut\'s own host row, else its host name', () => {
    expect(elsewhereName(after(), LABELS)).toBe('Cloud box');
    expect(elsewhereName(after({}, { host: null }), LABELS)).toBe('ip-10-0-0-7');
    expect(elsewhereName(after({}, { host: 'gone-row' }), LABELS)).toBe('gone-row');
  });

  it('at its own machine: nobody else\'s name (the row stays "This Mac"); an older server: canAct says it', () => {
    expect(elsewhereName(after({}, { atCaller: true }), LABELS)).toBeNull();
    expect(elsewhereName(after({ canAct: true }, { atCaller: undefined }), LABELS)).toBeNull();
    expect(elsewhereName(after({ canAct: false }, { atCaller: undefined, host: undefined }), LABELS)).toBe('ip-10-0-0-7');
    expect(elsewhereName({ on: false }, LABELS)).toBeNull();
  });
});

describe('the old leader\'s row before it dials in', () => {
  const n: Names = { local: 'Cloud box', localWords: 'Cloud box', host: (a) => LABELS[a as keyof typeof LABELS] ?? a };

  const home = { alias: 'home-mac', local: false };
  const waiting = { word: 'Not connected', tone: 'warn', text: 'Your main Walnut runs on Cloud box. No copy goes to Home Mac until it connects.', help: 'Home Mac is not connected.' };

  it('no standby tag and no copy promise while it is not connected and holds nothing, the reason in the help', () => {
    expect(rowBits(after(), home, n)).toMatchObject({ tag: null, state: 'no copy goes there until it connects' });
    expect(hostsLine(after(), n)).toEqual(waiting);
    // The next batch, waiting for the link, has sent nothing: still not connected (no "Sending ... starting").
    const retrying = after({ standby: standby((k) => { outOfReach(k); k.started(AT); }) });
    expect(retrying.standby?.underWay).toBeTruthy();
    expect(rowBits(retrying, home, n)).toMatchObject({ tag: null, state: 'no copy goes there until it connects' });
    expect(hostsLine(retrying, n)).toEqual(waiting);
  });

  it('before a switch too, at the leader\'s own window: a standby host out of reach is not connected, with its reason', () => {
    const own = after({}, { atCaller: true, host: null });
    expect(hostsLine(own, { ...n, local: 'This Mac', localWords: 'this Mac' })).toMatchObject({ word: 'Not connected', tone: 'warn', help: 'Home Mac is not connected.' });
  });

  it('a phone after a switch: the help names the main Walnut\'s machine by its own host row, never its host name', () => {
    const phone = after({ canAct: false, standby: standby((k, sent) => { k.started(AT); sent({ stagedBytes: 1e9, sentBytes: 5e8 }); }) });
    const named: Names = { local: elsewhereName(phone, LABELS)!, localWords: elsewhereName(phone, LABELS)!, host: n.host };
    expect(hostsLine(phone, named)?.help).toBe('Your main Walnut is the leader. To move it, open Remote Hosts in Walnut on Cloud box.');
  });

  it('a reason names the host by its row, and keeps a host name that only starts with its key', () => {
    const f = after({ standby: standby((k) => { k.started(AT - 5_000); k.ended({ landed: false, reason: 'Error: home-mac did not answer at home-mac.example.net' }, AT - 1_000); }) });
    expect(hostsLine(f, n)?.help).toBe('Home Mac did not answer at home-mac.example.net.');
  });

  it('a batch that failed with the host answering says Copy stopped, tagged, with its reason', () => {
    const failed = after({ standby: standby((k) => { k.started(AT - 5_000); k.ended({ landed: false, reason: 'the copy was refused: no space left' }, AT - 1_000); }) });
    expect(failed.standby?.unreachable).toBe(false);
    expect(rowBits(failed, home, n)).toMatchObject({ tag: 'standby', state: 'first copy stopped' });
    expect(hostsLine(failed, n)).toMatchObject({ word: 'Copy stopped', tone: 'error', help: 'The copy was refused: no space left.' });
  });

  it('a first batch that started and has not reached the host yet: starting, never sending', () => {
    const started = after({ standby: standby((k) => { k.started(AT); }) });
    expect(rowBits(started, home, n)).toMatchObject({ tag: 'standby', state: 'starting the first copy' });
    expect(hostsLine(started, n)).toMatchObject({ word: 'Starting', text: 'Starting the first copy to Home Mac: nothing has reached it yet.' });
  });

  it('once connected: the copy as it is (sending, then held)', () => {
    // The host answered: the batch under way sends its chunks (the out of reach of the last batch is not cleared yet).
    const sending = after({ standby: standby((k, sent) => { outOfReach(k); k.started(AT); sent({ stagedBytes: 7e9, sentBytes: 6.4 * 1024 ** 3 }); }) });
    expect(sending.standby?.unreachable).toBe(true);
    expect(rowBits(sending, home, n)).toMatchObject({ tag: 'standby', state: 'sending the first copy' });
    expect(hostsLine(sending, n)).toMatchObject({ word: 'Sending', text: 'Sending the first copy to Home Mac: 6.4 GB sent so far.' });
    const takenAt = new Date(AT - 40_000).toISOString();
    const held = after({ standby: standby((k) => { k.started(AT - 60_000); k.ended({ landed: true, held: { batch: 3, takenAt } }, AT - 30_000); k.started(AT - 10_000); k.ended({ landed: false, reason: NOT_CONNECTED, unreachable: true, held: { batch: 3, takenAt } }, AT); }) });
    // A copy there already, the host out of reach for now: the copy is still true to say.
    expect(rowBits(held, home, n)).toMatchObject({ tag: 'standby', state: 'standby copy 40 s behind' });
  });
});

describe('"Your Walnut runs on" after a switch', () => {
  const expose = { enabled: false, provider: null, options: {} };
  const homeMac: HostServerEntry = { hostKey: 'home-mac', label: 'Home Mac', settings: { enabled: true, expose }, view: { hostKey: 'home-mac', enabled: true, phase: 'running', since: 1, server: { route: { kind: 'leader' } } } } as HostServerEntry;

  it('the main Walnut by its machine, a link to its row; the old leader "copying" while the copy goes to it', () => {
    const sending = after({ standby: standby((k, sent) => { k.started(AT); sent({ stagedBytes: 1e9, sentBytes: 5e8 }); }) });
    const leader = stripLeader(sending, { 'cloud-box': 'Cloud box' });
    expect(leader).toEqual({ name: 'Cloud box', self: 'cloud-box', standby: { host: 'home-mac', copying: true } });
    // The batches after the first copy (every few seconds) are no "copying".
    const takenAt = new Date(AT - 40_000).toISOString();
    const later = after({ standby: standby((k) => { k.started(AT - 60_000); k.ended({ landed: true, held: { batch: 3, takenAt } }, AT - 30_000); k.started(AT); }) });
    expect(stripLeader(later, {})?.standby).toEqual({ host: 'home-mac', copying: false });
    // cloud-box is also a host row of the old config, running a host server there: the main row is that machine, once.
    const cloudBox = { ...homeMac, hostKey: 'cloud-box', label: 'Cloud box', view: { ...homeMac.view!, hostKey: 'cloud-box', phase: 'stopped' } } as HostServerEntry;
    const rows = walnutServerRows({ companion: null, hosts: [cloudBox, homeMac], tunnelTitle: 'Tunnel', leader });
    expect(rows.map((r) => r.id)).toEqual(['this-mac', 'host:home-mac']);
    expect(rows[0]).toMatchObject({ id: 'this-mac', name: 'Cloud box', short: 'main', href: '#rh-host-__local__', line: 'The main Walnut: your tasks, notes and sessions live there.' });
    expect(rows.find((r) => r.id === 'host:home-mac')).toMatchObject({ name: 'Home Mac', short: 'copying' });
    // Both machine names are drawn as links to their rows (the app's link colour, WalnutServersStrip.tsx).
    expect(rows.map((r) => r.link)).toEqual([true, true]);
    // Not connected yet: the retry waiting for the link sends nothing, and is no "copying"; nor is a first batch that
    // only started (it is under way before it reaches the host).
    const waiting = after({ standby: standby((k) => { outOfReach(k); k.started(AT); }) });
    expect(stripLeader(waiting, {})?.standby).toEqual({ host: 'home-mac', copying: false });
    const justStarted = after({ standby: standby((k) => { k.started(AT); }) });
    expect(stripLeader(justStarted, {})?.standby).toEqual({ host: 'home-mac', copying: false });
    const noBytes = after({ standby: standby((k, sent) => { k.started(AT); sent({ stagedBytes: 0, sentBytes: 0 }); }) });
    expect(stripLeader(noBytes, {})?.standby?.copying).toBe(false);
    // cloud-box's own host server carrying the tunnel: its address is said on the main row, not lost with the fold.
    const carrying = { ...cloudBox, settings: { ...cloudBox.settings, carriesTunnel: true }, view: { ...cloudBox.view!, phase: 'running', server: { route: { kind: 'leader' }, expose: { state: 'connected', url: 'https://walnut.example.net' } } } } as HostServerEntry;
    const withTunnel = walnutServerRows({ companion: null, hosts: [carrying, homeMac], tunnelTitle: 'Tunnel', leader });
    expect(withTunnel.map((r) => r.id)).toEqual(['this-mac', 'host:home-mac']);
    expect(withTunnel[0]!.line).toMatch(/^The main Walnut: your tasks, notes and sessions live there\. Tunnel opens this Walnut at walnut\.example\.net/);
    // Its link goes to the main Walnut's row: its own host row, the tunnel's settings with it, is folded there.
    expect(withTunnel[0]!.href).toBe('#rh-host-__local__');
  });

  it('at the main Walnut\'s machine, the experiment off, or no answer: the line as it was', () => {
    const at = stripLeader(after({}, { atCaller: true }), {});
    const rows = walnutServerRows({ companion: null, hosts: [homeMac], tunnelTitle: 'Tunnel', leader: at });
    expect(rows[0]!.href).toBeUndefined();
    // At it, nothing is drawn as a link (the names keep their look).
    expect(rows.some((r) => r.link)).toBe(false);
    expect(rows[0]!.name).not.toBe('Cloud box');
    expect(rows.find((r) => r.id === 'host:home-mac')?.short).toBe('a copy');
    expect(rows[0]!.line).toBe('The main Walnut: your tasks, notes and sessions live here, and every other server keeps a copy.');
    expect(stripLeader({ on: false }, {})).toBeNull();
    expect(stripLeader(null, {})).toBeNull();
  });
});
