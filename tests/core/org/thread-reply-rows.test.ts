/**
 * Where the queue row of his reply on its way is (src/core/org/thread-reply-rows.ts), every branch of
 * the rule, and how the rows of a reply are taken back before it is sent again.
 *
 * 2026-11-29: one click on a card was queued for a session another host runs; the row waited on that
 * host for the end of a long turn, and the sweep read it as lost three times (after two restarts and
 * once the claim was 10 minutes old), so the task got his words four times.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-thread-reply-rows'));

const queue = vi.hoisted(() => ({ rows: new Map<string, { id: string; sessionId: string; status: string }>(), deleted: [] as string[] }));
vi.mock('../../../src/core/session-message-queue.js', () => ({
  findQueuedMessage: async (id: string) => queue.rows.get(id) ?? null,
  deleteMessage: async (_sid: string, id: string) => { queue.deleted.push(id); return queue.rows.delete(id); },
}));
const host = vi.hoisted(() => ({
  fn: null as null | ((sid: string, id: string) => Promise<boolean | null>), calls: [] as Array<[string, string]>,
  where: 'unknown' as 'queued' | 'went' | 'none' | 'unknown', asked: [] as Array<[string, string]>,
}));
vi.mock('../../../src/core/sessions/host-queue-rows.js', () => ({
  discardOnHost: async (sid: string, id: string) => { host.calls.push([sid, id]); return host.fn ? host.fn(sid, id) : null; },
  hostRowOf: async (sid: string, id: string) => { host.asked.push([sid, id]); return host.where; },
}));
const judged = vi.hoisted(() => new Map<string, string>());
vi.mock('../../../src/core/sessions/judge-of.js', () => ({ judgingHostOf: (sid: string) => judged.get(sid) ?? null }));

import {
  CLAIM_SETTLES_MS, HOST_CHECK_AFTER_MS, backToPending, needsHostCheck, placeByHostAnswer, trailSession, carries, ledgerDaysSince, ledgerTrailsOf, placeOfRow, placeUnplaced, rowsOf, sendsAgain, takeBackAllRows, trailFact, type RowFacts,
} from '../../../src/core/org/thread-reply-rows.js';
import { recordDelivery } from '../../../src/core/sessions/delivery-ledger.js';
import { normalizeThreads, type ThreadDelivery, type ThreadMessage } from '../../../src/core/org/threads-model.js';

const facts = (f: Partial<RowFacts>): RowFacts => ({ inQueueHere: false, wentOutAsLine: false, trail: null, earlierWent: false, mappedHere: false, claimAgeMs: 0, ...f });
const onHost = (state: NonNullable<RowFacts['trail']>['state'], current = true) => ({ trail: { state, onHost: true, current } });
const here = (state: NonNullable<RowFacts['trail']>['state']) => ({ trail: { state, onHost: false, current: true } });

beforeEach(() => {
  queue.rows.clear();
  queue.deleted.length = 0;
  host.fn = null;
  host.calls.length = 0;
  host.where = 'unknown';
  host.asked.length = 0;
  judged.clear();
});

describe('placeOfRow: where a claimed reply\'s row is', () => {
  it('in this server\'s queue: here, whatever the ledger says', () => {
    expect(placeOfRow(facts({ inQueueHere: true, ...onHost('removed') }))).toBe('here');
  });

  it('went out as a line here: delivered', () => {
    expect(placeOfRow(facts({ wentOutAsLine: true }))).toBe('delivered');
  });

  it('the ledger says written or read (on a host or here): delivered', () => {
    for (const s of ['written', 'read'] as const) {
      expect(placeOfRow(facts(onHost(s)))).toBe('delivered');
      expect(placeOfRow(facts(here(s)))).toBe('delivered');
    }
  });

  it('every state that says the reply is in the conversation never sends it again: a new state is placed here', () => {
    const inConversation: Record<NonNullable<RowFacts['trail']>['state'], boolean> = {
      read: true, turn_failed: true, written: true,
      queued: false, parked: false, held: false, carried: false, dropped: false, failed: false, cancelled: false, removed: false, sent: false,
    };
    for (const [s, went] of Object.entries(inConversation) as Array<[keyof typeof inConversation, boolean]>) {
      if (went) expect(sendsAgain(placeOfRow(facts({ ...here(s), claimAgeMs: 24 * 3600_000 }))), s).toBe(false);
    }
  });

  it('an earlier row of it went: delivered', () => {
    expect(placeOfRow(facts({ earlierWent: true, ...here('removed') }))).toBe('delivered');
  });

  it('queued or parked on a session another host holds: waits there, however old the claim, mapped or not (the report)', () => {
    for (const s of ['queued', 'parked'] as const) {
      expect(placeOfRow(facts({ ...onHost(s), claimAgeMs: 3 * 3600_000 }))).toBe('waits-on-host');
      expect(placeOfRow(facts({ ...onHost(s), mappedHere: true, claimAgeMs: 1_000 }))).toBe('waits-on-host');
    }
  });

  it('queued or parked on a host-held session that is no longer the owner\'s current one: moved, sent again (review M1)', () => {
    for (const s of ['queued', 'parked'] as const) {
      expect(placeOfRow(facts({ ...onHost(s, false), mappedHere: true, claimAgeMs: 1_000 }))).toBe('session-moved');
    }
    expect(sendsAgain('session-moved')).toBe(true);
    expect(sendsAgain('waits-on-host')).toBe(false);
  });

  it('a day on the host: the host is asked; went is delivered, none is lost, no answer still waits (review M1)', () => {
    expect(needsHostCheck(HOST_CHECK_AFTER_MS, HOST_CHECK_AFTER_MS)).toBe(true);
    expect(needsHostCheck(HOST_CHECK_AFTER_MS - 1, HOST_CHECK_AFTER_MS)).toBe(false);
    // The row moved on the host lately (put back in line): not yet.
    expect(needsHostCheck(2 * HOST_CHECK_AFTER_MS, 60_000)).toBe(false);
    expect(placeByHostAnswer('went')).toBe('delivered');
    expect(placeByHostAnswer('none')).toBe('lost');
    expect(placeByHostAnswer('queued')).toBe('waits-on-host');
    expect(placeByHostAnswer('unknown')).toBe('waits-on-host');
  });

  it('cancelled (a Stop handed it back to the composer): taken back, as the live event reads it', () => {
    expect(placeOfRow(facts(onHost('cancelled')))).toBe('taken-back');
    expect(placeOfRow(facts(here('cancelled')))).toBe('taken-back');
  });

  it('removed, failed or dropped: left unsent, sent again', () => {
    for (const s of ['removed', 'failed', 'dropped'] as const) {
      expect(placeOfRow(facts(onHost(s)))).toBe('left-unsent');
      expect(sendsAgain(placeOfRow(facts(here(s))))).toBe(true);
    }
  });

  it('no trail: a young claim mapped here waits for its delivered event; else lost (sent again)', () => {
    expect(placeOfRow(facts({ mappedHere: true, claimAgeMs: CLAIM_SETTLES_MS - 1 }))).toBe('settling');
    expect(placeOfRow(facts({ mappedHere: true, claimAgeMs: CLAIM_SETTLES_MS }))).toBe('lost');
    expect(placeOfRow(facts({ mappedHere: false, claimAgeMs: 1_000 }))).toBe('lost');
    expect(sendsAgain('settling')).toBe(false);
    expect(sendsAgain('lost')).toBe(true);
  });

  it('queued or parked on a session judged here but not in its queue: as no trail', () => {
    expect(placeOfRow(facts({ ...here('parked'), mappedHere: true, claimAgeMs: 1_000 }))).toBe('settling');
    expect(placeOfRow(facts({ ...here('queued'), claimAgeMs: CLAIM_SETTLES_MS + 1 }))).toBe('lost');
  });

  it('a trail that names no queue place (sent, held, carried): as no trail', () => {
    for (const s of ['sent', 'held', 'carried'] as const) expect(placeOfRow(facts({ ...onHost(s), claimAgeMs: CLAIM_SETTLES_MS + 1 }))).toBe('lost');
  });
});

describe('the rows a reply was sent under', () => {
  const claimed: ThreadDelivery = { state: 'claimed', at: '2026-11-29T10:00:00.000Z', via: 'lead', queued: 'qm-reply-b', earlierRows: ['qm-reply-a'], told: true, hostRow: true };

  it('rowsOf lists the earlier rows then the current one; carries covers each', () => {
    expect(rowsOf(claimed)).toEqual(['qm-reply-a', 'qm-reply-b']);
    expect(carries(claimed, 'qm-reply-a')).toBe(true);
    expect(carries(claimed, 'qm-reply-b')).toBe(true);
    expect(carries(claimed, 'qm-reply-c')).toBe(false);
    expect(rowsOf(undefined)).toEqual([]);
    // Data an older version wrote: only `queued`.
    expect(rowsOf({ state: 'claimed', at: claimed.at, queued: 'qm-reply-x' })).toEqual(['qm-reply-x']);
  });

  it('backToPending keeps every row it went under and only what a pending reply has', () => {
    expect(backToPending(claimed, '2026-11-29T11:00:00.000Z')).toEqual({ state: 'pending', at: '2026-11-29T11:00:00.000Z', via: 'lead', earlierRows: ['qm-reply-a', 'qm-reply-b'] });
    expect(backToPending({ state: 'claimed', at: claimed.at, by: 'agent' }, 'x')).toEqual({ state: 'pending', at: 'x', by: 'agent' });
    // A reply a stand-in wrote keeps which one through a send that failed: sent again, it is still that stand-in's (ThreadDelivery.standIn).
    expect(backToPending({ state: 'claimed', at: claimed.at, by: 'agent', standIn: 'test-run', queued: 'qm-reply-c' }, 'x'))
      .toEqual({ state: 'pending', at: 'x', by: 'agent', standIn: 'test-run', earlierRows: ['qm-reply-c'] });
    const many: ThreadDelivery = { state: 'claimed', at: 'x', queued: 'qm-last', earlierRows: Array.from({ length: 30 }, (_, i) => `qm-${i}`) };
    const kept = backToPending(many, 'y').earlierRows!;
    expect(kept).toHaveLength(20);
    expect(kept.at(-1)).toBe('qm-last');
  });

  it('a stored delivery keeps earlierRows; a malformed one reads as an older version wrote it', () => {
    const msg = (delivery: unknown) => ({ id: 'm1', at: '2026-11-29T10:00:00.000Z', text: 'Plant them', delivery });
    const read = (delivery: unknown) => normalizeThreads({ threads: [{ id: 't1', title: 'Beds', state: 'working', messages: [msg(delivery)] }] }, 'task-1').threads[0]!.messages[0]!.delivery;
    expect(read({ state: 'claimed', at: 'x', queued: 'qm-2', earlierRows: ['qm-1'] })?.earlierRows).toEqual(['qm-1']);
    expect(read({ state: 'claimed', at: 'x', queued: 'qm-2', earlierRows: 'qm-1' })).toEqual({ state: 'claimed', at: 'x', queued: 'qm-2' });
    expect(read({ state: 'claimed', at: 'x', queued: 'qm-2', earlierRows: [1] })).toEqual({ state: 'claimed', at: 'x', queued: 'qm-2' });
    expect(read({ state: 'claimed', at: 'x', queued: 'qm-2' })).toEqual({ state: 'claimed', at: 'x', queued: 'qm-2' });
  });
});

describe('the ledger, read only for the days a claim spans', () => {
  it('ledgerDaysSince counts UTC days from the claim to today, within the keep', () => {
    const now = Date.parse('2026-11-29T01:00:00.000Z');
    expect(ledgerDaysSince('2026-11-29T00:10:00.000Z', now, 14)).toBe(1);
    expect(ledgerDaysSince('2026-11-28T23:50:00.000Z', now, 14)).toBe(2);
    expect(ledgerDaysSince('2026-10-01T00:00:00.000Z', now, 14)).toBe(14);
    expect(ledgerDaysSince('not a date', now, 14)).toBe(14);
    expect(ledgerDaysSince('2026-11-30T00:00:00.000Z', now, 14)).toBe(1);
  });

  it('ledgerTrailsOf returns the trails of the rows asked for only, read on a host included', async () => {
    const at = new Date().toISOString();
    await recordDelivery({ step: 'queued', id: 'qm-reply-host', sessionId: 'sid-devbox', at });
    await recordDelivery({ step: 'parked', id: 'qm-reply-host', sessionId: 'sid-devbox', why: 'held for the end of the running turn', via: 'wait', at });
    await recordDelivery({ step: 'queued', id: 'qm-reply-went', sessionId: 'sid-devbox', at });
    await recordDelivery({ step: 'read', ids: ['qm-other', 'qm-reply-went'], sessionId: 'sid-devbox', at });
    await recordDelivery({ step: 'queued', id: 'qm-unasked', sessionId: 'sid-devbox', at });
    const trails = await ledgerTrailsOf(new Set(['qm-reply-host', 'qm-reply-went', 'qm-never']), at);
    expect([...trails.keys()].sort()).toEqual(['qm-reply-host', 'qm-reply-went']);
    expect(trails.get('qm-reply-host')).toMatchObject({ state: 'parked', sessionId: 'sid-devbox' });
    expect(trails.get('qm-reply-went')?.state).toBe('read');
    expect(await ledgerTrailsOf(new Set(), at)).toEqual(new Map());
  });

  const step = (sessionId?: string) => ({ at: '2026-11-29T10:00:00.000Z', step: 'queued' as const, id: 'q', ...(sessionId ? { sessionId } : {}) });

  it('trailSession: the session its last step names (a row moves with its session; review M1)', () => {
    expect(trailSession({ id: 'q', state: 'queued', sessionId: 'sid-old', steps: [step('sid-old'), step('sid-new'), step()] })).toBe('sid-new');
    expect(trailSession({ id: 'q', state: 'queued', steps: [step()] })).toBeUndefined();
    expect(trailSession(undefined)).toBeUndefined();
  });

  it('trailFact: onHost only for a session another host holds; current only for the owner\'s session (none known: current)', async () => {
    judged.set('sid-devbox', 'devbox');
    expect(await trailFact({ id: 'q', state: 'parked', sessionId: 'sid-devbox', steps: [step('sid-devbox')] }, 'sid-devbox')).toEqual({ state: 'parked', onHost: true, current: true });
    expect(await trailFact({ id: 'q', state: 'parked', sessionId: 'sid-devbox', steps: [step('sid-devbox')] }, 'sid-other')).toEqual({ state: 'parked', onHost: true, current: false });
    expect(await trailFact({ id: 'q', state: 'parked', sessionId: 'sid-devbox', steps: [step('sid-devbox')] })).toEqual({ state: 'parked', onHost: true, current: true });
    // The first step's session is not where the row is now.
    expect(await trailFact({ id: 'q', state: 'parked', sessionId: 'sid-devbox', steps: [step('sid-devbox'), step('sid-mac')] }, 'sid-devbox')).toEqual({ state: 'parked', onHost: false, current: false });
    expect(await trailFact({ id: 'q', state: 'parked', steps: [] })).toEqual({ state: 'parked', onHost: false, current: true });
    expect(await trailFact(undefined)).toBeNull();
  });

  it('ledgerTrailsOf reads appended lines on a later read, and the day before the claim', async () => {
    const at = new Date().toISOString();
    const yesterday = new Date(Date.now() - 24 * 3600_000).toISOString();
    await recordDelivery({ step: 'queued', id: 'qm-reply-late', sessionId: 'sid-devbox', at: yesterday });
    expect((await ledgerTrailsOf(new Set(['qm-reply-late']), at)).get('qm-reply-late')?.state).toBe('queued');
    await recordDelivery({ step: 'written', id: 'qm-reply-late', sessionId: 'sid-devbox', at });
    expect((await ledgerTrailsOf(new Set(['qm-reply-late']), at)).get('qm-reply-late')?.state).toBe('written');
  });
});

describe('before a reply is sent again, every row of it is taken back', () => {
  it('a row here is deleted; one not here is taken back on the host; every one is asked', async () => {
    queue.rows.set('qm-a', { id: 'qm-a', sessionId: 'sid-1', status: 'pending' });
    host.fn = async () => true;
    expect(await takeBackAllRows(['qm-a', 'qm-b'], () => 'sid-1')).toBe(true);
    expect(queue.deleted).toEqual(['qm-a']);
    expect(host.calls).toEqual([['sid-1', 'qm-b']]);
  });

  it('a host that cannot be asked: not sent now', async () => {
    host.fn = async () => { throw new Error('link down'); };
    expect(await takeBackAllRows(['qm-a'], () => 'sid-1')).toBe(false);
  });

  it('a row in its CLI\'s hands here: not sent now, and that row is left alone', async () => {
    queue.rows.set('qm-a', { id: 'qm-a', sessionId: 'sid-1', status: 'processing' });
    expect(await takeBackAllRows(['qm-a'], () => 'sid-1')).toBe(false);
    expect(queue.deleted).toEqual([]);
  });

  it('a host that has none, no host for the session, or no session: settled', async () => {
    host.fn = async () => false;
    expect(await takeBackAllRows(['qm-a'], () => 'sid-1')).toBe(true);
    host.fn = async () => null;
    expect(await takeBackAllRows(['qm-a'], () => 'sid-1')).toBe(true);
    expect(await takeBackAllRows(['qm-a'], () => undefined)).toBe(true);
  });
});

describe('placeUnplaced', () => {
  const reply = (d: Partial<ThreadDelivery>): ThreadMessage => ({ id: 'm1', at: 'x', text: 'Plant them', via: 'follow-up', delivery: { state: 'claimed', at: new Date(Date.now() - 20 * 60_000).toISOString(), ...d } } as ThreadMessage);
  const trail = (id: string, state: NonNullable<RowFacts['trail']>['state'], sessionId = 'sid-devbox', at = new Date().toISOString()) => [id, { id, state, sessionId, steps: [{ at, step: state as 'queued', id, sessionId }] }] as const;
  const dayAgo = () => new Date(Date.now() - HOST_CHECK_AFTER_MS - 60_000).toISOString();

  it('a row parked on the host: waits there, nothing asked or taken back', async () => {
    judged.set('sid-devbox', 'devbox');
    expect(await placeUnplaced(reply({ queued: 'qm-1' }), new Map([trail('qm-1', 'parked')]), false, async () => 'sid-devbox')).toEqual({ place: 'waits-on-host' });
    expect(host.calls).toEqual([]);
  });

  it('parked on a host session that is no longer the owner\'s: taken back on that old session first, then sent again', async () => {
    judged.set('sid-old', 'devbox');
    host.fn = async () => true;
    expect(await placeUnplaced(reply({ queued: 'qm-1' }), new Map([trail('qm-1', 'parked', 'sid-old')]), false, async () => 'sid-now')).toEqual({ place: 'session-moved', ready: true });
    expect(host.calls).toEqual([['sid-old', 'qm-1']]);
    // The old host cannot be asked: not sent.
    host.fn = async () => { throw new Error('link down'); };
    expect(await placeUnplaced(reply({ queued: 'qm-1' }), new Map([trail('qm-1', 'parked', 'sid-old')]), false, async () => 'sid-now')).toEqual({ place: 'session-moved', ready: false });
  });

  it('a day on the host: asked once where the row is, on the session it is in; the answer places it', async () => {
    judged.set('sid-devbox', 'devbox');
    const old = (d: Partial<ThreadDelivery>) => reply({ at: dayAgo(), ...d });
    const parked = () => new Map([trail('qm-1', 'parked', 'sid-devbox', dayAgo())]);
    host.where = 'queued';
    expect(await placeUnplaced(old({ queued: 'qm-1' }), parked(), false, async () => 'sid-devbox')).toEqual({ place: 'waits-on-host' });
    expect(host.asked).toEqual([['sid-devbox', 'qm-1']]);
    host.where = 'unknown';
    expect(await placeUnplaced(old({ queued: 'qm-1' }), parked(), false, async () => 'sid-devbox')).toEqual({ place: 'waits-on-host' });
    host.where = 'went';
    expect(await placeUnplaced(old({ queued: 'qm-1' }), parked(), false, async () => 'sid-devbox')).toEqual({ place: 'delivered', row: 'qm-1' });
    host.where = 'none';
    host.fn = async () => false;
    expect(await placeUnplaced(old({ queued: 'qm-1' }), parked(), false, async () => 'sid-devbox')).toEqual({ place: 'lost', ready: true });
    // Younger than a day: the host is not asked.
    host.asked.length = 0;
    expect(await placeUnplaced(reply({ queued: 'qm-1' }), new Map([trail('qm-1', 'parked')]), false, async () => 'sid-devbox')).toEqual({ place: 'waits-on-host' });
    expect(host.asked).toEqual([]);
  });

  // 2026-12-02: his own Delete of the row in the queue is his removal: never sent again behind his back.
  it('a row he deleted himself: taken back, never sent again; a row Walnut removed is sent again', async () => {
    const removedBy = (why: string) => new Map([['qm-1', { id: 'qm-1', state: 'removed' as const, sessionId: 'sid-1', steps: [{ at: new Date().toISOString(), step: 'removed' as const, id: 'qm-1', sessionId: 'sid-1', why }] }] as const]);
    expect(await placeUnplaced(reply({ queued: 'qm-1' }), removedBy('discarded by human from the console'), false, async () => 'sid-1')).toEqual({ place: 'taken-back' });
    expect(queue.deleted).toEqual([]);
    host.fn = async () => false;
    expect(await placeUnplaced(reply({ queued: 'qm-1' }), removedBy('discarded by task:t-other from the api'), false, async () => 'sid-1')).toEqual({ place: 'left-unsent', ready: true });
  });

  // Review 2026-12-02: a host row he deleted has two removed steps, the leader's (his) and the host's own, in either order.
  it('a host row he deleted: taken back whichever removed step was written last', async () => {
    const step = (why?: string, at = new Date().toISOString()) => ({ at, step: 'removed' as const, id: 'qm-1', sessionId: 'sid-1', ...(why ? { why } : {}) });
    const his = 'discarded by human from the api';
    for (const steps of [[step(his), step()], [step(), step(his)]]) {
      const trails = new Map([['qm-1', { id: 'qm-1', state: 'removed' as const, sessionId: 'sid-1', steps }]] as const);
      expect(await placeUnplaced(reply({ queued: 'qm-1' }), trails, false, async () => 'sid-1')).toEqual({ place: 'taken-back' });
    }
    expect(queue.deleted).toEqual([]);
  });

  it('delivered names the row that went: the current one, else the earlier one', async () => {
    expect(await placeUnplaced(reply({ queued: 'qm-2', earlierRows: ['qm-1'] }), new Map([trail('qm-1', 'removed'), trail('qm-2', 'written')]), false, async () => undefined)).toEqual({ place: 'delivered', row: 'qm-2' });
    expect(await placeUnplaced(reply({ queued: 'qm-2', earlierRows: ['qm-1'] }), new Map([trail('qm-1', 'read')]), false, async () => undefined)).toEqual({ place: 'delivered', row: 'qm-1' });
    // In the conversation, its turn failed: sent again it would be there twice.
    expect(await placeUnplaced(reply({ queued: 'qm-2', earlierRows: ['qm-1'] }), new Map([trail('qm-1', 'turn_failed'), trail('qm-2', 'removed')]), false, async () => undefined)).toEqual({ place: 'delivered', row: 'qm-1' });
  });

  it('left unsent: every row asked on the session the ledger names; ready only when each is settled', async () => {
    host.fn = async () => false;
    expect(await placeUnplaced(reply({ queued: 'qm-2', earlierRows: ['qm-1'] }), new Map([trail('qm-2', 'removed', 'sid-old')]), false, async () => 'sid-now'))
      .toEqual({ place: 'left-unsent', ready: true });
    expect(host.calls).toEqual([['sid-now', 'qm-1'], ['sid-old', 'qm-2']]);
    host.fn = async () => { throw new Error('timeout'); };
    expect(await placeUnplaced(reply({ queued: 'qm-2' }), new Map(), false, async () => 'sid-now')).toEqual({ place: 'lost', ready: false });
  });
});
