/**
 * Two timelines the watch guard must handle, run on a fake clock with invented times and names: a
 * trigger that stops, and an early reminder that never goes out. Each checks who is told, and when.
 */
import { describe, expect, it } from 'vitest';
import { noteTold } from '../../../src/core/watch-guard/ledger.js';
import { parseCheckStdout } from '../../../src/providers/trigger-check-core.js';
import type { AskedSignIn } from '../../../src/core/watch-guard/due.js';
import { trigger, world } from './fixtures.js';

const at = (iso: string): number => Date.parse(iso);

describe('a trigger that stopped and stays stopped for 60 hours', () => {
  const STOPPED = at('2026-12-20T12:36:00.000Z');
  const stopped = () => trigger('seed-watch', { enabled: false, state: { consecutiveErrors: 5, lastCheck: { atMs: STOPPED, outcome: 'error', error: 'timed out after 90s' } as never } });

  // The owner heard it that second and only acknowledged it.
  const toldOwner = (w: ReturnType<typeof world>): void => {
    noteTold(w.ledger!, { to: 'owner', key: 'trigger-stopped:seed-watch', kind: 'trigger-stopped', sinceMs: STOPPED }, { to: 'owner', taskId: 'owner', atMs: STOPPED + 62 }, STOPPED + 62);
  };

  it('the task above hears two hours later, once, and nobody hears it again for the 60 hours', async () => {
    const w = world(at('2026-12-20T12:40:00Z'), { jobs: [stopped()] });
    toldOwner(w);
    await w.runTo(at('2026-12-23T00:40:00Z'));
    expect(w.sent.map((s) => [s.at, s.to])).toEqual([['2026-12-20T14:40:00.000Z', 'lead']]);
    expect(w.sent[0]!.text).toContain('timed out after 90s');
    expect(w.sent[0]!.text).toContain('heard this at 2026-12-20T12:36:00.062Z and nothing changed since');
  });

  it('an owner that repairs it in the two hours is the end of it', async () => {
    const w = world(at('2026-12-20T12:40:00Z'), { jobs: [stopped()] });
    toldOwner(w);
    await w.runTo(at('2026-12-20T13:30:00Z'));
    w.jobs = [trigger('seed-watch')];
    await w.runTo(at('2026-12-21T12:40:00Z'));
    expect(w.sent).toEqual([]);
  });

  it('an owner that is closed or cannot run is passed over at the first pass', async () => {
    const w = world(at('2026-12-20T12:40:00Z'), { jobs: [stopped()] });
    w.dead.add('owner');
    w.sleeping.add('lead');
    await w.runTo(at('2026-12-21T12:40:00Z'));
    // Ten minutes for the place it happened to say it told someone, then the first task above that reads: a live one first.
    expect(w.sent.map((s) => [s.at, s.to])).toEqual([['2026-12-20T12:50:00.000Z', 'main']]);
  });
});

describe('an early reminder that never goes out', () => {
  const EXPIRES = '2026-12-22T19:14:00.000Z';
  // What the check prints on every quiet run: what it must say, by when, about which sign-in.
  const line = JSON.stringify({ fire: false, due: [{ id: 'box-one-login', at: '2026-12-22T17:44:00Z', what: 'the SSH sign-in of box-one runs out at 19:14Z', sign_in: { host: 'box-one', expires: EXPIRES } }] });
  const parsed = parseCheckStdout(line);
  if (!parsed.ok) throw new Error(parsed.error);
  const watching = () => trigger('login-watch', { state: { due: parsed.output.due } });
  // A letter that must not count as the reminder: it names the same host, but a different sign-in whose expiry is already past.
  const otherAsk: AskedSignIn = { credentialAsk: { host: 'box-two', kind: 'other', also: [{ host: 'box-one', kind: 'login-cookie', expiresAt: at('2026-12-22T07:12:00Z'), folded: [{ kind: 'ssh-certificate' }] }] } as never };

  it('its owner hears by 17:55Z and the task above by 18:25Z, before the sign-in runs out', async () => {
    const w = world(at('2026-12-22T16:30:00Z'), { jobs: [watching()], reads: { letters: async () => [otherAsk] } });
    await w.runTo(at('2026-12-22T19:10:00Z'));
    expect(w.sent.map((s) => [s.at, s.to])).toEqual([['2026-12-22T17:55:00.000Z', 'owner'], ['2026-12-22T18:25:00.000Z', 'lead']]);
    expect(w.sent[0]!.text).toContain("no letter to the user asked for box-one's sign-in that runs out at 2026-12-22T19:14:00.000Z");
  });

  it('a letter that asks for this very sign-in, in time, is the reminder: nobody is told', async () => {
    const asked: AskedSignIn = { credentialAsk: { host: 'box-one', kind: 'ssh-certificate', expiresAt: at(EXPIRES) - 60_000 } as never };
    const w = world(at('2026-12-22T16:30:00Z'), { jobs: [watching()], reads: { letters: async () => [otherAsk, asked] } });
    await w.runTo(at('2026-12-22T19:10:00Z'));
    expect(w.sent).toEqual([]);
  });

  it('a check with no sign_in is judged by its own fires', async () => {
    const job = trigger('plain', { state: { due: [{ id: 'talk', atMs: at('2026-12-22T17:00:00Z'), what: 'the talk starts' }], dueFired: { talk: at('2026-12-22T17:01:00Z') } } });
    const w = world(at('2026-12-22T16:30:00Z'), { jobs: [job] });
    await w.runTo(at('2026-12-22T18:00:00Z'));
    expect(w.sent).toEqual([]);
    job.state.dueFired = {};
    await w.pass();
    expect(w.sent.map((s) => s.to)).toEqual(['owner']);
  });
});
