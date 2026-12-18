/**
 * A read flag this console set is not undone by a server answer read before the write landed.
 *
 * The bug this pins (2026-12-18, mail-grouping.spec.ts "opening an unread Important mail"): the person
 * opens an unread mail, its row turns read at the click and the write goes out. Two ways the console
 * then put the mail back as unread:
 *
 * - THE ROW. The first write failed (not reached: tried again 2 s later). A list read during that
 *   wait (a sync event, a group changing) came back from before the write, saying unread, and was
 *   installed verbatim. The retry stops once the row no longer reads as read, so it never ran and
 *   the mail stayed unread at the provider. `mail-flag-hold.ts` holds the flag over every answer
 *   whose request started before the write was confirmed.
 * - THE COUNT. The write landed; the server's next `groups-changed` reads All Inboxes and each
 *   account's inbox again, one request each. The first to answer (an account's inbox) retired the
 *   optimistic -1 for EVERY view, while All Inboxes still drew its answer from before the write:
 *   its Important count went 13, 14, 13. The -1 now stays per view until that view's own answer
 *   counts it.
 *
 * Only the API layer is replaced. The last case is the class ratchet: every place in the mail app
 * that reads mail rows from the server passes them through `withHeldFlags`, or is listed with why
 * its rows are never drawn.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { MailMessageDto } from '../../web/src/api/mail';
import type { MailGroupsResponse, MailGroupsScope } from '../../web/src/api/mail-groups';

const api = vi.hoisted(() => ({
  getMailGroups: vi.fn(),
  getMailGroupsSummary: vi.fn(),
  listMailMessages: vi.fn(),
  markMailMessageRead: vi.fn(),
}));

vi.mock('@/api/mail-groups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../web/src/api/mail-groups')>()),
  getMailGroups: api.getMailGroups,
  getMailGroupsSummary: api.getMailGroupsSummary,
}));
vi.mock('@/api/mail', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../web/src/api/mail')>()),
  listMailMessages: api.listMailMessages,
  markMailMessageRead: api.markMailMessageRead,
}));

import { confirmFlag, holdFlag, withHeldFlags } from '../../web/src/apps/mail/mail-flag-hold';
import { groupedNumbers } from '../../web/src/apps/mail/mail-groups-live';
import { IMPORTANT_ID, groupedRowOf, loadGroupPage, loadGroups, viewState } from '../../web/src/apps/mail/mail-groups-store';
import { markReadIfAllowed } from '../../web/src/apps/mail/mail-read-flag';
import { SEEN, __resetMailStore, patch } from '../../web/src/apps/mail/mail-store';

const ACCOUNT = 'fake:ferry';
const OTHER = 'fake:marina';
const ALL: MailGroupsScope = { role: 'inbox' };
const FERRY: MailGroupsScope = { accountId: ACCOUNT, mailboxId: 'INBOX' };

function mail(seen: boolean, messageId = 'INBOX:31:203', accountId = ACCOUNT): MailMessageDto {
  return {
    messageId, accountId, mailboxId: 'INBOX', rfcMessageId: `<${messageId}@example.invalid>`,
    from: { name: 'Dock Office', address: 'dock@ferry.example.invalid' }, to: [{ address: 'me@example.invalid' }],
    subject: 'Berth change', snippet: 'Your berth moves to C4', sentAt: 1_730_000_000_000,
    flags: seen ? [SEEN] : [], attachments: [], hasBody: true,
    sort: { group: IMPORTANT_ID, label: 'Important', reason: 'rule', why: 'A person writing to you' },
    senderKey: 'dock@ferry.example.invalid',
  } as MailMessageDto;
}

function groups(importantUnread: number): MailGroupsResponse {
  return {
    rulesRev: 'r1', seq: 1, ai: { state: 'off', pending: 0 },
    important: { total: 40, unread: importantUnread },
    cachedTotal: 100, cachedUnread: importantUnread, providerTotal: 100, providerUnread: importantUnread,
    groups: [],
  } as MailGroupsResponse;
}

function page(rows: MailMessageDto[]) {
  return { messages: rows, nextBefore: undefined };
}

const seenInPage = () => groupedRowOf(mail(false))?.flags.includes(SEEN);
const importantUnread = (scope: MailGroupsScope) => groupedNumbers(viewState(scope))!.importantUnread;

/** One answer the test hands over when it wants, so the order of answers is the test's. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_760_000_000_000);
  for (const one of Object.values(api)) one.mockReset();
  __resetMailStore();
  patch({
    loaded: true,
    providers: [{ id: 'fake', label: 'Fake', capabilities: { markRead: true, send: true }, setupFields: [] }] as never,
    providersKnown: true,
  });
});

afterEach(() => {
  __resetMailStore();
  vi.useRealTimers();
});

describe('a list answer read before the write landed', () => {
  it('keeps the opened mail read, and the retry still runs and lands', async () => {
    api.getMailGroups.mockResolvedValue(groups(14));
    api.listMailMessages.mockResolvedValue(page([mail(false)]));
    await loadGroups(ALL);
    await loadGroupPage(ALL, IMPORTANT_ID, '', 'first');
    expect(seenInPage()).toBe(false);
    // The click comes later than those reads, as it does on screen.
    await vi.advanceTimersByTimeAsync(1_000);

    // The first write is not reached; the second lands.
    api.markMailMessageRead
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValueOnce({ ok: true, message: mail(true) });
    await markReadIfAllowed(mail(false));
    expect(seenInPage()).toBe(true);
    expect(importantUnread(ALL)).toBe(13);

    // During the 2 s wait a refresh of Important answers from before the write: still unread there.
    await vi.advanceTimersByTimeAsync(500);
    await loadGroupPage(ALL, IMPORTANT_ID, '', 'first');
    expect(seenInPage()).toBe(true);
    expect(importantUnread(ALL)).toBe(13);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(api.markMailMessageRead).toHaveBeenCalledTimes(2);
    expect(seenInPage()).toBe(true);
  });

  it('lets an answer read after the write was confirmed decide, whatever it says', async () => {
    // Confirmed, then another device marks it unread again: the newer answer is the truth.
    holdFlag(mail(false), true);
    confirmFlag(mail(false), true);
    const before = Date.now() - 1;
    expect(withHeldFlags([mail(false)], before)[0]!.flags).toContain(SEEN);
    vi.advanceTimersByTime(10);
    expect(withHeldFlags([mail(false)], Date.now())[0]!.flags).not.toContain(SEEN);
    // And the hold is gone with it: an even older answer arriving late no longer gets it either.
    expect(withHeldFlags([mail(false)], before)[0]!.flags).not.toContain(SEEN);
  });

  it('keeps the newest intent: read then unread holds unread over an old answer that said read', () => {
    holdFlag(mail(false), true);
    holdFlag(mail(false), false);
    confirmFlag(mail(false), true);
    expect(withHeldFlags([mail(true)], Date.now())[0]!.flags).not.toContain(SEEN);
  });

  it('leaves other rows and the other account alone, and returns the same array when nothing moves', () => {
    holdFlag(mail(false), true);
    const rows = [mail(false, 'INBOX:31:204'), mail(false, 'INBOX:31:203', OTHER)];
    expect(withHeldFlags(rows, Date.now())).toBe(rows);
  });
});

describe('the Important count after the write landed', () => {
  it('stays down while All Inboxes still draws its answer from before the write', async () => {
    api.getMailGroups.mockImplementation(async (scope: MailGroupsScope) => groups('role' in scope ? 14 : 2));
    api.listMailMessages.mockResolvedValue(page([mail(false)]));
    await loadGroups(ALL);
    await loadGroups(FERRY);
    await loadGroupPage(ALL, IMPORTANT_ID, '', 'first');
    await vi.advanceTimersByTimeAsync(1_000);

    api.markMailMessageRead.mockResolvedValueOnce({ ok: true, message: mail(true) });
    await markReadIfAllowed(mail(false));
    await vi.advanceTimersByTimeAsync(0);
    expect(importantUnread(ALL)).toBe(13);
    expect(importantUnread(FERRY)).toBe(1);

    // `groups-changed`: both views are read again; the account's answer lands first.
    await vi.advanceTimersByTimeAsync(1_000);
    const all = deferred<MailGroupsResponse>();
    api.getMailGroups.mockImplementation(async (scope: MailGroupsScope) => ('role' in scope ? all.promise : groups(1)));
    const allRead = loadGroups(ALL, true);
    await loadGroups(FERRY, true);
    expect(importantUnread(FERRY)).toBe(1);
    expect(importantUnread(ALL)).toBe(13);

    all.resolve(groups(13));
    await allRead;
    expect(importantUnread(ALL)).toBe(13);
    expect(importantUnread(FERRY)).toBe(1);
  });
});

// ── the class: every server read of mail rows goes through the hold ──

const MAIL_DIR = join(import.meta.dirname, '../../web/src/apps/mail');
const READERS = /\b(listMailMessages|searchMail|readMailMessage)\(/;
/** Reads whose rows are never drawn as a message, so no flag of theirs reaches the screen. */
const NOT_DRAWN: Record<string, string> = {
  'mail-actions.ts:loadMessageBodyForQuote': 'reads only the body, to quote it in a reply',
  'compose/compose-actions.ts:readMailMessage': 'reads only the body, for the composer',
  'mail-groups-store.ts:groupSampleRows': 'sample rows that seed a filter form, never listed',
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe('every mail row read from the server passes through withHeldFlags', () => {
  it('has no reader that installs server rows verbatim', () => {
    const offenders: string[] = [];
    const exempt = new Set<string>();
    for (const path of sources(MAIL_DIR)) {
      const rel = path.slice(MAIL_DIR.length + 1);
      const lines = readFileSync(path, 'utf8').split('\n');
      lines.forEach((line, index) => {
        if (!READERS.test(line) || /^\s*(\*|\/\/|import)/.test(line)) return;
        const window = lines.slice(Math.max(0, index - 30), index + 1).join('\n');
        const owner = [...window.matchAll(/function (\w+)\(/g)].pop()?.[1] ?? '';
        const name = line.match(READERS)![1]!;
        const key = NOT_DRAWN[`${rel}:${owner}`] ? `${rel}:${owner}` : NOT_DRAWN[`${rel}:${name}`] ? `${rel}:${name}` : '';
        if (key) { exempt.add(key); return; }
        const after = lines.slice(index, index + 16).join('\n');
        if (!/withHeldFlags?\(/.test(after)) offenders.push(`${rel}:${index + 1} ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
    // A listed reader that no longer exists is a stale entry, not a pass.
    expect([...exempt].sort()).toEqual(Object.keys(NOT_DRAWN).sort());
  });
});
