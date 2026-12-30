// No inbox mail is ever lost on its way to the router (2026-12-23: in five weeks 126 of 1003 inbox
// mails had no decision, and no reply after the first mail of an Outlook conversation had one).
// Real cache, service, sync, intake, areas file, ledger and hourly check; only the provider is fake.
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { followOpenArrivals } from '../../src/core/router/account-intake.js';
import { readRouterAreas, updateRouterAreas, type RouterAreasFile } from '../../src/core/router/areas.js';
import { catchUpArea, catchUpKey, readReconcileReport, reconcileArea, reconcileIfDue, type RouterCatchUp } from '../../src/core/router/reconcile.js';
import { disposeRouterStores, routerStore } from '../../src/core/router/runtime.js';
import { routeItem } from '../../src/core/router/service.js';
import { hasRouterRecent } from '../../src/core/router/source-registry.js';
import { ROUTER_SOURCE_KINDS } from '../../src/core/router/types.js';
import { pendingSources } from '../../src/core/router/wake.js';
import { createTopicMailState, topicMailSeenKey, topicMailStateFile } from '../../src/core/topics/topic-mail-state.js';
import { PluginDatabaseClient } from '../../src/core/plugins/plugin-storage.js';
import type { WalnutServerPluginApi } from '../../src/core/plugins/server-api.js';
import { MailBodyStore } from '../../src/integrations/mail/bodies.js';
import { MailDatabase } from '../../src/integrations/mail/db.js';
import { MailProviderRegistry } from '../../src/integrations/mail/provider-registry.js';
import { createMailRouterIntake } from '../../src/integrations/mail/router-intake.js';
import { LATE_MAIL_MS, lateNoiseReason, mailRouterRecent } from '../../src/integrations/mail/router-recent.js';
import { mailRowDeliveryVersion, mailSentAt, registerMailRouterSource } from '../../src/integrations/mail/router-source.js';
import { MailService } from '../../src/integrations/mail/service.js';
import { MailStore } from '../../src/integrations/mail/store.js';
import { MailSync } from '../../src/integrations/mail/sync.js';
import type { MailEnvelope, MailProviderSpec } from '../../src/integrations/mail/contract.js';
import { seedTaskStore } from '../helpers/router-task-store.js';

const ACCOUNT = 'fixture:marina';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const prior = process.env.WALNUT_MAIL_AUTO_ROUTER;
const cleanups: Array<() => Promise<unknown> | void> = [];

beforeEach(() => { process.env.WALNUT_MAIL_AUTO_ROUTER = '1'; });
afterEach(async () => {
  if (prior === undefined) delete process.env.WALNUT_MAIL_AUTO_ROUTER; else process.env.WALNUT_MAIL_AUTO_ROUTER = prior;
  await disposeRouterStores();
  for (const one of cleanups.splice(0).reverse()) await one();
});

/** A conversation-style mail (Outlook): its handle and Message-ID name the conversation, not one mail. */
function talk(n: number, sentAt: number, over: Partial<MailEnvelope> = {}): MailEnvelope {
  return {
    messageId: `inbox:talk-${n}`, rfcMessageId: `talk-${n}`, threadId: `talk-${n}`, mailboxId: 'inbox',
    from: { address: `sender${n}@dock.example.invalid` }, subject: `Slip ${n}`, snippet: `Preview ${n}`,
    sentAt, receivedAt: sentAt, flags: [], ...over,
  };
}

async function rig() {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'mail-nothing-lost-'));
  const home = path.join(root, 'home');
  await fsp.mkdir(home);
  seedTaskStore(home);
  await updateRouterAreas(home, () => ({
    version: 1,
    areas: [{ id: 'personal', name: 'Personal', host: '__local__', taskIds: ['router-p'], sources: [{ kind: 'mail', account: ACCOUNT }] }],
    routers: [{ taskId: 'router-p', areaId: 'personal', paused: false }],
    items: [],
    accountBindings: [{ kind: 'mail', account: ACCOUNT, areaId: 'personal', boundAt: 1 }],
  }) as RouterAreasFile);
  const client = new PluginDatabaseClient(path.join(root, 'plugin.sqlite'));
  const db = new MailDatabase({ storage: { get database() { return client; } } } as unknown as WalnutServerPluginApi);
  const store = new MailStore(db);
  const bodies = new MailBodyStore(root);
  await store.upsertAccount({ accountId: ACCOUNT, providerId: 'fixture', displayName: ACCOUNT, address: 'desk@marina.example.invalid', state: 'active', healthJson: null, payload: '{}' });
  const listing: { current: MailEnvelope[]; unread: MailEnvelope[] } = { current: [talk(0, Date.now() - 5 * HOUR)], unread: [] };
  const reset = { next: false };
  const providers = new MailProviderRegistry(() => undefined);
  providers.register({
    id: 'fixture', label: 'Fixture',
    capabilities: { search: false, watch: false, drafts: false, markRead: false, flags: false, threads: false, send: false, sendAsReply: false, bodies: 'text', attachments: 'none' },
    setup: { fields: [], submit: async () => { throw new Error('unused'); } },
    listAccounts: async () => [], health: async () => ({ state: 'ok', checkedAt: Date.now() }),
    listMailboxes: async () => [{ mailboxId: 'inbox', name: 'Inbox', role: 'inbox', unread: 0, total: listing.current.length }],
    poll: async () => {
      const again = reset.next;
      reset.next = false;
      return { messages: listing.current, cursor: 'c1', more: false, ...(again ? { reset: true } : {}) };
    },
    getBody: async (_account: string, id: string) => ({ format: 'text' as const, text: `Body of ${id}`, bytes: 10 }),
    send: async () => ({ acceptedAt: Date.now() }),
  } as unknown as MailProviderSpec, 'fixture-plugin');
  const service = new MailService({ store, bodies, providers });
  const capture = createMailRouterIntake({ store, home, routerOpen: async () => true, notifyNoRouter: async () => true });
  const sync = new MailSync({
    walnut: {
      replica: false, log: { debug: () => undefined, info: () => undefined, warn: () => undefined },
      config: { get: async () => ({}), onChange: () => ({ dispose: () => undefined }) },
      timers: { interval: () => ({ dispose: () => undefined }), timeout: () => ({ dispose: () => undefined }) },
      notifications: { error: async () => undefined, recover: async () => undefined },
    } as never,
    store, service,
    retention: { retain: async () => ({ messagesDeleted: 0, bodiesDropped: 0, incomplete: false }), resetContainer: async () => undefined } as never,
    events: { syncCompleted: () => undefined, messagesReceived: () => undefined, accountHealth: () => undefined, mailboxCounts: () => undefined } as never,
    captureIncoming: capture, retryIncoming: capture.retry,
  });
  const unregister = registerMailRouterSource(store, bodies, { recent: mailRouterRecent(store, home) });
  cleanups.push(async () => { await fsp.rm(root, { recursive: true, force: true }); }, () => db.dispose(), () => sync.stop(), unregister);
  const ledger = routerStore('personal', home);
  const pending = async () => {
    const file = await readRouterAreas(home);
    return (await pendingSources(file, file.areas[0]!, { routesFor: (_id, sources) => ledger.getSources(sources) })).map((one) => one.message).sort();
  };
  return {
    home, store, service, sync, listing, reset, ledger, pending,
    tick: () => sync.runTick({ force: true }),
    /** The router decides everything that waits, as noise. */
    decide: async () => {
      const areas = await readRouterAreas(home);
      for (const source of await pendingSources(areas, areas.areas[0]!, { routesFor: (_id, sources) => ledger.getSources(sources) })) {
        await routeItem({ source, reason: 'read', notRouted: true, byTaskId: 'router-p' }, { areas, store: ledger, noise: null });
      }
    },
    check: async (now = Date.now() + 10 * MINUTE) => {
      const kicks: string[] = [];
      const report = await reconcileArea('personal', { home, now: () => now, kick: async (id) => { kicks.push(id); } });
      return { row: report.accounts[0]!, kicks };
    },
  };
}

describe('a later reply in a conversation the router decided', () => {
  it('is new mail: it waits for the router at the reply\'s delivery, and so does the one after it', async () => {
    const mail = await rig();
    await mail.tick();
    mail.listing.current = [talk(1, Date.now() - 1000)];
    await mail.tick();
    expect(await mail.pending()).toEqual(['inbox:talk-1']);
    await mail.decide();
    expect(await mail.pending()).toEqual([]);
    for (const round of [1, 2]) {
      const at = Date.now() + round * MINUTE;
      mail.listing.current = [talk(1, at, { subject: `RE: Slip 1 (${round})`, from: { address: `other${round}@dock.example.invalid` } })];
      await mail.tick();
      expect(await mail.pending(), `reply ${round}`).toEqual(['inbox:talk-1']);
      const row = (await mail.store.getMessage(ACCOUNT, 'inbox:talk-1'))!;
      expect((await readRouterAreas(mail.home)).openItems!.at(-1)!.source.version).toBe(mailRowDeliveryVersion(row));
      // Decided after the reply was sent.
      const areas = await readRouterAreas(mail.home);
      const item = { source: areas.openItems!.at(-1)!.source, key: `reply-${round}`, sender: 's', subject: 's' };
      await mail.ledger.claim(item, { status: 'not_routed', reason: 'read' }, at + 1000);
      expect(await mail.pending()).toEqual([]);
    }
  });

  it('a reply sent before the decision and fetched after it is new too', async () => {
    const mail = await rig();
    await mail.tick();
    mail.listing.current = [talk(1, Date.now() - 10 * MINUTE)];
    await mail.tick();
    await mail.decide();
    mail.listing.current = [talk(1, Date.now() - 2 * MINUTE, { subject: 'RE: Slip 1' })];
    await mail.tick();
    expect(await mail.pending()).toEqual(['inbox:talk-1']);
    // Not decided yet, a newer one moves the listed item: that newer one is the delivery decided next.
    mail.listing.current = [talk(1, Date.now() - MINUTE, { subject: 'RE: RE: Slip 1' })];
    await mail.tick();
    expect(await followOpenArrivals('personal', { routesFor: (_id, sources) => mail.ledger.getSources(sources) }, mail.home)).toBe(1); // each wake does this first
    expect(await mail.pending()).toEqual(['inbox:talk-1']);
    await mail.decide();
    await mail.tick();
    expect(await mail.pending()).toEqual([]);
    expect((await mail.check()).row).toMatchObject({ missed: 1, entered: 1 }); // talk-0, from before the router's first poll
    expect(await mail.pending()).toEqual(['inbox:talk-0']);
  });

  it('an item an older build listed with no time is measured by its decision', async () => {
    const mail = await rig();
    await mail.tick();
    mail.listing.current = [talk(1, Date.now() - 10 * MINUTE)];
    await mail.tick();
    await updateRouterAreas(mail.home, (file) => ({ ...file, openItems: file.openItems!.map(({ arrivedAt: _gone, ...one }) => one) }));
    await mail.decide();
    mail.listing.current = [talk(1, mail.listing.current[0]!.sentAt!, { attachments: [{ filename: 'slip.pdf', mimeType: 'application/pdf', bytes: 9 }] } as Partial<MailEnvelope>)];
    await mail.tick();
    expect(await mail.pending()).toEqual([]);
    mail.listing.current = [talk(1, Date.now() + MINUTE)];
    await mail.tick();
    expect(await mail.pending()).toEqual(['inbox:talk-1']);
  });

  it('a decided mail whose cached version moves is not new', async () => {
    const mail = await rig();
    await mail.tick();
    await mail.check();
    mail.listing.current = [talk(1, Date.now() - 1000)];
    await mail.tick();
    await mail.decide();
    // The listing now names an attachment: another version of the same delivery.
    mail.listing.current = [talk(1, mail.listing.current[0]!.sentAt!, { attachments: [{ filename: 'slip.pdf', mimeType: 'application/pdf', bytes: 9 }] } as Partial<MailEnvelope>)];
    await mail.tick();
    const { row, kicks } = await mail.check();
    expect(row).toMatchObject({ missed: 0, entered: 0 });
    expect(row.had).toBe(row.saw);
    expect(kicks).toEqual([]);
    expect(await mail.pending()).toEqual([]);
  });
});

describe('mail that reached the cache by another way than the poll', () => {
  it('a folder the person opens hands its new mail to the router: the next poll never lists it as new', async () => {
    const mail = await rig();
    await mail.tick();
    mail.listing.current = [talk(1, Date.now())];
    await mail.sync.refreshMailbox(ACCOUNT, 'inbox');
    expect(await mail.pending()).toEqual(['inbox:talk-1']);
  });

  it('a folder opened before this process\'s first poll hands over what arrived while Walnut was down, never the old mail', async () => {
    const mail = await rig();
    await mail.store.upsertMailbox({ accountId: ACCOUNT, mailboxId: 'inbox', name: 'Inbox', role: 'inbox', unread: 0, total: 0 });
    await mail.store.setMailboxCursor(ACCOUNT, 'inbox', 'c0', Date.now() - 30 * MINUTE);
    mail.listing.current = [talk(1, Date.now() - 10 * MINUTE), talk(2, Date.now() - 5 * HOUR)];
    await mail.sync.refreshMailbox(ACCOUNT, 'inbox');
    expect(await mail.pending()).toEqual(['inbox:talk-1']);
  });

  it('a folder that reset while it was opened hands over none of the old mail it lists again', async () => {
    const mail = await rig();
    await mail.tick();
    mail.listing.current = [talk(1, Date.now() - 2 * HOUR), talk(2, Date.now())];
    mail.reset.next = true;
    await mail.sync.refreshMailbox(ACCOUNT, 'inbox');
    expect(await mail.pending()).toEqual([]);
    expect((await mail.check()).row.entered).toBeGreaterThan(0); // its last days still come in by the check
  });

  it('a mail the unread refresh rewrites while its arrival is on its way still enters', async () => {
    const mail = await rig();
    await mail.tick();
    const real = mail.service.ingestPage.bind(mail.service);
    mail.service.ingestPage = async (account, page) => {
      const out = await real(account, page);
      // The unread answer lands right after the poll wrote the row, before the intake reads it.
      await real(account, page.map((one) => ({ ...one, subject: `${one.subject} (decoded)` })));
      return out;
    };
    mail.listing.current = [talk(1, Date.now())];
    await mail.tick();
    expect(await mail.pending()).toEqual(['inbox:talk-1']);
  });
});

describe('the hourly check finds what every other way lost', () => {
  it('a mail written past the intake (a restart, a path nobody listed) enters once, and the router is woken', async () => {
    const mail = await rig();
    await mail.tick();
    await mail.service.ingestPage(ACCOUNT, [talk(1, Date.now() - 2 * HOUR), talk(2, Date.now() - 3 * HOUR)]);
    expect(await mail.pending()).toEqual([]);
    const first = await mail.check();
    // The backfilled mail of the first sync (talk-0) had no decision either.
    expect(first.row).toMatchObject({ saw: 3, had: 0, missed: 3, entered: 3 });
    expect(first.kicks).toEqual(['personal']);
    expect(await mail.pending()).toEqual(['inbox:talk-0', 'inbox:talk-1', 'inbox:talk-2']);
    expect((await mail.check()).row).toMatchObject({ saw: 3, had: 3, missed: 0, entered: 0 });
    await mail.decide();
    expect((await mail.check()).row).toMatchObject({ saw: 3, had: 3, missed: 0, entered: 0 });
  });

  it('a late mailing-list mail the labeler sorted as not important is recorded as not routed at once, and wakes nobody', async () => {
    const mail = await rig();
    await mail.tick();
    await mail.decide();
    await mail.check();
    await mail.decide();
    const sent = Date.now() - 2 * LATE_MAIL_MS;
    await mail.service.ingestPage(ACCOUNT, [talk(1, sent)]);
    const recent = mailRouterRecent({
      listMailboxes: (account) => mail.store.listMailboxes(account),
      messagesArrivedIn: async (...args) => (await mail.store.messagesArrivedIn(...args)).map((row) => (row.message_id === 'inbox:talk-1' ? { ...row, sort_reason: 'ai', sort_group: 'u:newsletters', payload: JSON.stringify({ listUnsubscribe: { listId: 'dock.example.invalid' } }) } : row)),
    }, mail.home);
    const kicks: string[] = [];
    const report = await reconcileArea('personal', {
      home: mail.home, now: () => Date.now() + 10 * MINUTE, kick: async (id) => { kicks.push(id); },
      recent: async (_kind, account, since, until) => (await recent(account, since, until)).map(({ kind, account: at, message, version, ...rest }) => ({ source: { kind, account: at, message, version }, labels: [], ...rest })),
    });
    expect(report.accounts[0]).toMatchObject({ missed: 1, entered: 1, noise: 1 });
    expect(kicks).toEqual([]);
    expect(await mail.pending()).toEqual([]);
    const row = (await mail.store.getMessage(ACCOUNT, 'inbox:talk-1'))!;
    const route = await mail.ledger.getSource({ kind: 'mail', account: ACCOUNT, message: row.message_id, version: mailRowDeliveryVersion(row) });
    expect(route).toMatchObject({ status: 'not_routed', byTaskId: 'router-p', reason: expect.stringContaining('mailing-list mail') });
  });

  it('a reply a topic took stays in that topic', async () => {
    const mail = await rig();
    await mail.tick();
    await mail.decide();
    await mail.check();
    await mail.decide();
    await mail.service.ingestPage(ACCOUNT, [
      talk(1, Date.now() - HOUR, { rfcMessageId: '<slip-1@dock.example.invalid>' }), talk(2, Date.now() - HOUR),
    ]);
    await createTopicMailState(topicMailStateFile(mail.home)).update((state) => {
      state.seen.push(topicMailSeenKey(ACCOUNT, 'slip-1@dock.example.invalid', 'other-handle'), topicMailSeenKey(ACCOUNT, 'talk-2', 'inbox:talk-2'));
    });
    expect((await mail.check()).row).toMatchObject({ missed: 0, entered: 0 });
    expect(await mail.pending()).toEqual([]);
  });

  it('a mail with no date of its own counts from when it was received', () => {
    expect(mailSentAt({ sent_at: 0, received_at: 500 })).toBe(500);
    expect(mailSentAt({ sent_at: 900, received_at: 500 })).toBe(500);
    expect(mailSentAt({ sent_at: 400, received_at: 500 })).toBe(400);
    expect(mailSentAt({ sent_at: 400, received_at: null })).toBe(400);
  });

  it('late noise takes both records: the labeler said not important, and a list or bulk header', () => {
    const now = Date.now();
    const list = { listUnsubscribe: { listId: 'dock.example.invalid' } };
    const row = (over: Record<string, unknown> = {}, payload: unknown = list, age = LATE_MAIL_MS) => ({
      sort_reason: 'ai', sort_group: 'u:anything', payload: JSON.stringify(payload), received_at: now - age, sent_at: now - age, ...over,
    });
    expect(lateNoiseReason(row(), now)).toContain('mailing-list mail');
    expect(lateNoiseReason(row({}, { bulkHeaders: { precedence: 'bulk' } }), now)).toContain('mailing-list mail');
    expect(lateNoiseReason(row({}, list, LATE_MAIL_MS - 1), now)).toBeUndefined();
    // Not important, with no such header (a bill, an invitation, an alert): its router reads it.
    expect(lateNoiseReason(row({}, { bulkHeaders: { autoSubmitted: 'auto-generated' } }), now)).toBeUndefined();
    // A list mail the labeler found important, or never read.
    expect(lateNoiseReason(row({ sort_group: 'important' }), now)).toBeUndefined();
    expect(lateNoiseReason(row({ sort_reason: 'builtin:list' }), now)).toBeUndefined();
  });
});

describe('mail missed before the check looked', () => {
  it('the hourly check starts at its first run and looks back no further, then keeps that start until a week passes', async () => {
    const mail = await rig();
    await mail.tick();
    await mail.service.ingestPage(ACCOUNT, [talk(1, Date.now() - 2 * HOUR)]);
    const start = Date.now();
    const run = async (now: number) => { await reconcileIfDue('personal', { home: mail.home, now: () => now, kick: async () => undefined }); return (await readReconcileReport('personal', mail.home))!.accounts[0]!; };
    expect(await run(start)).toMatchObject({ saw: 0, entered: 0, sinceMs: start });
    expect(await mail.pending()).toEqual([]);
    await mail.service.ingestPage(ACCOUNT, [talk(2, start + MINUTE)]);
    expect(await run(start + 2 * HOUR)).toMatchObject({ saw: 1, missed: 1, entered: 1, sinceMs: start });
    expect(await mail.pending()).toEqual(['inbox:talk-2']);
    expect((await run(start + 8 * 24 * HOUR)).sinceMs).toBe(start + 24 * HOUR);
  });

  it('a catch-up names it first, records what was handled, and lets the rest in some at a time, oldest first', async () => {
    const mail = await rig();
    await mail.tick();
    await mail.service.ingestPage(ACCOUNT, [1, 2, 3, 4].map((n) => talk(n, Date.now() - (n + 5) * HOUR)));
    const kicks: string[] = [];
    const go = async (over: Partial<RouterCatchUp> = {}) => (await catchUpArea('personal', { sinceMs: Date.now() - 20 * 24 * HOUR, ...over }, {
      home: mail.home, now: () => Date.now() + 10 * MINUTE, kick: async (id) => { kicks.push(id); },
    }))!;
    const seen = await go({ dryRun: true });
    expect(seen.accounts[0]).toMatchObject({ saw: 5, missed: 5, entered: 0 });
    expect(seen.missing.map((one) => one.source.message).sort()).toEqual([0, 1, 2, 3, 4].map((n) => `inbox:talk-${n}`));
    expect(await mail.pending()).toEqual([]);
    const key = (n: number) => catchUpKey({ kind: 'mail', account: ACCOUNT, message: `inbox:talk-${n}` });
    const only = await go({ limit: 0, handled: new Map([[key(4), { reason: 'Handed over by hand.', at: Date.now() }], [key(3), { reason: 'Handed over by hand.', at: Date.now() - 9 * HOUR }]]) });
    expect(only.accounts[0]).toMatchObject({ missed: 5, entered: 1, noise: 1 });
    expect(kicks).toEqual([]);
    expect(await mail.pending()).toEqual([]);
    const row = (await mail.store.getMessage(ACCOUNT, 'inbox:talk-4'))!;
    expect(await mail.ledger.getSource({ kind: 'mail', account: ACCOUNT, message: row.message_id, version: mailRowDeliveryVersion(row) }))
      .toMatchObject({ status: 'not_routed', reason: 'Handed over by hand.' });
    expect((await go({ limit: 2 })).accounts[0]).toMatchObject({ missed: 4, entered: 2 });
    expect(await mail.pending()).toEqual(['inbox:talk-2', 'inbox:talk-3']);
    expect(kicks).toEqual(['personal']);
    expect((await go({ limit: 9 })).accounts[0]).toMatchObject({ missed: 2, entered: 2 });
    expect((await go({ limit: 9 })).accounts[0]).toMatchObject({ missed: 0, entered: 0 });
    // Never over the hourly check's own report.
    expect(await readReconcileReport('personal', mail.home)).toBeNull();
  });
});

describe('what would only be recorded never reaches the router by accident', () => {
  const lateNews = async (settle: 'paused' | 'fails') => {
    const mail = await rig();
    await mail.tick();
    await mail.service.ingestPage(ACCOUNT, [talk(1, Date.now() - 5 * HOUR)]);
    const pause = (paused: boolean) => updateRouterAreas(mail.home, (file) => ({ ...file, routers: file.routers.map((one) => ({ ...one, paused })) }));
    if (settle === 'paused') await pause(true);
    const handled = new Map([0, 1].map((n) => [catchUpKey({ kind: 'mail', account: ACCOUNT, message: `inbox:talk-${n}` }), { reason: 'Handed over by hand.', at: Date.now() }] as const));
    const go = async (over = {}) => (await catchUpArea('personal', { sinceMs: Date.now() - 48 * HOUR, handled }, { home: mail.home, now: () => Date.now() + 10 * MINUTE, kick: async () => undefined, ...over }))!.accounts[0]!;
    return { mail, pause, go };
  };

  it('a paused router: it stays missed, and is recorded once the router runs', async () => {
    const { mail, pause, go } = await lateNews('paused');
    expect(await go()).toMatchObject({ missed: 2, entered: 0 });
    await pause(false);
    expect(await mail.pending()).toEqual([]);
    expect(await go()).toMatchObject({ missed: 2, entered: 2, noise: 2 });
    expect(await mail.pending()).toEqual([]);
  });

  it('a record that failed: it is taken off again and found by the next check', async () => {
    const { mail, go } = await lateNews('fails');
    expect(await go({ settleNoise: async () => { throw new Error('the ledger is busy'); } })).toMatchObject({ missed: 2, entered: 0 });
    expect(await mail.pending()).toEqual([]);
    expect(await go()).toMatchObject({ missed: 2, entered: 2, noise: 2 });
  });

  it('a check that could not ask the mail source keeps when it first looked', async () => {
    const mail = await rig();
    await mail.tick();
    const start = Date.now();
    const run = (now: number, over = {}) => reconcileIfDue('personal', { home: mail.home, now: () => now, kick: async () => undefined, ...over });
    await run(start);
    await mail.service.ingestPage(ACCOUNT, [talk(1, start + 30 * MINUTE)]);
    // Another kind's check while the mail plugin reloads.
    await updateRouterAreas(mail.home, (file) => ({ ...file, areas: file.areas.map((one) => ({ ...one, sources: [...one.sources, { kind: 'slack' as const, account: 'T0MARINA' }] })), accountBindings: [...file.accountBindings!, { kind: 'slack' as const, account: 'T0MARINA', areaId: 'personal', boundAt: 1 }] }));
    await run(start + 61 * MINUTE, { hasRecent: (kind: string) => kind === 'slack', enabled: async () => true, recent: async () => [] });
    expect((await readReconcileReport('personal', mail.home))!.accounts.map((one) => one.kind)).toEqual(['slack']);
    await run(start + 3 * HOUR);
    expect((await readReconcileReport('personal', mail.home))!.accounts[0]).toMatchObject({ missed: 1, entered: 1, sinceMs: start });
    expect(await mail.pending()).toEqual(['inbox:talk-1']);
  });
});

describe('guard: every source of the router is compared with its own record', () => {
  // A kind that registers without recent() can lose items with nobody told: give it one, or say here why not.
  const NO_RECENT: Partial<Record<(typeof ROUTER_SOURCE_KINDS)[number], string>> = {};

  it('each kind has a recent() in src and the hourly check runs for it', async () => {
    const read = async (rel: string) => await fsp.readFile(path.resolve(__dirname, '../..', rel), 'utf8');
    const mail = await rig();
    expect(mail.home && hasRouterRecent('mail')).toBe(true);
    expect(await read('src/integrations/mail/index.ts')).toMatch(/recent: mailRouterRecent\(/);
    const reconcile = await read('src/core/router/reconcile.ts');
    expect(reconcile).not.toMatch(/kind !== 'mail'/);
    for (const kind of ROUTER_SOURCE_KINDS) {
      if (NO_RECENT[kind] || kind === 'mail') continue;
      // Chat kinds come from store plugins; the check asks each through the same adapter hook.
      expect(await read('src/core/router/plugin-intake.ts'), kind).toMatch(new RegExp(`${kind}: '`));
    }
  });
});
