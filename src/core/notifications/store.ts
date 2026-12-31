/**
 * Unified notification store — durable feed behind the notification center.
 *
 * Walnut surfaces transient toasts (cron finished, permission needed, task
 * errors) AND a persistent feed in the notification center. This module owns the
 * durable side: persistent notifications accumulate into WALNUT_HOME/
 * notifications.json so the feed + unread count survive a refresh / restart.
 *
 * Pattern mirrors observability/incidents.ts: a module-level singleton guarded by
 * an in-process write lock, a bounded most-recent-N store, and a .backup safety
 * net before a non-empty → empty overwrite. Ephemeral toasts (sort hints, audio
 * errors) never reach this store — they live only in the frontend toaster.
 */

import { applyMask, keepMasked, type MaskedStore } from '../credential-originals.js';
import fs from 'node:fs';
import path from 'node:path';
import { WALNUT_HOME } from '../../constants.js';
import { readJsonFile, updateJsonFile } from '../../utils/fs.js';
import { withFileLock } from '../../utils/file-lock.js';
import { readJsonFileKept } from '../../utils/json-kept.js';
import { log } from '../../logging/index.js';
import { conditionKeysOf } from './route-condition.js';
import { WRITER_ORIGIN, type NotificationOrigin } from './origin.js';
import { isHealthNotice, type NeedsYou } from './audience.js';
import { reportOwnCards as reportToMirror, type OwnCardChange } from './mirror.js';
import { isCompanion } from '../server-role.js';
import { dismissalKeys, dismissalOf, endDismissals, liveDismissals, type DismissedCondition } from './dismissed-conditions.js';

export type { NotificationOrigin } from './origin.js';

/**
 * notifications.json lives next to incidents.json / sessions.json under WALNUT_HOME.
 * The cloud companion keeps its own cards in cache/ instead (never git; stage 4d
 * of docs/plan/walnut-companion-unified-replica.md): the data dir's file there is
 * the Mac's, brought by git sync and never staged by the box, and the box's cards
 * reach the Mac through the relay (mirror.ts, companion-cards.ts).
 */
const ON_COMPANION = isCompanion();
const SHARED_NOTIFICATIONS_FILE = path.join(WALNUT_HOME, 'notifications.json');
const NOTIFICATIONS_FILE = ON_COMPANION
  ? path.join(WALNUT_HOME, 'cache', 'companion-notifications.json')
  : SHARED_NOTIFICATIONS_FILE;
/** The file this server's store reads and writes (the companion's own, on the companion). */
export const NOTIFICATIONS_STORE_FILE = NOTIFICATIONS_FILE;

/** The companion's writes go to the Mac (mirror.ts); the Mac's own stay here. */
function reportOwnCards(changes: OwnCardChange[]): void {
  if (ON_COMPANION) reportToMirror(changes);
}
/** Keep the feed bounded — most-recent N. Older notifications drop off the tail. */
const MAX_NOTIFICATIONS = 200;

/** Persistent kinds that can land in the feed. Ephemeral kinds never persist.
 *  'letter' is the Human Inbox envelope: a notification whose BODY is a document
 *  living in its own durable store (src/core/human-inbox/), so the record here
 *  carries only the envelope + `letterId`. It behaves differently from every
 *  other kind in two deliberate ways — it is exempt from mark-all-read, and the
 *  200-cap evicts ordinary records before it (see withStore).
 *
 *  'reminder' is a plugin's timed prompt (a stand-up nudge, a focus block ending):
 *  it toasts long, chimes, and carries up to three `actions` the human answers it
 *  with. A re-fire REPLACES the previous record (replaceNotification) instead of
 *  being deduped away, and its producer retires it with removeNotification. */
export type NotificationKind = 'permission' | 'cron' | 'operation-error' | 'skill' | 'hook' | 'letter' | 'reminder';
export type NotificationSeverity = 'info' | 'success' | 'warning' | 'error';

export interface NotificationRecord {
  id: string;
  kind: NotificationKind;
  severity: NotificationSeverity;
  title: string;
  body?: string;
  timestamp: number;
  read: boolean;
  /** Stable identity for de-duplication (e.g. `perm:<requestId>`). */
  dedupKey: string;
  /** Optional deep-link target the UI can navigate to (e.g. a session). */
  sessionId?: string;
  /** Optional deep-link target for task-producing notifications (e.g. cron). */
  taskId?: string;
  /** How the notification ended, if it did.
   *  Permission: 'allowed' / 'denied' (a human answered) or 'expired' = nobody
   *  ever answered and nobody ever can (session died, the CLI withdrew the ask,
   *  or a newer request superseded it).
   *  operation-error: 'recovered' = the underlying operation succeeded again, so
   *  the condition this error described is gone (see recoverNotifications), or
   *  'expired' = nothing can ever recover it (the session it belongs to is dead,
   *  or the record predates recoveryKey entirely). The UI labels an expired ERROR
   *  "Stale" — an expired PERMISSION "Session ended". */
  resolved?: 'allowed' | 'denied' | 'expired' | 'recovered';
  /** When `resolved` was stamped (epoch ms) — the retention clock for the
   *  settled-receipt prune. Absent on records settled before this landed;
   *  the prune falls back to the occurrence timestamp for those. */
  resolvedAt?: number;

  /** operation-error only — WHICH condition this error is about, so a later
   *  success can retire it. An error notification describes a CONDITION (plugin
   *  auth expired, git auto-commit failing, backup failing, disk full) and
   *  conditions recover; without this the feed was fire-and-forget and a wall of
   *  red stayed forever after the user fixed the cause. Shapes in use:
   *  `plugin:<id>`, 'git', 'git:compaction', 'backup', 'disk',
   *  `route:<METHOD> <path>`, `session:<sid>`, `task:<id>`, 'server-lifecycle',
   *  `bus:<subscriber>:<event>`, 'task-db-writers'. */
  recoveryKey?: string;

  /** operation-error only — the ROOT CAUSE this error shares with otherwise
   *  unrelated conditions (see src/core/notifications/error-cause.ts). Shapes:
   *  `host:<alias>` — the host's SSH/daemon link is down. One cause fans out
   *  into many recoveryKeys (`task:…`, `route:…`, `session:…`); this key is what
   *  lets ONE recovery signal (the daemon reconnecting) retire all of them, and
   *  what the UI groups by while they're firing. */
  causeKey?: string;

  /** operation-error only — the Walnut that observed this failure, when it was
   *  not the primary. A card the cloud companion writes shows up on the Mac (its
   *  cards ride the relay since stage 4d, mirror.ts; 2026-10-03: a Slack plugin the
   *  companion's older build could not load read as a Mac failure, while Slack
   *  on the Mac was fine). A recovery signal is scoped to the instance that saw
   *  it: a plugin loading cleanly on the Mac says nothing about the companion,
   *  so recoverNotifications retires only same-origin cards. Follows the LATEST
   *  occurrence on a fold, like causeKey. Absent = written by the primary. */
  origin?: NotificationOrigin;

  /** operation-error only — the FAMILY this error belongs to ('Sessions', 'API',
   *  'Data & Sync', a plugin's display name, …), derived at write time by
   *  src/core/notifications/humanize.ts. The Errors rail groups by it, so three
   *  failures of one plugin read as one problem instead of three unrelated
   *  cards. Derived server-side (not in the panel) so the iOS app and /api/v1
   *  consumers get the same grouping. Absent on records written before this
   *  landed — the frontend re-derives those from `recoveryKey`. */
  category?: string;

  /** operation-error only — the RAW technical line (the old `[subsystem] {json}`
   *  body, a stack, the producer's own wording), shown behind a "Details"
   *  toggle. `body` is now the humanized one-sentence message; this is where the
   *  detail a developer needs went, instead of being the primary body a user
   *  cannot read. Capped like `body`. */
  detail?: string;

  /** operation-error only — the ONE thing the human can do about this card,
   *  when the producer knows it (a plugin whose credential died → "Sign in" →
   *  its Settings row). Without it the UI's only deep link is the session, and
   *  a plugin failure has none. `to` is a console route; the iOS app maps it. */
  action?: NotificationAction;

  /** The buttons this record offers, primary first, at most three. Authoritative
   *  over `action` when present (clients fall back to `action` otherwise). The
   *  plugin API stamps `pluginId`, so ops and dialogs always belong to its owner. */
  actions?: NotificationButton[];

  // ── Permission detail (so the feed can render + answer a request itself) ──
  /** Permission: the provider's request id. First-class instead of parsed back out of dedupKey. */
  requestId?: string;
  /** Permission: the tool asking for approval. */
  toolName?: string;
  /** Permission: COMPACTED tool input (see permission-detail.ts) — enough to render, bounded in size. */
  input?: Record<string, unknown>;
  /** Permission: the provider's decision reason, when it supplied one. */
  reason?: string;
  /** Permission (ACP): the option list the adapter offered. */
  acpOptions?: Array<{ optionId?: string; kind?: string; name?: string; detail?: string; takesNote?: boolean; savedTo?: string }>;

  // ── Shared enrichment: enough context to act without opening the session ──
  /** Resolved hostname / host alias of the session this notification came from. */
  host?: string;
  /** Friendly label for the session (task title > session title > description > slug). */
  sessionTitle?: string;
  /** Project the session/task belongs to. */
  project?: string;

  /** kind 'letter' only — the Human Inbox letter this envelope points at. The
   *  document, thread and the canonical read/pin/archive state live in the letter
   *  store; this record exists so a letter shows up on the bell with everything
   *  else. `dedupKey` is `letter:<letterId>`. */
  letterId?: string;

  // ── Occurrence folding (upsertNotification) ──
  /** Occurrences folded into this record. Absent = 1.
   *  On an operation-error card: how many times the cause CAME BACK (a fold
   *  after the card was recovered or expired). A cause that keeps failing
   *  while its card is open is one occurrence however long it lasts; only
   *  `lastTimestamp` moves. Other kinds count every fold. */
  count?: number;
  /** Latest occurrence (epoch ms). `timestamp` stays first-seen. */
  lastTimestamp?: number;
  /** operation-error only — every occurrence the producer reported, open or not
   *  (at most one a minute per card: the producers' own storm absorbers). The
   *  number Walnut Health shows; `count` stays the bell's "came back" fold. */
  occurrences?: number;

  // ── Audience (audience.ts) ──
  /** operation-error only — why the person must see this error. Absent: it is
   *  Walnut's to fix and shows in Walnut Health only (audienceOf). Follows the
   *  latest occurrence. */
  needsYou?: NeedsYou;

  // ── Repair (operation-error only) ──
  /** The coding session "Ask AI to fix" started for this error (routes/
   *  notifications.ts). Survives folds: a re-fire is the same problem, and the
   *  session working on it is still the place to go. */
  fix?: NotificationFix;
}

export interface NotificationFix {
  taskId: string;
  sessionId?: string;
  startedAt: number;
}

export interface NotificationAction {
  /** Button text ("Sign in", "Open Settings"). */
  label: string;
  /** Console route, e.g. `/apps?plugin=<id>`. */
  to: string;
}

/** One entry of `actions`: a console link, a plugin op, the owner's local dialog slot, or a call of Walnut's own API
 *  (`call`: a POST of `args` to `path`, which Walnut itself wrote into the record: the person's own click on a Health
 *  item, e.g. "I checked, start again" for the solo send ledger; a plugin never makes one).
 *  `expiresAt` (epoch ms): the button means something only until then; clients leave it out
 *  after (the notice reads as history). A record without one keeps its buttons. */
export type NotificationButton = (
  | { kind: 'navigate'; label: string; to: string }
  | { kind: 'call'; label: string; path: string; args?: Record<string, unknown> }
  | { kind: 'op'; label: string; pluginId: string; op: string; args?: Record<string, unknown> }
  | { kind: 'dialog'; label: string; pluginId: string; slot: string; args?: Record<string, unknown> }
) & { expiresAt?: number };

interface NotificationsStore {
  version: 1;
  notifications: NotificationRecord[];
  /** Error cards dismissed while still failing (dismissed-conditions.ts). An older
   *  build reads past this field and writes it back unchanged. */
  dismissed?: DismissedCondition[];
}

/** Fields a caller supplies; id/timestamp/read are stamped here unless given. */
export type NewNotification = Omit<NotificationRecord, 'id' | 'timestamp' | 'read'> &
  Partial<Pick<NotificationRecord, 'id' | 'timestamp' | 'read'>>;

// ── Writes asked so far ──

let writesAsked: Promise<unknown> = Promise.resolve();

/** Counted among the writes a listing waits for (listNotifications). */
function asked<T>(write: Promise<T>): Promise<T> {
  writesAsked = Promise.allSettled([writesAsked, write]);
  return write;
}

// ── Read / Write ──
//
// notifications.json has multiple writer modules (this store's callers span
// chat-history, the log-error bridge, routes) and can be
// touched from more than one process, so ALL read-modify-write cycles go
// through updateJsonFile (cross-process file lock + fresh read + atomic write).
// It takes this process's changes in the order they were asked, and those that wait together share
// one write: nothing queues them one by one on top (2026-12-31: a queue here made each of the 50
// hosts that connect at a start replace the 160 KB file for its own card).

function emptyStore(): NotificationsStore {
  return { version: 1, notifications: [] };
}

/** Validate the on-disk shape; wrong version / corrupt shape → fresh store. */
function normalizeStore(raw: unknown): NotificationsStore {
  const parsed = raw as NotificationsStore | null;
  if (parsed?.version !== 1 || !Array.isArray(parsed?.notifications)) return emptyStore();
  return parsed;
}

/**
 * The companion's first use of its own file: its error cards in the data dir's
 * file (written there before 4d, the box's `origin: 'replica'` cards) come along,
 * so their lifecycle (a recovery, an expiry) still runs here and reaches the Mac.
 * Nothing else: the rest of that file is the Mac's. Once per process, never throws.
 */
let seeded: Promise<void> | null = null;
/** One seeding every read and write waits for: a write before its end would make the file, and the cards would stay behind. */
async function seedCompanionStore(): Promise<void> {
  if (ON_COMPANION) await (seeded ??= seedFromShared());
}

async function seedFromShared(): Promise<void> {
  try {
    if (fs.existsSync(NOTIFICATIONS_FILE)) return;
    const shared = normalizeStore(await readJsonFile<unknown>(SHARED_NOTIFICATIONS_FILE, null));
    const own = shared.notifications.filter(n => n.origin === WRITER_ORIGIN && n.kind === 'operation-error');
    await updateJsonFile<unknown>(NOTIFICATIONS_FILE, null, (raw) => {
      const store = normalizeStore(raw);
      if (store.notifications.length === 0) store.notifications = own;
      return store;
    });
  } catch (err) {
    log.notif.warn('notifications: could not seed the companion store', { error: errMsg(err) });
  }
}

/** Read-only snapshot. Unparseable file → empty (matches previous behavior). */
async function readStore(): Promise<NotificationsStore> {
  await seedCompanionStore();
  try {
    return normalizeStore(await readJsonFile<unknown>(NOTIFICATIONS_FILE, null));
  } catch (err) {
    log.notif.warn('notifications: failed to read store', { error: errMsg(err) });
    return emptyStore();
  }
}

/**
 * Snapshot for the lock-free pre-checks below, or null when the file couldn't
 * be READ (as opposed to being legitimately empty). The distinction matters:
 * a pre-check that treats "corrupt file" as "nothing to do" would skip the
 * locked path — which is exactly the code that moves the corrupt file aside
 * and retries — and an edge signal like a host reconnect never re-fires, so
 * the whole fan-out would be stranded unresolved forever.
 *
 * Shared by every such look and frozen (utils/json-kept.ts): each host that connects or goes looks, so
 * a batch of hosts parsed the unchanged file over a thousand times (2026-12-31: 180 MB of text).
 */
async function readStoreOrNull(): Promise<Readonly<NotificationsStore> | null> {
  await seedCompanionStore();
  try {
    return normalizeStore(await readJsonFileKept<unknown>(NOTIFICATIONS_FILE, null));
  } catch {
    return null;
  }
}

/**
 * Open error cards kept however many letters the feed holds (the newest ones; more than
 * this many open at once is a storm, and the rest of a storm is ordinary).
 */
export const OPEN_ERROR_RESERVE = 50;

/**
 * Trim the feed to MAX_NOTIFICATIONS, evicting ordinary records before letters,
 * and letters before the open error cards.
 *
 * Plain notifications are EVENTS: losing the 201st cron line off the tail is the
 * point of a bounded feed. A letter envelope points at a document the human is
 * expected to read, and an error storm can produce 200 records in minutes — with
 * a flat tail-slice that storm would silently push the human's inbox rows out of
 * the feed. So letters are kept while any ordinary record is still droppable.
 *
 * An OPEN error card (operation-error, not resolved) is a condition, not an event:
 * its recovery finds it here and retires it. 2026-11-05: the feed held 200 letter
 * envelopes, every new error card was trimmed off in the same write that added it,
 * the browser kept the copy it was sent live, and no recovery could ever reach it
 * (21 "Message couldn't be delivered" cards stayed after the hosts were back). So the
 * newest OPEN_ERROR_RESERVE open cards are kept ahead of letters; only letters past
 * what is left fall back to the tail rule.
 * (With no letters and no open errors this is byte-for-byte the old `slice(-MAX)`.)
 */
function capNotifications(records: NotificationRecord[]): NotificationRecord[] {
  // Walnut Health's records go first (audience.ts): ended ones, then open ones past the
  // newest OPEN_ERROR_RESERVE, oldest first, so no number of background errors pushes out
  // what the person needs (a pending ask, a letter, a sign-in card). Its newest open errors
  // keep their room, so a recovery can still find them (the 2026-11-05 lesson below).
  let excess = records.length - MAX_NOTIFICATIONS;
  if (excess <= 0) return records;
  const health = records.filter(n => isHealthNotice(n));
  const openHealth = health.filter(h => h.kind === 'operation-error' && !h.resolved);
  const keptOpen = new Set(openHealth.slice(-OPEN_ERROR_RESERVE));
  const drop = new Set<NotificationRecord>();
  for (const n of [...health.filter(h => !openHealth.includes(h)), ...openHealth.filter(h => !keptOpen.has(h))]) {
    if (excess <= 0) break;
    drop.add(n);
    excess--;
  }
  const rest = drop.size > 0 ? records.filter(n => !drop.has(n)) : records;
  if (excess <= 0) return rest;
  // Still over: the person's records share what Walnut Health's reserve leaves.
  const healthLeft = rest.filter(n => isHealthNotice(n));
  const person = capPersonFeed(rest.filter(n => !isHealthNotice(n)), MAX_NOTIFICATIONS - healthLeft.length);
  const keep = new Set([...healthLeft, ...person]);
  return rest.filter(n => keep.has(n));
}

/** The person's feed cut to `max`: ordinary records before letters, letters before open error cards. */
function capPersonFeed(records: NotificationRecord[], max: number): NotificationRecord[] {
  if (max <= 0) return [];
  const isOpenError = (n: NotificationRecord) => n.kind === 'operation-error' && !n.resolved;
  const reserved = new Set(records.filter(isOpenError).slice(-Math.min(OPEN_ERROR_RESERVE, max)));
  const letters = records.filter(n => n.kind === 'letter');
  if (letters.length === 0 && reserved.size === 0) return records.slice(-max);
  const keepLetters = Math.max(0, Math.min(letters.length, max - reserved.size));
  // slice(-0) returns the WHOLE array, so the zero cases have to be explicit.
  const kept = new Set([...reserved, ...(keepLetters === 0 ? [] : letters.slice(-keepLetters))]);
  const keepOthers = max - kept.size;
  const others = records.filter(n => !kept.has(n) && n.kind !== 'letter');
  for (const n of keepOthers <= 0 ? [] : others.slice(-keepOthers)) kept.add(n);
  return records.filter(n => kept.has(n));
}

const storeWritten = new Set<() => void>();

/** Called after every write of this server's store (the Mac's `notifications` copy kind watches it). */
export function onNotificationStoreWritten(fn: () => void): () => void {
  storeWritten.add(fn);
  return () => { storeWritten.delete(fn); };
}

/**
 * Locked read-modify-write: mutate a FRESH store under the cross-process lock,
 * apply the cap + backup safety nets, persist, and return the callback's value.
 */
function withStore<R>(fn: (store: NotificationsStore) => R): Promise<R> {
  return asked(changeStore(fn));
}

async function changeStore<R>(fn: (store: NotificationsStore) => R): Promise<R> {
  await seedCompanionStore();
  let out!: R;
  const apply = (raw: unknown): NotificationsStore => {
    const store = normalizeStore(raw);
    const prevCount = store.notifications.length;
    out = fn(store);
    // Cap to most-recent MAX (appended, so the tail is newest).
    if (store.notifications.length > MAX_NOTIFICATIONS) {
      store.notifications = capNotifications(store.notifications);
    }
    // dismiss/clear can legitimately empty the feed, so guard the non-empty→empty
    // transition with a .backup snapshot (same safety net as the cron store) in
    // case the wipe turns out to be a bug rather than a user action. The file on
    // disk still holds the previous store here — the atomic write lands after.
    if (store.notifications.length === 0 && prevCount > 0) {
      try {
        fs.copyFileSync(NOTIFICATIONS_FILE, NOTIFICATIONS_FILE.replace(/\.json$/, '.backup.json'));
      } catch { /* best-effort */ }
    }
    return store;
  };
  try {
    await updateJsonFile<unknown>(NOTIFICATIONS_FILE, null, apply);
  } catch (err) {
    if (!(err instanceof Error) || !/Failed to parse/.test(err.message)) throw err;
    // Corrupt store file — previous behavior was reset-to-empty. Move the bad
    // file aside (forensics) and retry once against the fresh fallback.
    await setCorruptStoreAside(errMsg(err));
    await updateJsonFile<unknown>(NOTIFICATIONS_FILE, null, apply);
  }
  for (const fn of storeWritten) {
    try { fn(); } catch { /* a listener never fails the write */ }
  }
  return out;
}

/** Under the lock and read once more: another change may have set the bad file aside and written a good one since. */
async function setCorruptStoreAside(error: string): Promise<void> {
  await withFileLock(NOTIFICATIONS_FILE, async () => {
    try {
      const text = await fs.promises.readFile(NOTIFICATIONS_FILE, 'utf-8');
      try { JSON.parse(text); return; } catch { /* still bad */ }
      log.notif.warn('notifications: corrupt store — resetting', { error });
      await fs.promises.rename(NOTIFICATIONS_FILE, `${NOTIFICATIONS_FILE}.corrupt`);
    } catch { /* already gone */ }
  });
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** `notif-<epochms>-<rand>` — mirrors the inc-/qm- id style elsewhere. */
function generateId(): string {
  const ts = Date.now();
  const rand = Math.random().toString(36).slice(2, 8);
  return `notif-${ts}-${rand}`;
}

// ── Public API ──

/**
 * Append a persistent notification, de-duped by dedupKey. If a notification with
 * the same dedupKey already exists it is returned unchanged (no duplicate, no
 * bump) — the re-emit timers upstream (permission re-asks every 60s) rely on this.
 * Returns the stored record (existing or new).
 */
/**
 * A card's words as stored and shown: never a code or a password (credential-text.ts). A routine's
 * card body is the routine's output itself, kept nowhere else, so it stays whole; its title and
 * every other card's body (a preview of a letter, a reply, an error) are masked.
 */
function withoutCredentialWords(input: NewNotification): NewNotification {
  const title = applyMask('free', input.title);
  const body = input.body === undefined || input.kind === 'cron' ? input.body : applyMask('free', input.body);
  return title === input.title && body === input.body ? input : { ...input, title, ...(body !== undefined ? { body } : {}) };
}

/**
 * The originals of a card's words, kept for a better rule (credential-originals.ts) by its dedup key, once the card
 * was written: a duplicate the store dropped keeps nothing.
 */
function keepCardOriginals(given: NewNotification): void {
  const ref = (field: string) => ({ kind: 'notification', key: given.dedupKey, field });
  keepMasked(ref('title'), given.title, 'free');
  if (given.body !== undefined && given.kind !== 'cron') keepMasked(ref('body'), given.body, 'free');
}

/** The cards' masked words, for credential-originals.ts to redo when the rule changes (a routine's body stays whole). */
export const notificationMaskedStore: MaskedStore = {
  kind: 'notification',
  fields: { title: 'free', body: 'free' },
  async *scan() {
    for (const n of (await readStore()).notifications) {
      if (!n.dedupKey) continue;
      if (n.title) yield { key: n.dedupKey, field: 'title', live: n.title };
      if (n.body && n.kind !== 'cron') yield { key: n.dedupKey, field: 'body', live: n.body };
    }
  },
  async write(key, field, expected, next) {
    return mutateNotificationStore((store) => {
      const n = store.notifications.find((r) => r.dedupKey === key);
      const f = field as 'title' | 'body';
      if (!n || n[f] !== expected) return false;
      n[f] = next;
      return true;
    });
  },
};

export async function addNotification(given: NewNotification): Promise<NotificationRecord> {
  const input = withoutCredentialWords(given);
  let inserted = false;
  const out = await withStore((store) => {
    const existing = store.notifications.find(n => n.dedupKey === input.dedupKey);
    if (existing) return existing;
    inserted = true;

    // Spread input FIRST, then apply defaults — so a caller passing an explicit
    // `id: undefined` / `timestamp: undefined` can't clobber the computed default
    // (which would yield a record with no id).
    const record: NotificationRecord = {
      ...input,
      id: input.id ?? generateId(),
      timestamp: input.timestamp ?? Date.now(),
      read: input.read ?? false,
      ...originStamp(input.kind),
    };
    store.notifications.push(record);
    return record;
  });
  if (inserted) keepCardOriginals(given);
  if (inserted) reportOwnCards([{ mode: 'add', key: out.dedupKey, record: { ...out } }]);
  return out;
}

/** The `origin` fields an error card written by THIS process carries. */
function originStamp(kind: NotificationKind): { origin?: NotificationOrigin } {
  return kind === 'operation-error' && WRITER_ORIGIN ? { origin: WRITER_ORIGIN } : {};
}

/** True when this process is the Walnut whose success signals may retire `rec`. */
export function writtenHere(rec: Pick<NotificationRecord, 'origin'>): boolean {
  return rec.origin === WRITER_ORIGIN;
}

/** Optional detail fields a refresh copies over when the caller supplies them.
 *  Additive BY DESIGN: a refresh can SET a field but never clear one — an
 *  `undefined` in the input means "the caller didn't look it up this time"
 *  (enrichment is best-effort), not "the value is gone". */
export const REFRESHABLE_DETAIL_KEYS = [
  'body', 'sessionId', 'taskId',
  'requestId', 'toolName', 'input', 'reason', 'acpOptions',
  'host', 'sessionTitle', 'project',
  // recoveryKey is refreshable so a record written before its producer learned
  // the key (or before this feature shipped) gains one on the next fold, and can
  // then be retired by a recovery instead of sitting red forever.
  'recoveryKey',
  // Same argument for the humanized pair: a record written before the humanizer
  // shipped gains its category + Details block on the next occurrence, so an old
  // card in a live feed joins the grouping instead of sitting in a lone 'Other'.
  'category', 'detail',
  // A card's action follows the latest occurrence too: a sign-in card that
  // re-fires must keep its Sign in button, and a card that first fired without
  // one gains it when the producer learns what the human can do.
  'action', 'actions',
] as const;

/**
 * Append OR fold-in-place, and tell the caller which happened.
 *
 * `addNotification` is deliberately "first write wins" (a permission re-ask must
 * not bump the feed). A repeating ERROR wants the opposite: one entry that shows
 * the latest body. So this variant refreshes the existing record, stamps
 * `lastTimestamp`, keeps `id`/`timestamp` (first-seen) so the UI's identity is
 * stable, and moves the record to the tail so a live recurring error can't be
 * evicted by the 200-cap. An error card's `count` and `read` move only when the
 * cause comes back after a recovery (see `count`), and a card the user
 * dismissed while it was failing stays dismissed until its condition recovers
 * (`suppressed`, dismissed-conditions.ts).
 *
 * `kind: 'permission'` is REJECTED here: a permission re-ask is the same pending
 * request, so folding it would make `count` read as "this happened N times" for
 * something that happened once. The permission path stays on addNotification.
 */
export async function upsertNotification(
  given: NewNotification,
  /**
   * `once`: the item is one event that happened at one time (its dedupKey names that time or
   * that run), never a cause that can stand or come back. A record of it already in the store,
   * resolved or not, is that same event told again (a server restart replaying a host's hello),
   * so nothing moves: no occurrence, no lastTimestamp, no reopen (`suppressed`). 2026-11-26: a
   * host's one launcher put-back was counted again at every deploy of the Mac's server and kept
   * Walnut Health's "Background errors keep happening" alarm open for hours after the host was fine.
   */
  opts: { once?: boolean } = {},
): Promise<{ record: NotificationRecord; outcome: UpsertOutcome }> {
  const input = withoutCredentialWords(given);
  if (input.kind === 'permission') {
    throw new Error(
      'upsertNotification does not accept kind:"permission" — a permission re-ask is not a '
      + 'recurrence (it would inflate count). Use addNotification (first-write-wins).',
    );
  }
  const out = await withStore((store) => {
    const idx = store.notifications.findIndex(n => n.dedupKey === input.dedupKey);
    const isError = input.kind === 'operation-error';
    if (idx === -1 && isError && store.dismissed?.length) {
      // The user dismissed this card while its cause stood, and nothing has
      // recovered it since: the same cause again is not news.
      const now = input.timestamp ?? Date.now();
      store.dismissed = liveDismissals(store.dismissed, now);
      if (store.dismissed.some(d => d.dedupKey === input.dedupKey)) {
        const record = { ...input, id: input.id ?? '', timestamp: now, read: true } as NotificationRecord;
        return { record, outcome: 'suppressed' as const };
      }
    }
    if (idx === -1) {
      const record: NotificationRecord = {
        ...input,
        id: input.id ?? generateId(),
        timestamp: input.timestamp ?? Date.now(),
        read: input.read ?? false,
        ...originStamp(input.kind),
      };
      store.notifications.push(record);
      return { record, outcome: 'inserted' as const };
    }

    const existing = store.notifications[idx];
    if (opts.once) return { record: { ...existing }, outcome: 'suppressed' as const };
    // A standing warning that turns into an error is news, though not a new occurrence.
    const escalated = isError && !existing.resolved && existing.severity !== 'error' && input.severity === 'error';
    existing.title = input.title;
    existing.severity = input.severity;
    for (const key of REFRESHABLE_DETAIL_KEYS) {
      const value = input[key];
      if (value !== undefined) (existing as unknown as Record<string, unknown>)[key] = value;
    }
    // causeKey is NOT additive-refreshed like the keys above: it is the RETIRE
    // axis, and a scope-keyed card folds occurrences with different bodies. A
    // card that once failed on an ssh error and now fails on something else
    // must lose the `host:` key, or the next reconnect would stamp 'recovered'
    // on a condition that is still broken. Both publish paths always attempt
    // derivation, so an absent input causeKey reliably means "no cause this
    // occurrence" — the field follows the LATEST occurrence, either direction.
    if (input.causeKey !== undefined) existing.causeKey = input.causeKey;
    else delete existing.causeKey;
    // Same rule for the writer: the card now describes the instance that saw the
    // latest occurrence, and that instance's success is what may retire it.
    const stamp = originStamp(existing.kind);
    if (stamp.origin) existing.origin = stamp.origin;
    else delete existing.origin;
    existing.lastTimestamp = input.timestamp ?? Date.now();
    if (isError) existing.occurrences = (existing.occurrences ?? existing.count ?? 1) + 1;
    // Who the card is for follows the latest occurrence, both ways: a sync that
    // now fails for another reason than a dead sign-in is no longer the person's.
    if (input.needsYou !== undefined) existing.needsYou = input.needsYou;
    else delete existing.needsYou;
    // An ERROR card is one cause, and its count is how many times that cause
    // came BACK, not how often it was seen while it stood: a standing failure
    // re-logged every 60 s (or after every restart) only moves lastTimestamp
    // and never re-badges the bell. The same error after a recovery or an
    // expiry is news again: it counts, and it is unread. Other kinds keep the
    // old fold, where every re-fire is an occurrence.
    const reopening = !!existing.resolved && existing.kind !== 'permission';
    const standing = isError && !existing.resolved;
    if (!standing) {
      existing.count = (existing.count ?? 1) + 1;
      existing.read = false;
    } else if (escalated) {
      existing.read = false;
    }
    if (reopening) {
      delete existing.resolved;
      delete existing.resolvedAt;
    }
    // Tail = most recent, which is also what the cap keeps.
    store.notifications.splice(idx, 1);
    store.notifications.push(existing);
    // Return a SHALLOW CLONE, not the live store object: callers broadcast the
    // record after awaits, and a concurrent fold would otherwise mutate the
    // payload under them (count/body changing between read and send).
    return { record: { ...existing }, outcome: reopening ? 'reopened' as const : 'refreshed' as const };
  });
  if (out.outcome !== 'suppressed') {
    keepCardOriginals(given);
    reportOwnCards([{ mode: 'upsert', key: out.record.dedupKey, record: { ...out.record } }]);
  }
  return out;
}

/**
 * What an upsert did. `suppressed`: an error card the user dismissed while its
 * cause still stood, or a `once` event the store already holds; nothing was
 * written, and callers broadcast nothing.
 */
export type UpsertOutcome = 'inserted' | 'refreshed' | 'reopened' | 'suppressed';

/** The feed (newest-last insertion order) + count of unread entries. */
export async function listNotifications(): Promise<{ feed: NotificationRecord[]; unreadCount: number }> {
  await writesAsked;
  const { notifications } = await readStore();
  return { feed: notifications, unreadCount: notifications.filter(n => !n.read).length };
}

/** One record by its cross-layer identity (clients only reliably know the dedupKey). */
export async function findNotification(dedupKey: string): Promise<NotificationRecord | null> {
  const { notifications } = await readStore();
  const found = notifications.find(n => n.dedupKey === dedupKey);
  return found ? { ...found } : null;
}

/** A record by its id, or by its dedupKey (a live entry's id is frontend-local: its key is the shared identity). */
export async function findNotificationByIdOrKey(idOrKey: string): Promise<NotificationRecord | null> {
  const { notifications } = await readStore();
  const found = notifications.find(n => n.id === idOrKey) ?? notifications.find(n => n.dedupKey === idOrKey);
  return found ? { ...found } : null;
}

/**
 * Record the repair session started for an error. Returns the updated record
 * (a shallow clone, for the caller's `notification:updated` broadcast), or null
 * when the record was dismissed in the meantime.
 */
export async function attachNotificationFix(dedupKey: string, fix: NotificationFix): Promise<NotificationRecord | null> {
  return withStore((store) => {
    const existing = store.notifications.find(n => n.dedupKey === dedupKey);
    if (!existing) return null;
    existing.fix = { ...fix };
    return { ...existing };
  });
}

/**
 * Mark notifications read. With no ids, marks ALL read (the common "opened the
 * panel" case). Returns the resulting unread count.
 *
 * kind 'letter' is EXEMPT from the mark-ALL path: a letter is a document that is
 * read by being OPENED, one at a time, so "the user glanced at the panel" must
 * not silence an unread letter the way it retires a cron line. An explicit id
 * still works — that is the path the reader (and the letter store's read-state
 * mirror) uses.
 */
export async function markRead(ids?: string[], dedupKeys?: string[]): Promise<{ unreadCount: number }> {
  return withStore((store) => {
    const idSet = ids && ids.length > 0 ? new Set(ids) : null;
    // By dedupKey too: a live WS entry carries a frontend-local id, so a client
    // that just answered a reminder's button can only name it by its key.
    const keySet = dedupKeys && dedupKeys.length > 0 ? new Set(dedupKeys) : null;
    for (const n of store.notifications) {
      if (!idSet && !keySet) {
        if (n.kind !== 'letter') n.read = true;
        continue;
      }
      if (idSet?.has(n.id) || keySet?.has(n.dedupKey)) n.read = true;
    }
    return { unreadCount: store.notifications.filter(n => !n.read).length };
  });
}

/**
 * Patch the envelope notification for a letter, found by `letter:<id>`.
 *
 * The letter store is canonical for read/pin/archive, so this is a MIRROR, not a
 * second source of truth: the bridge calls it when the agent replies (fresh
 * preview + unread again) and when the human reads a letter. Returns null when
 * no envelope exists (the letter predates the bridge, or the record was
 * dismissed) — the caller re-creates it or lets it be, never throws.
 *
 * `bump` moves the record to the tail and stamps `lastTimestamp`: a thread that
 * just gained a turn is news, and the tail is what the cap keeps.
 */
export async function updateLetterNotification(
  letterId: string,
  patch: { title?: string; body?: string; read?: boolean; bump?: boolean; timestamp?: number },
): Promise<NotificationRecord | null> {
  if (!letterId) return null;
  const dedupKey = `letter:${letterId}`;
  return withStore((store) => {
    const idx = store.notifications.findIndex(
      n => n.kind === 'letter' && (n.letterId === letterId || n.dedupKey === dedupKey),
    );
    if (idx === -1) return null;
    const rec = store.notifications[idx];
    if (patch.title !== undefined) rec.title = patch.title;
    if (patch.body !== undefined) rec.body = patch.body;
    if (patch.read !== undefined) rec.read = patch.read;
    if (patch.bump) {
      rec.lastTimestamp = patch.timestamp ?? Date.now();
      store.notifications.splice(idx, 1);
      store.notifications.push(rec);
    }
    // Shallow clone: callers broadcast this after awaits, and a concurrent write
    // would otherwise mutate the payload under them.
    return { ...rec };
  });
}

/**
 * Remove notifications from the feed. Matches by id OR dedupKey — the frontend
 * addresses entries by dedupKey because a live WS entry carries a locally
 * generated id that differs from the server record's id (dedupKey is the only
 * cross-layer identity). With no filter at all, clears the whole feed; an
 * explicitly EMPTY array is a no-op, not a wipe — the frontend's optimistic
 * `dismissFeed([])` deletes nothing locally, so treating [] as "clear all" here
 * would silently desync the UI from disk.
 * Note: dismissing a still-pending permission only removes the current record —
 * the CLI's 60s re-ask re-adds it under the same dedupKey, which is intentional
 * (an unresolved approval should come back).
 */
export async function dismissNotifications(
  filter?: { ids?: string[]; dedupKeys?: string[] },
): Promise<{ unreadCount: number; removed: number }> {
  let gone: NotificationRecord[] = [];
  const out = await withStore((store) => {
    const before = store.notifications.length;
    const idSet = filter?.ids?.length ? new Set(filter.ids) : null;
    const keySet = filter?.dedupKeys?.length ? new Set(filter.dedupKeys) : null;
    const clearAll = !filter || (filter.ids === undefined && filter.dedupKeys === undefined);
    if (idSet || keySet) {
      gone = store.notifications.filter(n => idSet?.has(n.id) || keySet?.has(n.dedupKey));
      store.notifications = store.notifications.filter(n => !(idSet?.has(n.id) || keySet?.has(n.dedupKey)));
    } else if (clearAll) {
      gone = store.notifications;
      store.notifications = [];
    }
    // A dismissed error whose cause still stands keeps a tombstone, so the same
    // cause does not raise a fresh card a minute later (dismissed-conditions.ts).
    const now = Date.now();
    const standing = gone.filter(n => n.kind === 'operation-error' && !n.resolved);
    if (standing.length > 0 || store.dismissed?.length) {
      const kept = liveDismissals(store.dismissed, now)
        .filter(d => !standing.some(n => n.dedupKey === d.dedupKey));
      store.dismissed = [...kept, ...standing.map(n => dismissalOf(n, now))];
    }
    return {
      unreadCount: store.notifications.filter(n => !n.read).length,
      removed: before - store.notifications.length,
    };
  });
  reportOwnCards(gone.map(n => ({ mode: 'remove' as const, key: n.dedupKey, record: { ...n } })));
  return out;
}

/**
 * Insert a record, REPLACING any existing one with the same dedupKey, under one
 * lock. For reminders: a recurring prompt re-fired under a stable key must
 * alert again even when the human never touched the previous one, which
 * addNotification's first-write-wins would swallow. Returns the fresh record and
 * the one it replaced (the caller broadcasts the removal before the insert).
 */
export async function replaceNotification(
  input: NewNotification,
): Promise<{ record: NotificationRecord; replaced: NotificationRecord | null }> {
  const out = await withStore((store) => {
    const idx = store.notifications.findIndex(n => n.dedupKey === input.dedupKey);
    const replaced = idx === -1 ? null : store.notifications.splice(idx, 1)[0];
    const record: NotificationRecord = {
      ...input,
      id: input.id ?? generateId(),
      timestamp: input.timestamp ?? Date.now(),
      read: input.read ?? false,
    };
    store.notifications.push(record);
    return { record: { ...record }, replaced };
  });
  reportOwnCards([{ mode: 'replace', key: out.record.dedupKey, record: { ...out.record } }]);
  return out;
}

/**
 * Change ONE record in place, found by dedupKey: the same notice, revised (a break that got
 * longer moves its text and its buttons' expiresAt), so it keeps its id, place, time and read
 * state and nothing alerts again. Null when the record is gone (the person dismissed it): a
 * revision never brings a notice back.
 */
export async function reviseNotification(input: NewNotification): Promise<NotificationRecord | null> {
  const out = await withStore((store) => {
    const idx = store.notifications.findIndex(n => n.dedupKey === input.dedupKey);
    if (idx === -1) return null;
    const prev = store.notifications[idx]!;
    const record: NotificationRecord = { ...input, id: prev.id, timestamp: prev.timestamp, read: prev.read };
    store.notifications[idx] = record;
    return { ...record };
  });
  if (out) reportOwnCards([{ mode: 'replace', key: out.dedupKey, record: { ...out } }]);
  return out;
}

/** Remove ONE record by dedupKey and return it (null when absent), so the caller
 *  can broadcast `notification:removed` with its id. */
export async function removeNotification(dedupKey: string): Promise<NotificationRecord | null> {
  if (!dedupKey) return null;
  // Lock-free pre-check: retiring a reminder the human already dismissed must not
  // take the cross-process lock and rewrite the file. An unreadable store falls
  // through to the locked path, which repairs it.
  const snapshot = await readStoreOrNull();
  if (snapshot && !snapshot.notifications.some(n => n.dedupKey === dedupKey)) return null;
  const out = await withStore((store) => {
    const idx = store.notifications.findIndex(n => n.dedupKey === dedupKey);
    return idx === -1 ? null : store.notifications.splice(idx, 1)[0];
  });
  if (out) reportOwnCards([{ mode: 'remove', key: out.dedupKey, record: { ...out } }]);
  return out;
}

/**
 * Stamp a permission notification with its outcome (found by `perm:<requestId>`
 * dedupKey). No-op if the record was already dismissed or aged off the feed.
 *
 * 'expired' is the outcome NOBODY chose: the session died, the CLI withdrew the
 * request, or a newer ask superseded it. Without it an unanswerable request
 * stayed `resolved: undefined` forever, which sectionOf() reads as "pending" —
 * a permanent phantom in the Needs Action rail (the live prod record
 * perm:7cc9e8ce… on a session that had been dead with status Error for days).
 */
/**
 * Retire the error notifications for conditions that just recovered.
 *
 * An error notification describes a CONDITION, and conditions recover: the user
 * re-authenticates a plugin, frees disk space, fixes the git remote. The feed
 * used to be fire-and-forget, so the wall of red stayed after the cause was gone
 * and the Errors rail became something to ignore rather than read. Every success
 * point (plugin sync, git auto-commit, backup, disk watermark) now calls this
 * with the key(s) it owns, and everything unresolved under those keys turns quiet.
 *
 * Deliberate non-behaviors:
 *   - `read` is NEVER touched. Recovery is good news; re-badging the bell to
 *     announce "the thing you fixed is fixed" is noise (this is the opposite of
 *     upsertNotification, where a re-FIRE legitimately re-badges).
 *   - only `operation-error` and only `!resolved` — a permission outcome is not
 *     ours to overwrite, and a record already recovered stays as it is.
 *
 * Returns SHALLOW CLONES of the records it changed so the caller can broadcast
 * `notification:updated` per record without handing out live store objects.
 *
 * `asOf` (epoch ms) is for a recovery applied after the moment it was observed
 * (a retry of a write that failed): only cards last raised at or before it are
 * retired, so a failure that came back in between keeps its card.
 */
export async function recoverNotifications(
  recoveryKeys: string[],
  opts: { asOf?: number } = {},
): Promise<{ recovered: NotificationRecord[] }> {
  if (recoveryKeys.length === 0) return { recovered: [] };
  const keys = new Set(recoveryKeys);
  const { asOf } = opts;
  // A key matches a record's CONDITION (recoveryKey) or its ROOT CAUSE
  // (causeKey): `host:<alias>` recovering must retire every card that outage
  // produced, whatever condition each one was filed under.
  // A route key is compared in today's normalization too: a card written under
  // an older id rule would otherwise wait for a signal nothing can send.
  // Only cards THIS Walnut wrote: a success here is not a success on the cloud
  // companion whose cards share the feed (see NotificationRecord.origin).
  const matches = (rec: NotificationRecord): boolean =>
    writtenHere(rec)
    && (asOf === undefined || (rec.lastTimestamp ?? rec.timestamp) <= asOf)
    && ((!!rec.recoveryKey && keys.has(rec.recoveryKey))
      || conditionKeysOf(rec).some(k => keys.has(k))
      || (!!rec.causeKey && keys.has(rec.causeKey)));
  // Lock-free pre-check, same reasoning as expireErrorNotifications: the
  // host-connected recovery path fires on EVERY daemon (re)connect — including
  // boots on a healthy box with nothing to retire. A plain read costs no
  // cross-process lock and no write; racing a concurrent publish is harmless
  // (the card just recovers on the next signal or the boot reconcile). An
  // UNREADABLE store falls through to the locked path, which repairs it.
  const snapshot = await readStoreOrNull();
  const endsDismissal = (list: DismissedCondition[] | undefined): boolean =>
    !!list?.some(d => d.keys.some(k => keys.has(k)));
  if (snapshot && !endsDismissal(snapshot.dismissed) && !snapshot.notifications.some(
    n => n.kind === 'operation-error' && !n.resolved && matches(n),
  )) {
    return { recovered: [] };
  }
  const out = await withStore((store) => {
    // The condition recovered: a dismissal of it is over, and its next failure is news.
    if (store.dismissed?.length) store.dismissed = endDismissals(store.dismissed, keys, asOf);
    const recovered: NotificationRecord[] = [];
    for (const rec of store.notifications) {
      if (rec.kind !== 'operation-error' || rec.resolved) continue;
      if (!matches(rec)) continue;
      rec.resolved = 'recovered';
      rec.resolvedAt = Date.now();
      // 'info', matching the denied/expired mapping: a recovered error is a
      // settled fact, not something that still needs fixing. sectionOf() reads
      // the stamp and routes it out of the Errors rail.
      rec.severity = 'info';
      recovered.push({ ...rec });
    }
    return { recovered };
  });
  reportOwnCards(settled(out.recovered));
  return out;
}

/** The settled stamps a sweep made, as changes for the mirror (mirror.ts). */
function settled(records: NotificationRecord[]): OwnCardChange[] {
  return records.map(record => ({ mode: 'state' as const, key: record.dedupKey, record: { ...record } }));
}

/**
 * Stamp `expired` on the error notifications for conditions that can never be
 * observed again — the other half of the lifecycle recoverNotifications gives.
 *
 * Recovery needs a future SUCCESS to arrive. Some conditions lose that
 * possibility: a `session:<sid>` error whose session is dead and gone will never
 * produce a clean result, so leaving it unresolved pins it in the Errors rail
 * forever with nothing that could ever retire it. 'expired' is the honest stamp
 * — it says "settled, nobody's fault, nothing to do" rather than claiming the
 * thing was fixed ('recovered' would be a lie about a session that just died).
 *
 * Same non-behaviors as recoverNotifications: never touches `read` (this is not
 * news), only `operation-error`, only `!resolved`. Returns shallow clones so the
 * caller can broadcast `notification:updated` per record.
 */
export async function expireErrorNotifications(
  recoveryKeys: string[],
): Promise<{ expired: NotificationRecord[] }> {
  if (recoveryKeys.length === 0) return { expired: [] };
  const keys = new Set(recoveryKeys);
  // Lock-free pre-check. Unlike recoverNotifications (whose callers are all
  // edge-gated polls), this is called on EVERY session death — including the
  // overwhelming majority that never errored, and including a mass reap where
  // dozens of sessions die at once. A plain read costs no cross-process lock and
  // no write; only a session that actually has cards pays for the real cycle.
  // Racing with a concurrent publish is harmless: the notification would just be
  // expired by the boot reconcile instead of now. Unreadable store → locked
  // path, which moves the corrupt file aside and retries.
  const snapshot = await readStoreOrNull();
  if (snapshot && !snapshot.notifications.some(
    n => n.kind === 'operation-error' && !n.resolved && !!n.recoveryKey && keys.has(n.recoveryKey),
  )) return { expired: [] };
  const out = await withStore((store) => {
    const expired: NotificationRecord[] = [];
    for (const rec of store.notifications) {
      if (rec.kind !== 'operation-error' || rec.resolved) continue;
      if (!rec.recoveryKey || !keys.has(rec.recoveryKey)) continue;
      rec.resolved = 'expired';
      rec.resolvedAt = Date.now();
      rec.severity = 'info';
      expired.push({ ...rec });
    }
    return { expired };
  });
  reportOwnCards(settled(out.expired));
  return out;
}

/**
 * Stamp `expired` on THIS Walnut's unresolved `plugin:<id>` cards for plugins it
 * does not run, last raised before `raisedBefore` (this boot's start).
 *
 * Such a card retires on that plugin's next success on the box that wrote it. The
 * cloud companion runs only some plugins (one whose config lives on the primary
 * never loads there), so a card it wrote about another one waited for a success
 * that could not happen there, and recovery is origin-scoped, so the primary's
 * success could not settle it either (2026-10-07: "Sync skipped: plugin not
 * loaded", raised by the companion for edits the primary pushed).
 */
export async function expireOwnCardsOfUnloadedPlugins(
  isLoaded: (pluginId: string) => boolean,
  raisedBefore: number,
): Promise<{ expired: NotificationRecord[] }> {
  const stale = (rec: NotificationRecord): boolean => {
    if (rec.kind !== 'operation-error' || rec.resolved || !writtenHere(rec)) return false;
    const id = /^plugin:([^:]+)/.exec(rec.recoveryKey ?? '')?.[1];
    return !!id && !isLoaded(id) && (rec.lastTimestamp ?? rec.timestamp) < raisedBefore;
  };
  const snapshot = await readStoreOrNull();
  if (snapshot && !snapshot.notifications.some(stale)) return { expired: [] };
  const out = await withStore((store) => {
    const expired: NotificationRecord[] = [];
    for (const rec of store.notifications) {
      if (!stale(rec)) continue;
      rec.resolved = 'expired';
      rec.resolvedAt = Date.now();
      rec.severity = 'info';
      expired.push({ ...rec });
    }
    return { expired };
  });
  reportOwnCards(settled(out.expired));
  return out;
}

/**
 * One-time debris sweep: stamp `expired` on unresolved error records that carry
 * NO recoveryKey and are older than `olderThanMs`.
 *
 * These records predate the recovery lifecycle. They have no key, so no success
 * signal can ever reach them and no amount of fixing the underlying condition
 * will retire them — the live feed accumulated 20 such cards (nine of them the
 * SAME failing route, each hashed to its own card because the log message
 * embedded the request latency). Their conditions are also unverifiable now, so
 * 'recovered' would be a guess: 'expired' states the truth, that the record can
 * no longer be reasoned about.
 *
 * Deliberately ONE rule with no per-producer special cases, and age-gated: every
 * producer that can name a condition now passes a key, so the only records this
 * can ever match are genuine legacy debris. A keyless record written minutes ago
 * is left alone — it may be a producer that legitimately has no lifecycle (a
 * one-shot event), and stamping it the moment it appears would erase a live error.
 */
export async function expireKeylessErrorNotifications(
  olderThanMs: number,
  now = Date.now(),
): Promise<{ expired: NotificationRecord[] }> {
  const cutoff = now - olderThanMs;
  return withStore((store) => {
    const expired: NotificationRecord[] = [];
    for (const rec of store.notifications) {
      if (rec.kind !== 'operation-error' || rec.resolved) continue;
      if (rec.recoveryKey) continue;
      // Age off the LATEST occurrence: a record that folded a repeat five minutes
      // ago describes something still happening, whatever its first-seen stamp.
      if ((rec.lastTimestamp ?? rec.timestamp) > cutoff) continue;
      rec.resolved = 'expired';
      rec.resolvedAt = now;
      rec.severity = 'info';
      expired.push({ ...rec });
    }
    return { expired };
  });
}

/** Walnut's own wording for a task change whose sync push failed (TaskSyncError);
 *  the source is the plugin id by construction (task.source). */
const TASK_SYNC_FAILED_RE = /\bSync to ([A-Za-z0-9][\w.-]*) failed:/;

/**
 * Give a keyless task-sync card the plugin key it was written without.
 *
 * Records the route funnels logged before route-error-log.ts carry
 * `Sync to <plugin> failed: …` in body/detail but no recoveryKey, so the sync
 * loop's recovery never reached them and they sat red for 48h after the user
 * had signed in again (2026-10-28). The id is read from Walnut's own sentence,
 * never from the plugin's text after the colon. Run once at boot; a no-op store
 * is left untouched (lock-free pre-check).
 */
export async function adoptKeylessTaskSyncCards(): Promise<{ adopted: NotificationRecord[] }> {
  const pre = await readStoreOrNull();
  const wants = (rec: NotificationRecord): string | null => {
    if (rec.kind !== 'operation-error' || rec.resolved || rec.recoveryKey) return null;
    const m = TASK_SYNC_FAILED_RE.exec(`${rec.body ?? ''}\n${rec.detail ?? ''}`);
    const id = m?.[1]?.toLowerCase();
    return id && id !== 'local' ? `plugin:${id}` : null;
  };
  if (pre && !pre.notifications.some((rec) => wants(rec) !== null)) return { adopted: [] };
  return withStore((store) => {
    const adopted: NotificationRecord[] = [];
    for (const rec of store.notifications) {
      const key = wants(rec);
      if (!key) continue;
      rec.recoveryKey = key;
      adopted.push({ ...rec });
    }
    return { adopted };
  });
}

/**
 * Stamp `expired` on unresolved error records whose key matches `keyPrefix` and
 * whose LATEST occurrence is older than `olderThanMs`.
 *
 * For conditions that recover only when someone exercises them again (a route
 * card retires on that route's next answer): a failure nobody has seen repeat
 * for that long is not a live error, and the next occurrence raises a fresh card.
 */
export async function expireQuietErrorNotifications(
  keyPrefix: string,
  olderThanMs: number,
  now = Date.now(),
): Promise<{ expired: NotificationRecord[] }> {
  const cutoff = now - olderThanMs;
  const snapshot = await readStoreOrNull();
  if (snapshot && !snapshot.notifications.some(
    n => n.kind === 'operation-error' && !n.resolved && !!n.recoveryKey?.startsWith(keyPrefix)
      && (n.lastTimestamp ?? n.timestamp) <= cutoff,
  )) {
    return { expired: [] };
  }
  return withStore((store) => {
    const expired: NotificationRecord[] = [];
    for (const rec of store.notifications) {
      if (rec.kind !== 'operation-error' || rec.resolved) continue;
      if (!rec.recoveryKey?.startsWith(keyPrefix)) continue;
      if ((rec.lastTimestamp ?? rec.timestamp) > cutoff) continue;
      rec.resolved = 'expired';
      rec.resolvedAt = now;
      rec.severity = 'info';
      expired.push({ ...rec });
    }
    return { expired };
  });
}

/**
 * Drop RESOLVED error records older than `olderThanMs` from the feed entirely.
 *
 * A recovered/expired error is a settled receipt: worth seeing for a day or two
 * ("ah, that outage retired itself"), then pure sediment. Without this the All
 * section accumulated them until the 200-cap (61 of 76 records in the live feed
 * were settled errors), which read as "so many notifications" long after every
 * cause was gone. Only `operation-error` and only `resolved` records qualify —
 * permission history and letters are somebody else's lifecycle — and age is
 * measured off `resolvedAt` (how long it has been SETTLED), so a card stamped
 * Stale at boot still gets its retention window of visibility. Records settled
 * before `resolvedAt` existed fall back to their latest occurrence.
 *
 * Returns shallow clones of what it removed so the caller can log titles.
 */
export async function pruneResolvedErrorNotifications(
  olderThanMs: number,
  now = Date.now(),
): Promise<{ pruned: NotificationRecord[] }> {
  const cutoff = now - olderThanMs;
  const stale = (n: NotificationRecord): boolean =>
    n.kind === 'operation-error' && !!n.resolved
    && (n.resolvedAt ?? n.lastTimestamp ?? n.timestamp) <= cutoff;
  // Lock-free pre-check (see recoverNotifications): this runs on every boot,
  // usually with nothing to prune. Unreadable store → locked path repairs it.
  const snapshot = await readStoreOrNull();
  if (snapshot && !snapshot.notifications.some(stale)) return { pruned: [] };
  return withStore((store) => {
    const pruned = store.notifications.filter(stale).map(n => ({ ...n }));
    store.notifications = store.notifications.filter(n => !stale(n));
    return { pruned };
  });
}

export async function resolvePermissionNotification(
  requestId: string,
  resolved: 'allowed' | 'denied' | 'expired',
): Promise<void> {
  const changed = await withStore((store): NotificationRecord | null => {
    const rec = store.notifications.find(n => n.dedupKey === `perm:${requestId}`);
    if (!rec || rec.resolved === resolved) return null;
    rec.resolved = resolved;
    // denied/expired → 'info' (not warning/error): a deny is a neutral user
    // decision and an expiry is a neutral fact about a dead session — nothing
    // needs fixing in either. NotificationProvider mirrors this mapping for the
    // optimistic client-side stamp — keep the two in sync.
    rec.severity = resolved === 'allowed' ? 'success' : 'info';
    return { ...rec };
  });
  if (changed) reportOwnCards(settled([changed]));
}

/**
 * One locked read-modify-write for a caller outside this file: the Mac applying
 * the cards the cloud companion sends (apply-companion-cards.ts). The cap and
 * the empty-feed backup apply as for every write here.
 */
/**
 * The keys the user's dismissals of still-failing cards wait on. A dismissed
 * card is gone from the feed, so the boot seeding (which reads unresolved
 * cards) would otherwise never re-arm the tracker whose recovery ends it.
 */
export async function dismissedConditionKeys(now: number = Date.now()): Promise<string[]> {
  const store = await readStoreOrNull();
  return store ? dismissalKeys(store.dismissed, now) : [];
}

export function mutateNotificationStore<R>(fn: (store: { notifications: NotificationRecord[]; dismissed?: DismissedCondition[] }) => R): Promise<R> {
  return withStore(fn);
}
