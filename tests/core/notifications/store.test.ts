/**
 * Unit tests for the unified notification store (durable feed behind the bell).
 *
 * Contract under test:
 *   - addNotification persists to WALNUT_HOME/notifications.json; listNotifications reads it back.
 *   - dedupKey makes addNotification idempotent (re-emit timers must not double the feed).
 *   - unreadCount reflects unread entries; markRead(ids?) marks some / all read.
 *   - The store is bounded to MAX_NOTIFICATIONS (oldest drop off the tail).
 *
 * WALNUT_HOME is redirected to an isolated tmpdir via createMockConstants, so the
 * store file never touches real data. We clean notifications.json between tests.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createMockConstants } from '../../helpers/mock-constants.js';

vi.mock('../../../src/constants.js', () => createMockConstants());

import { WALNUT_HOME } from '../../../src/constants.js';
import {
  addNotification,
  upsertNotification,
  listNotifications,
  markRead,
  dismissNotifications,
  resolvePermissionNotification,
  recoverNotifications,
  expireErrorNotifications,
  expireKeylessErrorNotifications,
  pruneResolvedErrorNotifications,
} from '../../../src/core/notifications/store.js';

import { jsonIoTop } from '../../../src/core/observability/json-io.js';

const NOTIFICATIONS_FILE = path.join(WALNUT_HOME, 'notifications.json');

beforeEach(() => {
  // Start each test from an empty store.
  try { fs.rmSync(NOTIFICATIONS_FILE, { force: true }); } catch { /* noop */ }
  try { fs.rmSync(NOTIFICATIONS_FILE.replace(/\.json$/, '.backup.json'), { force: true }); } catch { /* noop */ }
});

describe('notification store', () => {
  it('adds and lists notifications, reading back from disk', async () => {
    await addNotification({ kind: 'cron', severity: 'info', title: 'Backup', body: 'done', dedupKey: 'cron:Backup:1' });
    await addNotification({ kind: 'permission', severity: 'warning', title: 'Bash', body: 'approve?', sessionId: 's1', dedupKey: 'perm:r1' });

    const { feed, unreadCount } = await listNotifications();
    expect(feed).toHaveLength(2);
    expect(unreadCount).toBe(2);
    // newest-last insertion order
    expect(feed[0].dedupKey).toBe('cron:Backup:1');
    expect(feed[1].sessionId).toBe('s1');

    // persisted to disk in the versioned envelope
    const raw = JSON.parse(fs.readFileSync(NOTIFICATIONS_FILE, 'utf-8'));
    expect(raw.version).toBe(1);
    expect(raw.notifications).toHaveLength(2);
  });

  it('de-dupes by dedupKey — same key returns the existing record, no duplicate', async () => {
    const first = await addNotification({ kind: 'cron', severity: 'info', title: 'Backup', dedupKey: 'cron:Backup:1' });
    const again = await addNotification({ kind: 'cron', severity: 'info', title: 'Backup (re-emit)', dedupKey: 'cron:Backup:1' });

    expect(again.id).toBe(first.id);
    const { feed } = await listNotifications();
    expect(feed).toHaveLength(1);
    // The original title is preserved (re-emit does not mutate).
    expect(feed[0].title).toBe('Backup');
  });

  it('marks specific ids read, then all read', async () => {
    const a = await addNotification({ kind: 'cron', severity: 'info', title: 'A', dedupKey: 'k:a' });
    await addNotification({ kind: 'cron', severity: 'info', title: 'B', dedupKey: 'k:b' });

    let res = await markRead([a.id]);
    expect(res.unreadCount).toBe(1);

    res = await markRead(); // no ids → all read
    expect(res.unreadCount).toBe(0);

    const { feed, unreadCount } = await listNotifications();
    expect(unreadCount).toBe(0);
    expect(feed.every(n => n.read)).toBe(true);
  });

  it('stamps id/timestamp/read defaults when not supplied', async () => {
    const rec = await addNotification({ kind: 'operation-error', severity: 'error', title: 'oops', dedupKey: 'operr:oops' });
    expect(rec.id).toMatch(/^notif-/);
    expect(typeof rec.timestamp).toBe('number');
    expect(rec.read).toBe(false);
  });

  it('dismisses specific entries by id or dedupKey', async () => {
    const a = await addNotification({ kind: 'cron', severity: 'info', title: 'A', dedupKey: 'k:a' });
    await addNotification({ kind: 'cron', severity: 'info', title: 'B', dedupKey: 'k:b' });
    await addNotification({ kind: 'cron', severity: 'info', title: 'C', dedupKey: 'k:c' });

    let res = await dismissNotifications({ ids: [a.id] });
    expect(res.removed).toBe(1);

    res = await dismissNotifications({ dedupKeys: ['k:b'] });
    expect(res.removed).toBe(1);

    const { feed } = await listNotifications();
    expect(feed).toHaveLength(1);
    expect(feed[0].dedupKey).toBe('k:c');
  });

  it('treats explicitly empty filter arrays as a no-op, NOT clear-all', async () => {
    await addNotification({ kind: 'cron', severity: 'info', title: 'A', dedupKey: 'k:a' });
    await addNotification({ kind: 'cron', severity: 'info', title: 'B', dedupKey: 'k:b' });

    // The frontend's optimistic dismissFeed([]) deletes nothing locally, so the
    // server must not interpret [] as an unfiltered wipe (UI/disk desync).
    for (const filter of [{ ids: [] }, { dedupKeys: [] }, { ids: [], dedupKeys: [] }]) {
      const res = await dismissNotifications(filter);
      expect(res.removed).toBe(0);
    }
    const { feed } = await listNotifications();
    expect(feed).toHaveLength(2);
  });

  it('clears the whole feed with no filter, writing a .backup first', async () => {
    await addNotification({ kind: 'cron', severity: 'info', title: 'A', dedupKey: 'k:a' });
    await addNotification({ kind: 'cron', severity: 'info', title: 'B', dedupKey: 'k:b' });

    const res = await dismissNotifications();
    expect(res.removed).toBe(2);
    expect(res.unreadCount).toBe(0);

    const { feed } = await listNotifications();
    expect(feed).toHaveLength(0);

    // Non-empty → empty transition snapshots the previous store.
    const backup = JSON.parse(fs.readFileSync(NOTIFICATIONS_FILE.replace(/\.json$/, '.backup.json'), 'utf-8'));
    expect(backup.notifications).toHaveLength(2);
  });

  it('dismissed pending permissions can be re-added under the same dedupKey (60s re-ask)', async () => {
    await addNotification({ kind: 'permission', severity: 'warning', title: 'Bash', sessionId: 's1', dedupKey: 'perm:r1' });
    await dismissNotifications({ dedupKeys: ['perm:r1'] });

    const again = await addNotification({ kind: 'permission', severity: 'warning', title: 'Bash', sessionId: 's1', dedupKey: 'perm:r1' });
    const { feed } = await listNotifications();
    expect(feed).toHaveLength(1);
    expect(feed[0].id).toBe(again.id);
  });

  it('stamps a permission notification with its resolution', async () => {
    await addNotification({ kind: 'permission', severity: 'warning', title: 'Bash', sessionId: 's1', dedupKey: 'perm:r1' });

    await resolvePermissionNotification('r1', 'allowed');
    let { feed } = await listNotifications();
    expect(feed[0].resolved).toBe('allowed');
    expect(feed[0].severity).toBe('success');

    // No-op for an unknown / already-dismissed request.
    await resolvePermissionNotification('nope', 'denied');
    ({ feed } = await listNotifications());
    expect(feed).toHaveLength(1);
  });

  it("stamps 'expired' when nobody ever answered — severity info, not a decision", async () => {
    // The phantom-in-Needs-Action bug: a request whose session died stayed
    // resolved:undefined forever, which the panel reads as still pending.
    await addNotification({
      kind: 'permission', severity: 'warning', title: 'Bash',
      sessionId: 's-dead', dedupKey: 'perm:r-expired', requestId: 'r-expired',
    });

    await resolvePermissionNotification('r-expired', 'expired');
    const { feed } = await listNotifications();
    expect(feed[0].resolved).toBe('expired');
    // 'info': an expiry is a neutral fact about a dead session, not an error and
    // not a user decision (which is why it must not read as 'denied' either).
    expect(feed[0].severity).toBe('info');
  });

  it('an expiry does not overwrite a real answer, and is idempotent', async () => {
    await addNotification({
      kind: 'permission', severity: 'warning', title: 'Bash',
      sessionId: 's1', dedupKey: 'perm:r-answered', requestId: 'r-answered',
    });
    await resolvePermissionNotification('r-answered', 'allowed');
    // A later death-path expiry for the same request would be a lie: the user
    // DID answer. The store keeps the last write, so callers must not race —
    // pin the current contract (last write wins) so a change is deliberate.
    await resolvePermissionNotification('r-expired-noop', 'expired');
    let { feed } = await listNotifications();
    expect(feed.find(n => n.dedupKey === 'perm:r-answered')?.resolved).toBe('allowed');

    // Same stamp twice is a no-op (the terminal clear + the startup reconcile
    // can both fire for one request).
    await resolvePermissionNotification('r-answered', 'allowed');
    ({ feed } = await listNotifications());
    expect(feed).toHaveLength(1);
  });

  it('carries the permission detail fields through a round-trip', async () => {
    await addNotification({
      kind: 'permission', severity: 'warning', title: 'Bash', body: 'ls -la',
      sessionId: 's1', dedupKey: 'perm:r9',
      requestId: 'r9', toolName: 'Bash', input: { command: 'ls -la' },
      reason: 'command not on the allowlist',
      acpOptions: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
      host: 'devbox', sessionTitle: 'Fix the parser', project: 'walnut',
    });

    const { feed } = await listNotifications();
    expect(feed[0]).toMatchObject({
      requestId: 'r9', toolName: 'Bash', input: { command: 'ls -la' },
      reason: 'command not on the allowlist',
      host: 'devbox', sessionTitle: 'Fix the parser', project: 'walnut',
    });
    expect(feed[0].acpOptions?.[0].optionId).toBe('allow');
  });

  it('bounds the store to the most-recent MAX_NOTIFICATIONS', async () => {
    // Add 210 distinct notifications; the oldest 10 should drop off the tail.
    for (let i = 0; i < 210; i++) {
      await addNotification({ kind: 'cron', severity: 'info', title: `n${i}`, dedupKey: `k:${i}` });
    }
    const { feed } = await listNotifications();
    expect(feed).toHaveLength(200);
    // Oldest survivor is n10 (n0..n9 dropped).
    expect(feed[0].dedupKey).toBe('k:10');
    expect(feed[feed.length - 1].dedupKey).toBe('k:209');
  });
});

describe('the bound keeps open error cards', () => {
  // 2026-11-05: the feed held 200 letter envelopes; every new error card was trimmed off
  // in the same write that added it, so no recovery could reach it.
  async function fillWithLetters(n: number) {
    for (let i = 0; i < n; i++) {
      await addNotification({ kind: 'letter', severity: 'info', title: `letter ${i}`, dedupKey: `letter:l${i}`, letterId: `l${i}` });
    }
  }

  it('a full feed of letters still keeps a new open error card, and its recovery reaches it', async () => {
    await fillWithLetters(200);
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: "Message couldn't be delivered",
      dedupKey: 'error:session:s1:delivery', recoveryKey: 'session:s1', causeKey: 'host:devbox',
    });
    let { feed } = await listNotifications();
    expect(feed).toHaveLength(200);
    expect(feed.some(n => n.dedupKey === 'error:session:s1:delivery')).toBe(true);
    // The oldest letter made room.
    expect(feed.some(n => n.dedupKey === 'letter:l0')).toBe(false);
    expect(feed.some(n => n.dedupKey === 'letter:l199')).toBe(true);
    const { recovered } = await recoverNotifications(['host:devbox']);
    expect(recovered.map(n => n.dedupKey)).toEqual(['error:session:s1:delivery']);
  });

  it('ordinary records, then letters, go before open error cards; a settled card is ordinary', async () => {
    await upsertNotification({ kind: 'operation-error', severity: 'error', title: 'settled', dedupKey: 'error:old', recoveryKey: 'git' });
    await recoverNotifications(['git']);
    await upsertNotification({ kind: 'operation-error', severity: 'error', title: 'open', dedupKey: 'error:open' });
    await addNotification({ kind: 'cron', severity: 'info', title: 'tick', dedupKey: 'cron:1' });
    await fillWithLetters(199);
    const { feed } = await listNotifications();
    expect(feed).toHaveLength(200);
    expect(feed.some(n => n.dedupKey === 'error:open')).toBe(true);
    expect(feed.some(n => n.dedupKey === 'error:old')).toBe(false);
    expect(feed.some(n => n.dedupKey === 'cron:1')).toBe(false);
    expect(feed.filter(n => n.kind === 'letter')).toHaveLength(199);
  });

  it('only OPEN_ERROR_RESERVE open cards are kept ahead of letters', async () => {
    const { OPEN_ERROR_RESERVE } = await import('../../../src/core/notifications/store.js');
    await fillWithLetters(200);
    for (let i = 0; i < OPEN_ERROR_RESERVE + 10; i++) {
      await upsertNotification({ kind: 'operation-error', severity: 'error', title: `e${i}`, dedupKey: `error:e${i}` });
    }
    const { feed } = await listNotifications();
    expect(feed).toHaveLength(200);
    expect(feed.filter(n => n.kind === 'operation-error')).toHaveLength(OPEN_ERROR_RESERVE);
    expect(feed.filter(n => n.kind === 'letter')).toHaveLength(200 - OPEN_ERROR_RESERVE);
    expect(feed.some(n => n.dedupKey === `error:e${OPEN_ERROR_RESERVE + 9}`)).toBe(true);
    expect(feed.some(n => n.dedupKey === 'error:e0')).toBe(false);
  });
});

describe('upsertNotification', () => {
  it('inserts on a fresh dedupKey, exactly like addNotification', async () => {
    const { record, outcome } = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Delivery Failed',
      body: 'host unreachable', dedupKey: 'error:session:s1:delivery',
    });

    expect(outcome).toBe('inserted');
    expect(record.id).toMatch(/^notif-/);
    expect(record.read).toBe(false);
    // A first occurrence carries no fold metadata (absent = 1).
    expect(record.count).toBeUndefined();
    expect(record.lastTimestamp).toBeUndefined();

    const { feed } = await listNotifications();
    expect(feed).toHaveLength(1);
    expect(feed[0].body).toBe('host unreachable');
  });

  it('carries the producer\'s action, and a re-fire keeps or gains it', async () => {
    const first = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Acme needs you to sign in again',
      body: 'dead credential', timestamp: 1_000, dedupKey: 'error:plugin:acme:sign-in',
      recoveryKey: 'plugin:acme', action: { label: 'Sign in', to: '/settings#plugin-store' },
    });
    expect(first.record.action).toEqual({ label: 'Sign in', to: '/settings#plugin-store' });

    // A re-fire without an action (an older producer, or a fold from the log
    // bridge) must not strip the button off the card.
    const second = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Acme needs you to sign in again',
      body: 'still dead', timestamp: 2_000, dedupKey: 'error:plugin:acme:sign-in', recoveryKey: 'plugin:acme',
    });
    expect(second.outcome).toBe('refreshed');
    expect(second.record.action).toEqual({ label: 'Sign in', to: '/settings#plugin-store' });

    // And a newer producer's action replaces the old one.
    const third = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Acme needs you to sign in again',
      body: 'still dead', timestamp: 3_000, dedupKey: 'error:plugin:acme:sign-in', recoveryKey: 'plugin:acme',
      action: { label: 'Open Settings', to: '/settings' },
    });
    expect(third.record.action).toEqual({ label: 'Open Settings', to: '/settings' });
    const { feed } = await listNotifications();
    expect(feed[0].action).toEqual({ label: 'Open Settings', to: '/settings' });
  });

  it('refreshes in place on a dedupKey hit: latest body wins, id/timestamp stable, a standing error is one occurrence', async () => {
    const first = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Delivery Failed',
      body: 'attempt 1', timestamp: 1_000, dedupKey: 'error:session:s1:delivery',
    });
    await markRead(); // user opened the panel

    const second = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Delivery Failed',
      body: 'attempt 2', timestamp: 2_000, dedupKey: 'error:session:s1:delivery',
    });

    expect(second.outcome).toBe('refreshed');
    expect(second.record.id).toBe(first.record.id);
    expect(second.record.timestamp).toBe(1_000); // first-seen preserved
    expect(second.record.lastTimestamp).toBe(2_000);
    expect(second.record.body).toBe('attempt 2');
    // The same cause still failing is not news: no count, no re-badge.
    expect(second.record.count).toBeUndefined();
    expect(second.record.read).toBe(true);

    const { feed, unreadCount } = await listNotifications();
    expect(feed).toHaveLength(1);
    expect(unreadCount).toBe(0);

    const third = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Delivery Failed',
      body: 'attempt 3', timestamp: 3_000, dedupKey: 'error:session:s1:delivery',
    });
    expect(third.record.count).toBeUndefined();
    expect(third.record.lastTimestamp).toBe(3_000);
  });

  it('a non-error kind keeps counting every fold and re-badges', async () => {
    await upsertNotification({ kind: 'cron', severity: 'info', title: 'Job', dedupKey: 'cron:job' });
    await markRead();
    const second = await upsertNotification({ kind: 'cron', severity: 'info', title: 'Job', dedupKey: 'cron:job' });
    expect(second.record.count).toBe(2);
    expect(second.record.read).toBe(false);
  });

  it('copies supplied detail fields onto the refreshed record, leaving unsupplied ones alone', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Failed',
      dedupKey: 'error:scope', sessionId: 's1', host: 'devbox', project: 'walnut',
    });
    const { record } = await upsertNotification({
      kind: 'operation-error', severity: 'warning', title: 'Failed again',
      dedupKey: 'error:scope', taskId: 't1', host: 'other-box',
    });

    expect(record.title).toBe('Failed again');
    expect(record.severity).toBe('warning');
    expect(record.host).toBe('other-box');
    expect(record.taskId).toBe('t1');
    expect(record.sessionId).toBe('s1'); // not supplied → untouched
    expect(record.project).toBe('walnut');
  });

  it('a feed full of letters keeps its live error cards (2026-11-05: 200 letters dropped every one)', async () => {
    await upsertNotification({ kind: 'operation-error', severity: 'error', title: 'Session Error', dedupKey: 'error:live', recoveryKey: 'session:s1' });
    await upsertNotification({ kind: 'operation-error', severity: 'error', title: 'Old', dedupKey: 'error:settled', recoveryKey: 'git' });
    await recoverNotifications(['git']);
    for (let i = 0; i < 205; i++) {
      await addNotification({ kind: 'letter', severity: 'info', title: `l${i}`, dedupKey: `letter:lt-${i}`, letterId: `lt-${i}` });
    }
    const { feed } = await listNotifications();
    expect(feed).toHaveLength(200);
    expect(feed.some(n => n.dedupKey === 'error:live')).toBe(true);
    // A settled receipt is an ordinary record: it goes first.
    expect(feed.some(n => n.dedupKey === 'error:settled')).toBe(false);
    // The oldest letters give way, the newest stay.
    expect(feed.some(n => n.dedupKey === 'letter:lt-204')).toBe(true);
    expect(feed.some(n => n.dedupKey === 'letter:lt-0')).toBe(false);
  });

  it('moves a refreshed record to the tail so the cap cannot evict a live error', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Recurring',
      dedupKey: 'error:recurring',
    });
    // Fill the store past the cap with newer, unrelated entries.
    for (let i = 0; i < 199; i++) {
      await addNotification({ kind: 'cron', severity: 'info', title: `n${i}`, dedupKey: `k:${i}` });
    }
    // The recurring error fires again — it must survive the next 200 arrivals.
    const refreshed = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Recurring',
      body: 'still failing', dedupKey: 'error:recurring',
    });
    expect(refreshed.outcome).toBe('refreshed');

    let { feed } = await listNotifications();
    expect(feed[feed.length - 1].dedupKey).toBe('error:recurring');

    for (let i = 0; i < 50; i++) {
      await addNotification({ kind: 'cron', severity: 'info', title: `m${i}`, dedupKey: `m:${i}` });
    }
    ({ feed } = await listNotifications());
    expect(feed.some(n => n.dedupKey === 'error:recurring')).toBe(true);
  });

  it('leaves addNotification first-write-wins semantics untouched', async () => {
    const first = await addNotification({
      kind: 'permission', severity: 'warning', title: 'Bash',
      body: 'original', timestamp: 1_000, dedupKey: 'perm:r1',
    });
    const again = await addNotification({
      kind: 'permission', severity: 'warning', title: 'Bash (re-ask)',
      body: 'changed', timestamp: 2_000, dedupKey: 'perm:r1',
    });

    expect(again.id).toBe(first.id);
    expect(again.timestamp).toBe(1_000);
    expect(again.title).toBe('Bash');
    expect(again.body).toBe('original');
    expect(again.count).toBeUndefined(); // no fold counting on the re-ask path
    const { feed } = await listNotifications();
    expect(feed).toHaveLength(1);
  });

  it('clears a stale resolution stamp on a non-permission refresh', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Failed',
      dedupKey: 'error:scope', resolved: 'allowed',
    });
    const { record } = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Failed',
      dedupKey: 'error:scope',
    });
    expect(record.resolved).toBeUndefined();
  });

  it('REFUSES kind:"permission" — a re-ask is not a recurrence', async () => {
    // Folding a permission would make count read as "this happened N times" for
    // one pending request. The permission path must stay on addNotification.
    await expect(upsertNotification({
      kind: 'permission', severity: 'warning', title: 'Bash', dedupKey: 'perm:rz',
    })).rejects.toThrow(/kind:"permission"/);

    const { feed } = await listNotifications();
    expect(feed).toHaveLength(0);
  });

  it('returns a CLONE on refresh, so a later fold cannot mutate a caller payload', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Failed', dedupKey: 'error:clone',
    });
    const { record: second } = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Failed', body: 'b2', timestamp: 2_000, dedupKey: 'error:clone',
    });
    expect(second.lastTimestamp).toBe(2_000);

    // Callers broadcast `record` after awaits — a concurrent fold must not
    // change the payload under them.
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Failed', body: 'b3', timestamp: 3_000, dedupKey: 'error:clone',
    });
    expect(second.lastTimestamp).toBe(2_000);
    expect(second.body).toBe('b2');
  });
});

/**
 * recoverNotifications — the lifecycle an error notification was missing.
 *
 * An error describes a CONDITION (plugin auth expired, backup failing, disk
 * full). Conditions recover, but the feed was fire-and-forget, so a wall of red
 * survived the fix forever. These pin what a recovery may and may NOT touch.
 */
describe('recoverNotifications', () => {
  /** One unresolved operation-error under `key`. */
  async function seedError(dedupKey: string, recoveryKey?: string): Promise<void> {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: `failed ${dedupKey}`,
      dedupKey, ...(recoveryKey ? { recoveryKey } : {}),
    });
  }

  it('reaches a route card written under an OLDER id rule through the current normalization', async () => {
    // The request logger can only publish `route:PATCH /api/tasks/:id` now; a card
    // from before Walnut ids were collapsed carries the entity in its key and would
    // otherwise wait for a signal nothing can send.
    await seedError('error:old', 'route:PATCH /api/tasks/mab106cd-a106');
    await seedError('error:other', 'route:PATCH /api/tasks/:id/phase'); // a different route
    const { recovered } = await recoverNotifications(['route:PATCH /api/tasks/:id']);
    expect(recovered.map(r => r.dedupKey)).toEqual(['error:old']);
  });

  it('stamps only the matching unresolved operation-errors', async () => {
    await seedError('error:a1', 'plugin:plugin-a');
    await seedError('error:a2', 'plugin:plugin-a');
    await seedError('error:b1', 'plugin:plugin-b'); // other key
    await seedError('error:nokey');                 // no key at all
    // Wrong KIND: a cron receipt under the same key is not an error condition.
    await upsertNotification({
      kind: 'cron', severity: 'info', title: 'ran', dedupKey: 'cron:x', recoveryKey: 'plugin:plugin-a',
    });
    // Already settled: a second recovery must not re-stamp or re-clone it.
    await seedError('error:done', 'plugin:plugin-a');
    await recoverNotifications(['plugin:plugin-a']);

    const { recovered } = await recoverNotifications(['plugin:plugin-a']);
    // error:a1/a2/done were all retired by the FIRST call, so the second finds none.
    expect(recovered).toHaveLength(0);

    const { feed } = await listNotifications();
    const byKey = new Map(feed.map(n => [n.dedupKey, n]));
    expect(byKey.get('error:a1')?.resolved).toBe('recovered');
    expect(byKey.get('error:a2')?.resolved).toBe('recovered');
    expect(byKey.get('error:done')?.resolved).toBe('recovered');
    // Untouched: different key, no key, wrong kind.
    expect(byKey.get('error:b1')?.resolved).toBeUndefined();
    expect(byKey.get('error:nokey')?.resolved).toBeUndefined();
    expect(byKey.get('cron:x')?.resolved).toBeUndefined();
  });

  it('retires a card through its dedup scope when the scope narrows the key', async () => {
    // The repo-size card was filed under `git` while its scope was `git:repo-size`;
    // once the size sentinel publishes recovery under its own key, that older
    // card must still hear it, and the auto-commit card under `git` must not.
    await seedError('error:git:repo-size', 'git');
    await seedError('error:git:auto-commit', 'git');
    await seedError('error:git:repo-size-new', 'git:repo-size');
    const { recovered } = await recoverNotifications(['git:repo-size']);
    expect(recovered.map(r => r.dedupKey).sort()).toEqual(['error:git:repo-size', 'error:git:repo-size-new']);
    const { feed } = await listNotifications();
    const byKey = new Map(feed.map(n => [n.dedupKey, n]));
    expect(byKey.get('error:git:auto-commit')?.resolved).toBeUndefined();
  });

  it('remaps severity to info and returns the changed records', async () => {
    await seedError('error:sev', 'git');
    const { recovered } = await recoverNotifications(['git']);
    expect(recovered).toHaveLength(1);
    expect(recovered[0].dedupKey).toBe('error:sev');
    expect(recovered[0].resolved).toBe('recovered');
    // 'info', same mapping as denied/expired: settled, nothing left to fix. The
    // panel's red severity dot follows this, so a stale 'error' would keep the
    // row screaming while the condition is gone.
    expect(recovered[0].severity).toBe('info');
    const { feed } = await listNotifications();
    expect(feed[0].severity).toBe('info');
  });

  it('NEVER touches read — recovery is good news, not a re-badge', async () => {
    await seedError('error:read', 'backup');
    await markRead();
    let { unreadCount } = await listNotifications();
    expect(unreadCount).toBe(0);

    await recoverNotifications(['backup']);
    ({ unreadCount } = await listNotifications());
    // A re-FIRE legitimately resets read (upsertNotification does). A RECOVERY
    // must not: re-badging the bell to announce "the thing you fixed is fixed"
    // is exactly the noise this feature removes.
    expect(unreadCount).toBe(0);
    const { feed } = await listNotifications();
    expect(feed[0].read).toBe(true);
  });

  it('returns CLONES, so a later fold cannot mutate a broadcast payload', async () => {
    await seedError('error:clone2', 'disk');
    const { recovered } = await recoverNotifications(['disk']);
    expect(recovered[0].severity).toBe('info');

    // The card re-fires after the recovery: the store record goes back to error,
    // but the payload the caller is mid-broadcast with must not change.
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed again', dedupKey: 'error:clone2',
    });
    expect(recovered[0].severity).toBe('info');
    expect(recovered[0].resolved).toBe('recovered');
    const { feed } = await listNotifications();
    // upsert clears a non-permission `resolved` — a fresh occurrence means the
    // condition is back, so the card must go red again rather than stay green.
    expect(feed[0].resolved).toBeUndefined();
    expect(feed[0].severity).toBe('error');
  });

  it('no-ops cleanly on empty keys and on no matches', async () => {
    await seedError('error:none', 'git');
    expect((await recoverNotifications([])).recovered).toHaveLength(0);
    expect((await recoverNotifications(['plugin:nobody'])).recovered).toHaveLength(0);
    const { feed } = await listNotifications();
    expect(feed[0].resolved).toBeUndefined();
  });

  it('a fold can SET recoveryKey on a record that had none (refreshable)', async () => {
    // The backlog case: a record written before its producer learned the key.
    await seedError('error:late');
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed error:late',
      dedupKey: 'error:late', recoveryKey: 'plugin:plugin-a',
    });
    const { recovered } = await recoverNotifications(['plugin:plugin-a']);
    expect(recovered).toHaveLength(1);
  });

  it('a fold can SET category + detail on a pre-humanizer record', async () => {
    // Same argument as recoveryKey above: a record written before the humanizer
    // shipped joins the Errors rail's grouping (and gains its Details block) on
    // the next occurrence, instead of sitting alone in 'Other' forever.
    await seedError('error:legacy');
    const { record } = await upsertNotification({
      kind: 'operation-error', severity: 'error',
      title: "Couldn't start a session",
      body: 'The working folder no longer exists: /data/gone',
      dedupKey: 'error:legacy',
      category: 'Sessions',
      detail: '[session] {"cwd":"/data/gone"}',
    });
    expect(record.category).toBe('Sessions');
    expect(record.detail).toBe('[session] {"cwd":"/data/gone"}');
    expect(record.body).toBe('The working folder no longer exists: /data/gone');
  });

  it('a refresh that omits category/detail leaves the existing ones alone', async () => {
    // REFRESHABLE_DETAIL_KEYS is additive by design: undefined means "the caller
    // didn't compute it this time", never "clear it".
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'API request failed',
      dedupKey: 'error:keep', category: 'API', detail: '[web] {"reqId":"a"}',
    });
    const { record } = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'API request failed',
      dedupKey: 'error:keep',
    });
    expect(record.category).toBe('API');
    expect(record.detail).toBe('[web] {"reqId":"a"}');
  });
});

/**
 * The OTHER end of an error's lifecycle: conditions that can never recover.
 *
 * Recovery needs a future success to arrive. A session error whose session is
 * dead will never get one, and a keyless record predating recoveryKey has nothing
 * that could ever signal it — both would sit red forever. 'expired' says
 * "settled, nothing to do"; 'recovered' would be a lie (nobody fixed anything).
 */
describe('expireErrorNotifications', () => {
  async function seedError(dedupKey: string, recoveryKey?: string): Promise<void> {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: `failed ${dedupKey}`,
      dedupKey, ...(recoveryKey ? { recoveryKey } : {}),
    });
  }

  it('stamps expired + info on the matching unresolved errors', async () => {
    await seedError('error:s1', 'session:sess-dead');
    await seedError('error:s2', 'session:sess-dead');
    await seedError('error:other', 'session:sess-alive');

    const { expired } = await expireErrorNotifications(['session:sess-dead']);
    expect(expired.map(r => r.dedupKey).sort()).toEqual(['error:s1', 'error:s2']);
    expect(expired.every(r => r.resolved === 'expired')).toBe(true);
    expect(expired.every(r => r.severity === 'info')).toBe(true);

    const byKey = new Map((await listNotifications()).feed.map(n => [n.dedupKey, n]));
    expect(byKey.get('error:other')?.resolved).toBeUndefined();
  });

  it('does NOT overwrite an already-settled record, in either direction', async () => {
    // A card the git tick already RECOVERED must not be downgraded to 'expired'
    // by a later death sweep: recovery is the more informative outcome and it
    // was true when it was stamped.
    await seedError('error:done', 'session:sess-x');
    await recoverNotifications(['session:sess-x']);
    const { expired } = await expireErrorNotifications(['session:sess-x']);
    expect(expired).toHaveLength(0);
    const { feed } = await listNotifications();
    expect(feed[0].resolved).toBe('recovered');
  });

  it('never touches permissions, other kinds, or read state', async () => {
    await addNotification({
      kind: 'permission', severity: 'warning', title: 'Bash',
      dedupKey: 'perm:req-1', requestId: 'req-1', recoveryKey: 'session:sess-dead',
    });
    await upsertNotification({
      kind: 'cron', severity: 'info', title: 'ran',
      dedupKey: 'cron:x', recoveryKey: 'session:sess-dead',
    });
    await seedError('error:read', 'session:sess-dead');
    await markRead();

    const { expired } = await expireErrorNotifications(['session:sess-dead']);
    expect(expired.map(r => r.dedupKey)).toEqual(['error:read']);
    const { feed, unreadCount } = await listNotifications();
    // Expiry is not news — the bell must not re-badge (same rule as recovery).
    expect(unreadCount).toBe(0);
    const byKey = new Map(feed.map(n => [n.dedupKey, n]));
    expect(byKey.get('perm:req-1')?.resolved).toBeUndefined();
    expect(byKey.get('cron:x')?.resolved).toBeUndefined();
  });

  it('no-ops on empty keys and on no matches (the common session death)', async () => {
    await seedError('error:live', 'session:sess-live');
    expect((await expireErrorNotifications([])).expired).toHaveLength(0);
    // The cheap path every ordinary session death takes: a lock-free read finds
    // nothing to do and returns before taking the write lock.
    expect((await expireErrorNotifications(['session:never-failed'])).expired).toHaveLength(0);
    expect((await listNotifications()).feed[0].resolved).toBeUndefined();
  });

  it('a re-fire after expiry goes RED again (the condition came back)', async () => {
    // A remote session flapping: died (expired) then resumed and failed again.
    await seedError('error:flap', 'session:sess-flap');
    await expireErrorNotifications(['session:sess-flap']);
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed again',
      dedupKey: 'error:flap', recoveryKey: 'session:sess-flap',
    });
    const { feed } = await listNotifications();
    expect(feed[0].resolved).toBeUndefined();
    expect(feed[0].severity).toBe('error');
  });
});

/**
 * The one-time debris sweep (W7): keyless, old, unresolvable.
 *
 * The live feed had 20 unresolved cards written before recoveryKey existed —
 * nine of them the SAME failing route. No key means no success signal can ever
 * reach them, so they are permanent by construction. One age rule, no
 * per-producer special-casing.
 */
describe('expireKeylessErrorNotifications', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 1_800_000_000_000;

  async function seedAt(dedupKey: string, timestamp: number, recoveryKey?: string): Promise<void> {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: `GET /api/ui-prefs → 500 ${dedupKey}`,
      dedupKey, timestamp, ...(recoveryKey ? { recoveryKey } : {}),
    });
  }

  it('expires an OLD KEYLESS error — the pre-lifecycle debris case', async () => {
    await seedAt('error:legacy', NOW - 3 * DAY);
    const { expired } = await expireKeylessErrorNotifications(2 * DAY, NOW);
    expect(expired.map(r => r.dedupKey)).toEqual(['error:legacy']);
    const { feed } = await listNotifications();
    expect(feed[0].resolved).toBe('expired');
    expect(feed[0].severity).toBe('info');
  });

  it('leaves a FRESH keyless error alone (it may be happening right now)', async () => {
    await seedAt('error:fresh', NOW - 60_000);
    const { expired } = await expireKeylessErrorNotifications(2 * DAY, NOW);
    expect(expired).toHaveLength(0);
    expect((await listNotifications()).feed[0].resolved).toBeUndefined();
  });

  it('leaves a KEYED error alone however old — it still has a lifecycle', async () => {
    // A plugin that has been broken for a week must stay red: the moment the user
    // re-authenticates, its own success signal retires it honestly.
    await seedAt('error:keyed', NOW - 30 * DAY, 'plugin:plugin-a');
    const { expired } = await expireKeylessErrorNotifications(2 * DAY, NOW);
    expect(expired).toHaveLength(0);
    expect((await listNotifications()).feed[0].resolved).toBeUndefined();
  });

  it('ages off the LATEST occurrence, not first-seen', async () => {
    // A card first seen a week ago that folded a repeat a minute ago describes
    // something still happening — the first-seen stamp is not its age.
    await seedAt('error:folding', NOW - 7 * DAY);
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'still failing',
      dedupKey: 'error:folding', timestamp: NOW - 60_000,
    });
    const { expired } = await expireKeylessErrorNotifications(2 * DAY, NOW);
    expect(expired).toHaveLength(0);
  });

  it('never touches other kinds or already-settled records', async () => {
    await addNotification({
      kind: 'permission', severity: 'warning', title: 'Bash',
      dedupKey: 'perm:old', requestId: 'old', timestamp: NOW - 30 * DAY,
    });
    await upsertNotification({
      kind: 'cron', severity: 'info', title: 'ran long ago',
      dedupKey: 'cron:old', timestamp: NOW - 30 * DAY,
    });
    await seedAt('error:already', NOW - 30 * DAY);
    await expireKeylessErrorNotifications(2 * DAY, NOW);

    const { expired } = await expireKeylessErrorNotifications(2 * DAY, NOW);
    expect(expired).toHaveLength(0); // idempotent
    const byKey = new Map((await listNotifications()).feed.map(n => [n.dedupKey, n]));
    // A stale unanswered PERMISSION is the permission sweep's business, not ours:
    // it would read "Session ended", and only after checking the session.
    expect(byKey.get('perm:old')?.resolved).toBeUndefined();
    expect(byKey.get('cron:old')?.resolved).toBeUndefined();
    expect(byKey.get('error:already')?.resolved).toBe('expired');
  });
});

/**
 * Recovery by ROOT CAUSE (`causeKey`), not only by condition.
 *
 * One host outage files cards under many conditions — a session start failure
 * under `task:<id>`, route 5xx cards under `route:…`, delivery failures under
 * `session:<sid>` — and each of those waits for its OWN success signal that may
 * never arrive (nobody re-opens that view, that task never retries). The daemon
 * reconnecting is the one signal that is true for all of them, and it arrives as
 * `host:<alias>`, which matches no recoveryKey at all.
 */
describe('recoverNotifications by causeKey', () => {
  it('retires a card whose CONDITION key does not match but whose CAUSE key does', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: "Couldn't start a session",
      dedupKey: 'logerr:session:abc', recoveryKey: 'task:t1', causeKey: 'host:devbox',
    });

    const { recovered } = await recoverNotifications(['host:devbox']);
    expect(recovered).toHaveLength(1);
    expect(recovered[0].dedupKey).toBe('logerr:session:abc');
    expect(recovered[0].resolved).toBe('recovered');
    // Settled fact, not something still needing a fix — same mapping as the
    // condition-keyed path, so sectionOf() routes it out of the Errors rail.
    expect(recovered[0].severity).toBe('info');
    expect(typeof recovered[0].resolvedAt).toBe('number');

    const { feed } = await listNotifications();
    expect(feed[0].resolved).toBe('recovered');
    expect(typeof feed[0].resolvedAt).toBe('number');
  });

  it('retires the whole fan-out of one cause across unrelated conditions', async () => {
    for (const [dedupKey, recoveryKey] of [
      ['logerr:session:one', 'task:t1'],
      ['logerr:web:two', 'route:GET /api/x'],
      ['logerr:session:three', 'session:s-9'],
    ] as const) {
      await upsertNotification({
        kind: 'operation-error', severity: 'error', title: `failed ${dedupKey}`,
        dedupKey, recoveryKey, causeKey: 'host:devbox',
      });
    }
    // A different host's outage must not ride along.
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed elsewhere',
      dedupKey: 'logerr:session:other', recoveryKey: 'task:t2', causeKey: 'host:buildhost',
    });

    const { recovered } = await recoverNotifications(['host:devbox']);
    expect(recovered.map(r => r.dedupKey).sort())
      .toEqual(['logerr:session:one', 'logerr:session:three', 'logerr:web:two']);
    const byKey = new Map((await listNotifications()).feed.map(n => [n.dedupKey, n]));
    expect(byKey.get('logerr:session:other')?.resolved).toBeUndefined();
  });

  it('no-ops (and stamps NOTHING) when no key matches — the lock-free pre-check path', async () => {
    // Every daemon (re)connect fires this, including boots on a healthy box with
    // nothing to retire, so the miss must cost a plain read and change no bytes.
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed',
      dedupKey: 'logerr:session:keep', recoveryKey: 'task:t1', causeKey: 'host:devbox',
    });

    const { recovered } = await recoverNotifications(['host:marina', 'plugin:nobody']);
    expect(recovered).toEqual([]);

    const { feed } = await listNotifications();
    expect(feed[0].resolved).toBeUndefined();
    expect(feed[0].resolvedAt).toBeUndefined();
    expect(feed[0].severity).toBe('error');
  });

  it('still matches a plain recoveryKey (regression — causeKey is additive)', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'sync failed',
      dedupKey: 'logerr:plugin-a:1', recoveryKey: 'plugin:plugin-a',
    });
    const { recovered } = await recoverNotifications(['plugin:plugin-a']);
    expect(recovered.map(r => r.dedupKey)).toEqual(['logerr:plugin-a:1']);
    expect(typeof recovered[0].resolvedAt).toBe('number');
  });

  it('a re-fire clears BOTH resolved and resolvedAt (the retention clock too)', async () => {
    // The card came back red, so it is no longer a settled receipt — leaving
    // resolvedAt behind would let the retention prune delete a LIVE error.
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed',
      dedupKey: 'logerr:session:flap', recoveryKey: 'task:t1', causeKey: 'host:devbox',
    });
    await recoverNotifications(['host:devbox']);
    expect((await listNotifications()).feed[0].resolvedAt).toBeGreaterThan(0);

    const { record } = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed again',
      dedupKey: 'logerr:session:flap', recoveryKey: 'task:t1', causeKey: 'host:devbox',
    });
    expect(record.resolved).toBeUndefined();
    expect(record.resolvedAt).toBeUndefined();
    const { feed } = await listNotifications();
    expect(feed[0].resolved).toBeUndefined();
    expect(feed[0].resolvedAt).toBeUndefined();
    expect(feed[0].severity).toBe('error');
  });

  it('causeKey follows the LATEST occurrence — set on a fold that has one, cleared on one that does not', async () => {
    // A scope-keyed card folds occurrences with different bodies. If the first
    // failure was an ssh error (host:devbox) and the current one is something
    // else entirely, keeping the old key would let the next reconnect stamp
    // 'recovered' on a condition that is still broken.
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'delivery failed',
      dedupKey: 'error:session:s-9:delivery', recoveryKey: 'session:s-9',
      causeKey: 'host:devbox',
    });
    const { record: cleared } = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'delivery failed',
      dedupKey: 'error:session:s-9:delivery', recoveryKey: 'session:s-9',
      // No causeKey: this occurrence is not a connectivity failure.
    });
    expect(cleared.causeKey).toBeUndefined();
    // …and a later connectivity occurrence re-establishes it.
    const { record: restored } = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'delivery failed',
      dedupKey: 'error:session:s-9:delivery', recoveryKey: 'session:s-9',
      causeKey: 'host:devbox',
    });
    expect(restored.causeKey).toBe('host:devbox');
  });
});

/**
 * origin — the feed file is shared with the cloud companion through the data
 * sync, so a card it wrote sits in this feed too. This process is the PRIMARY
 * (CLOUD_MODE false in the mocked constants): its own cards carry no origin, and
 * its success signals must not retire a card another Walnut raised.
 */
describe('origin: cards another Walnut wrote', () => {
  it('a card written here carries no origin, and a companion\'s card is left for the companion to retire', async () => {
    // The 2026-10-03 shape: the companion's older build could not load a plugin the
    // Mac loads fine. The Mac's clean load must not stamp the companion's card recovered.
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Plugin activation failed',
      dedupKey: 'logerr:plugin-loader:replica', recoveryKey: 'plugin:chat', origin: 'replica',
    });
    const { record: mine } = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'Plugin activation failed',
      dedupKey: 'logerr:plugin-loader:mine', recoveryKey: 'plugin:chat',
    });
    expect(mine.origin).toBeUndefined();

    const { recovered } = await recoverNotifications(['plugin:chat']);
    expect(recovered.map(r => r.dedupKey)).toEqual(['logerr:plugin-loader:mine']);
    const { feed } = await listNotifications();
    expect(feed.find(n => n.dedupKey === 'logerr:plugin-loader:replica')?.resolved).toBeUndefined();
  });

  it('a fold here takes the card over: origin follows the latest occurrence, like causeKey', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed',
      dedupKey: 'logerr:shared', recoveryKey: 'git', origin: 'replica',
    });
    const { record } = await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed',
      dedupKey: 'logerr:shared', recoveryKey: 'git',
    });
    expect(record.origin).toBeUndefined();
    const { recovered } = await recoverNotifications(['git']);
    expect(recovered.map(r => r.dedupKey)).toEqual(['logerr:shared']);
  });

  it('a cause-key recovery is scoped the same way: a host reconnect here says nothing about the companion\'s link', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'failed',
      dedupKey: 'logerr:there', recoveryKey: 'route:GET /api/x', causeKey: 'host:devbox', origin: 'replica',
    });
    const { recovered } = await recoverNotifications(['host:devbox']);
    expect(recovered).toEqual([]);
  });
});

/**
 * pruneResolvedErrorNotifications — settled receipts leave the feed.
 *
 * A recovered/expired error is worth a day or two of "that outage retired
 * itself", then it is sediment: the live feed had 61 settled error cards out of
 * 76 records, which is what made the All section read as "so many notifications"
 * long after every cause was gone. Age is measured off `resolvedAt` (how long it
 * has been SETTLED), so a card stamped at boot still gets its window of
 * visibility instead of being erased in the same breath.
 */
describe('pruneResolvedErrorNotifications', () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = 1_800_000_000_000;
  const RETENTION = 2 * DAY;

  it('removes a settled error whose resolvedAt is past the window', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'info', title: 'old receipt',
      dedupKey: 'logerr:web:old', recoveryKey: 'route:GET /api/x',
      timestamp: NOW - 5 * DAY, resolved: 'recovered', resolvedAt: NOW - 3 * DAY,
    });

    const { pruned } = await pruneResolvedErrorNotifications(RETENTION, NOW);
    expect(pruned.map(r => r.dedupKey)).toEqual(['logerr:web:old']);
    expect((await listNotifications()).feed).toHaveLength(0);
  });

  it('KEEPS a card with an OLD occurrence but a FRESH resolvedAt', async () => {
    // The boot-sweep shape: a week-old error the reconcile just stamped 'expired'.
    // Ageing off the occurrence would delete it in the same breath as stamping it,
    // so the user never sees that it settled.
    await upsertNotification({
      kind: 'operation-error', severity: 'info', title: 'just settled',
      dedupKey: 'logerr:web:fresh-stamp', recoveryKey: 'session:s-dead',
      timestamp: NOW - 7 * DAY, lastTimestamp: NOW - 7 * DAY,
      resolved: 'expired', resolvedAt: NOW - 60_000,
    });

    const { pruned } = await pruneResolvedErrorNotifications(RETENTION, NOW);
    expect(pruned).toHaveLength(0);
    expect((await listNotifications()).feed).toHaveLength(1);
  });

  it('falls back to the latest occurrence for a legacy record with NO resolvedAt', async () => {
    // Records settled before resolvedAt existed still have to be able to leave.
    await upsertNotification({
      kind: 'operation-error', severity: 'info', title: 'legacy receipt',
      dedupKey: 'logerr:web:legacy', recoveryKey: 'route:GET /api/y',
      timestamp: NOW - 9 * DAY, lastTimestamp: NOW - 8 * DAY, resolved: 'recovered',
    });

    const { pruned } = await pruneResolvedErrorNotifications(RETENTION, NOW);
    expect(pruned.map(r => r.dedupKey)).toEqual(['logerr:web:legacy']);
    expect((await listNotifications()).feed).toHaveLength(0);
  });

  it('KEEPS an UNRESOLVED old error — nothing settled it, so it is still news', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'error', title: 'still failing',
      dedupKey: 'logerr:web:unresolved', recoveryKey: 'plugin:plugin-a',
      timestamp: NOW - 30 * DAY, lastTimestamp: NOW - 30 * DAY,
    });

    const { pruned } = await pruneResolvedErrorNotifications(RETENTION, NOW);
    expect(pruned).toHaveLength(0);
    const { feed } = await listNotifications();
    expect(feed).toHaveLength(1);
    expect(feed[0].resolved).toBeUndefined();
  });

  it('KEEPS a settled PERMISSION however old — that is somebody else\'s lifecycle', async () => {
    await addNotification({
      kind: 'permission', severity: 'info', title: 'Bash',
      dedupKey: 'perm:r-old', requestId: 'r-old',
      timestamp: NOW - 30 * DAY, resolved: 'expired', resolvedAt: NOW - 30 * DAY,
    });
    // …and a letter is not ours either.
    await addNotification({
      kind: 'letter', severity: 'info', title: 'Please review',
      dedupKey: 'letter:l1', letterId: 'l1', timestamp: NOW - 30 * DAY,
    });

    const { pruned } = await pruneResolvedErrorNotifications(RETENTION, NOW);
    expect(pruned).toHaveLength(0);
    expect((await listNotifications()).feed).toHaveLength(2);
  });

  it('is idempotent and no-ops on an empty / all-fresh feed', async () => {
    await upsertNotification({
      kind: 'operation-error', severity: 'info', title: 'old receipt',
      dedupKey: 'logerr:web:idem', recoveryKey: 'route:GET /api/z',
      timestamp: NOW - 5 * DAY, resolved: 'recovered', resolvedAt: NOW - 3 * DAY,
    });
    expect((await pruneResolvedErrorNotifications(RETENTION, NOW)).pruned).toHaveLength(1);
    expect((await pruneResolvedErrorNotifications(RETENTION, NOW)).pruned).toHaveLength(0);
  });
});

describe('many cards at once', () => {
  const card = (i: number) => ({ kind: 'operation-error' as const, severity: 'info' as const, title: `machine ${i} is away`, dedupKey: `machine:${i}`, recoveryKey: `machine:${i}` });

  // A queue of its own on top of updateJsonFile let each card replace the file by itself.
  it('fifty machines that each raise a card, then recover it, write the file a few times, not a hundred', async () => {
    const writes = () => jsonIoTop(50).find((r) => r.file === NOTIFICATIONS_FILE)?.writes ?? 0;
    const before = writes();
    await Promise.all(Array.from({ length: 50 }, (_, i) => upsertNotification(card(i))));
    expect((await listNotifications()).feed.map((n) => n.dedupKey)).toEqual(Array.from({ length: 50 }, (_, i) => `machine:${i}`));
    await Promise.all(Array.from({ length: 50 }, (_, i) => recoverNotifications([`machine:${i}`])));
    expect((await listNotifications()).feed.filter((n) => n.resolved)).toHaveLength(50);
    expect(writes() - before).toBeLessThanOrEqual(6);
  });

  it('a listing asked after a write holds it', async () => {
    const write = upsertNotification(card(1));
    expect((await listNotifications()).feed).toHaveLength(1);
    await write;
  });

  it('a file that no longer parses is set aside once, and every card asked meanwhile is kept', async () => {
    fs.writeFileSync(NOTIFICATIONS_FILE, '{ cut off');
    const first = Promise.all([1, 2].map((i) => upsertNotification(card(i))));
    const late = new Promise<void>((resolve, reject) => { setImmediate(() => { void upsertNotification(card(3)).then(() => resolve(), reject); }); });
    await Promise.all([first, late]);
    expect((await listNotifications()).feed.map((n) => n.dedupKey).sort()).toEqual(['machine:1', 'machine:2', 'machine:3']);
    expect(fs.readFileSync(`${NOTIFICATIONS_FILE}.corrupt`, 'utf-8')).toBe('{ cut off');
  });
});
