/**
 * Log-error → notification bridge.
 *
 * Every `log.error()` / `log.fatal()` anywhere in the server lands in the
 * notification center automatically — producers no longer hand-wire
 * addNotification (which is why task-sync failures, daemon reattach storms
 * and external-plugin auth errors historically never surfaced outside the log file).
 *
 * Noise control (an error that repeats 1300×/day must be ONE feed entry):
 *   - dedupKey hashes the log title plus stable entity/error context. Identical
 *     failures collapse, while a later failure with a different root cause gets
 *     its own record even when both logs use the same fixed title.
 *   - a short in-memory TTL cache absorbs storms (600 errors/hour) without
 *     re-reading notifications.json on every repeat.
 *
 * Recovery: each record is tagged with the CONDITION it belongs to
 * (`recoveryKeyOf` below), so when that operation succeeds again every one of
 * its unresolved errors is stamped 'recovered' and leaves the Errors rail
 * instead of staying red forever after the user fixed the cause.
 *
 * Human copy: the log MESSAGE and its JSON meta are a developer's words, so they
 * go through humanize.ts on the way in — the card gets a readable title, a
 * one-sentence body and a CATEGORY to group by, while the old
 * `[subsystem] {json}` line moves to `detail` (a Details toggle). The dedup
 * fingerprint deliberately still hashes the RAW message: card identity must not
 * move when copy is reworded.
 *
 * Wiring: server.ts installs via installLogErrorNotifications() at startup and
 * uninstalls in stopServer(). The logging layer only sees an opaque sink
 * (logging must not import this module — everything imports logging, so that
 * edge would be a cycle).
 */

import { setErrorNotificationSink, type ErrorNotifyPayload } from '../../logging/subsystem.js';
import { redactSensitiveText } from '../../logging/redact.js';
import { releaseOutageRepeats } from '../../logging/outage-repeat.js';
import { upsertNotification } from './store.js';
import { hostOutageCopy, humanizeErrorNotification, isManagedDaemonUpdateDeferred } from './humanize.js';
import { causeKeyForError, hostOfCauseKey, linkCauseKey, namesLinkDown, outageCardKey } from './error-cause.js';
import { withOriginNote } from './origin.js';
import { log } from '../../logging/index.js';
import { keepStoreWork } from '../../lib/kept-work.js';

/** Storm absorber: skip repeat sink calls for the same key within this window. */
const REPEAT_TTL_MS = 60_000;
/** Keep the body within the feed's read-time bound (MAX_BODY_CHARS = 600). */
const MAX_BODY = 600;

const recentKeys = new Map<string, number>();
/** dedupKey → the keys a recovery can arrive by (recoveryKey and/or causeKey),
 *  for the absorber release below. The absorber is keyed by dedupKey (a hash)
 *  and a recovery arrives by CONDITION or CAUSE, so the mapping is recorded as
 *  each record is published rather than reverse-engineered. Pruned in lockstep
 *  with recentKeys — it exists only to release entries in that map. */
const recentKeyConditions = new Map<string, string[]>();

function pruneRecent(now: number): void {
  if (recentKeys.size < 500) return;
  for (const [k, ts] of recentKeys) {
    if (now - ts > REPEAT_TTL_MS) {
      recentKeys.delete(k);
      recentKeyConditions.delete(k);
    }
  }
}

/**
 * Release the storm absorber for conditions that just recovered.
 *
 * Same reasoning as the server-side absorber release in publishRecovery: the
 * window suppresses repeats for 60s, and a condition that fails → recovers →
 * fails again INSIDE one window would have its re-failure swallowed, leaving the
 * card stamped 'recovered' (severity info, green chip) while the thing is broken
 * again. This matters most for the route family, which can flap within seconds.
 *
 * Called by the server's publishRecovery. Exported (not wired via a callback)
 * because the direction is safe: the server already imports this module to
 * install the bridge.
 */
export function releaseAbsorbedKeys(recoveryKeys: string[]): void {
  if (recoveryKeys.length === 0) return;
  // The logger's own fold of a host outage's repeats (outage-repeat.ts) ends with it too,
  // or a re-failure would be written at info and never reach this bridge.
  releaseOutageRepeats(recoveryKeys);
  const keys = new Set(recoveryKeys);
  for (const [dedupKey, conditions] of recentKeyConditions) {
    if (!conditions.some(c => keys.has(c))) continue;
    recentKeys.delete(dedupKey);
    recentKeyConditions.delete(dedupKey);
  }
}

/** djb2 — same cheap non-crypto hash external sync plugins use for comment dedup.
 *  Keys this bridge's dedup fingerprint so identical failures hash identically. */
function djb2(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

/** Plumbing meta the CARD must not show — it steers the bridge, it isn't context.
 *  (`skipNotify` never reaches here: it returns early in the sink.) */
const BODY_META_OMIT = new Set(['recoveryKey']);

/**
 * The RAW technical line — `[subsystem] {json meta}`.
 *
 * This used to be the card's `body`, which is exactly the complaint that made
 * the Errors rail unreadable ("[web] {\"holders\":[{\"pid\":22198…"). It is now
 * the record's `detail`, shown only behind the card's Details toggle, and the
 * body carries the humanizer's one-sentence message instead. Kept byte-identical
 * so nothing a developer used to read from a card is lost.
 */
function buildDetail(payload: ErrorNotifyPayload): string | undefined {
  let metaStr = '';
  const meta = payload.meta
    ? Object.fromEntries(Object.entries(payload.meta).filter(([k]) => !BODY_META_OMIT.has(k)))
    : undefined;
  if (meta && Object.keys(meta).length > 0) {
    try {
      metaStr = JSON.stringify(meta);
    } catch {
      metaStr = '[unserializable meta]';
    }
  }
  const raw = metaStr ? `[${payload.subsystem}] ${metaStr}` : `[${payload.subsystem}]`;
  const clean = redactSensitiveText(raw);
  return clean.length > MAX_BODY ? `${clean.slice(0, MAX_BODY)}…` : clean;
}

/** The record's detail, led by the whole log line when the title shows only its head. */
export function withWholeLine(title: string, message: string, detail: string | undefined): string | undefined {
  const line = (message ?? '').replace(/\s+/g, ' ').trim();
  if (!title.endsWith('…') || !line || line.endsWith('…')) return detail;
  const head = redactSensitiveText(line);
  const out = detail ? `${head}\n${detail}` : head;
  return out.length > MAX_BODY ? `${out.slice(0, MAX_BODY)}…` : out;
}

/** Bound the humanized body to the same read-time cap the feed applies. */
function capBody(text: string): string | undefined {
  if (!text) return undefined;
  return text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}…` : text;
}

// ALLOWLIST, not a denylist — anything absent here (including `recoveryKey`) is
// already out of the dedup fingerprint, so tagging a record for recovery can
// never split one failure into two cards.
const DEDUP_META_KEYS = [
  'error', 'err', 'reason', 'cause', 'code', 'status',
  'sessionId', 'taskId', 'runId', 'conversationId', 'agentId',
  'pluginId', 'jobName', 'host',
] as const;

/**
 * Subsystem roots that belong to Walnut itself, so a record from one is NOT a
 * plugin condition. Everything else with a root segment is treated as a plugin
 * (`plugin:<root>`), which is what makes an external sync plugin's wall of
 * `[<plugin>/http]` errors retire together the moment its next sync succeeds.
 *
 * DENYLIST rather than a registry lookup, on purpose: this bridge is installed
 * BY the logging layer's sink and must stay leaf-ish — its whole import closure
 * today is logging (subsystem, redact, index) + the store. Importing the plugin
 * registry (integration-loader) would pull in the config manager, task manager
 * and the plugin sandbox, and integration-loader itself logs through this very
 * sink, so the edge would be a cycle back into the module installing it. The
 * list is the complete set of `createSubsystemLogger` roots in src/ (plus the
 * `log.*` keys in logging/index.ts) — a new core subsystem must be added here,
 * and the cost of forgetting is only that its errors gain a recovery key nobody
 * ever signals (they behave exactly as they do today: they stay until dismissed).
 */
const CORE_SUBSYSTEM_ROOTS = new Set([
  // 'session' and 'obs' are core AND session-scoped: SESSION_SCOPED_ROOTS is
  // checked FIRST in recoveryKeyOf, so they get a `session:<sid>` key when the
  // log names one and fall through to "no lifecycle" here when it doesn't.
  'agent', 'audio', 'browser', 'bus', 'calendar', 'cron', 'daemon', 'git',
  'heartbeat', 'hook', 'memory', 'notif', 'obs', 'session', 'stt', 'subagent',
  'task', 'usage', 'web', 'ws',
  // plugin INFRASTRUCTURE, not one plugin's condition: a loader/registry failure
  // is not retired by any single plugin's sync succeeding.
  'plugin-loader', 'plugin-sources',
]);

/**
 * Subsystem roots whose errors belong to a SESSION rather than to a global
 * condition. A session error recovers when that session's next turn completes
 * cleanly, and expires when the session dies — so a `session:<sid>` key gives
 * the whole family (transport start, stream-convergence violations, unparseable
 * self-reports, and anything the session subsystem logs in future) a lifecycle
 * without each call site having to know about notifications.
 *
 * `obs` rides along because its session-scoped diagnostics (stream-convergence)
 * are about one session's stream, and are meaningless once it's gone.
 */
const SESSION_SCOPED_ROOTS = new Set(['session', 'obs']);

/** A card about one session or one task's session start: the family a host outage fans out into. */
function isSessionFamilyKey(key: string | undefined): boolean {
  return !!key && (key.startsWith('session:') || key.startsWith('task:'));
}

/**
 * Which recoverable condition a log error belongs to, or undefined for "no
 * lifecycle" (the record behaves exactly as it did before this feature).
 *
 * Precedence: an explicit `meta.recoveryKey` (a producer that knows best) →
 * `meta.pluginId` → a session/task scope for the session-family subsystems →
 * the subsystem's first path segment when it isn't core.
 * The subsystem fallback is what covers a plugin's own logger (`<plugin>/http`,
 * `plugin/<id>`) and its sync helpers without every log call having to remember
 * to pass pluginId.
 *
 * That fallback assumes a plugin's bespoke subsystem name IS its plugin id
 * (true today — the built-in one matches, and `plugin/<id>` from the loader is
 * read by id). A plugin that logs under some unrelated word would get a key its
 * own sync-success signal never sends, so its records would keep today's
 * behavior (stay until dismissed) rather than misbehave; the fix in that case is
 * to pass `pluginId` in the log meta.
 */
export function recoveryKeyOf(payload: ErrorNotifyPayload): string | undefined {
  const explicit = payload.meta?.recoveryKey;
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim();

  const pluginId = payload.meta?.pluginId;
  if (typeof pluginId === 'string' && pluginId.trim()) return `plugin:${pluginId.trim()}`;

  const root = payload.subsystem.split('/')[0]?.trim();

  // Session family: scope to the session (a clean turn recovers it, death
  // expires it), else to the task when that's the only id the log carried —
  // 'transport start failed' knows its taskId but not yet a session id, because
  // the session it was trying to start never existed.
  if (root && SESSION_SCOPED_ROOTS.has(root)) {
    const sessionId = payload.meta?.sessionId;
    if (typeof sessionId === 'string' && sessionId.trim()) return `session:${sessionId.trim()}`;
    const taskId = payload.meta?.taskId;
    if (typeof taskId === 'string' && taskId.trim()) return `task:${taskId.trim()}`;
    // Neither id: nothing to recover against, so no lifecycle (today's behavior).
    return undefined;
  }

  if (!root || CORE_SUBSYSTEM_ROOTS.has(root)) return undefined;
  // `plugin/<id>` (integration-loader's per-plugin logger) names the plugin in
  // the SECOND segment — its root is the generic word, so read one deeper.
  if (root === 'plugin') {
    const id = payload.subsystem.split('/')[1]?.trim();
    return id ? `plugin:${id}` : undefined;
  }
  return `plugin:${root}`;
}

/** Tests: the exact string whose hash becomes the dedupKey. Exported so a producer
 *  can assert that two of its log lines fold into ONE card, rather than asserting
 *  on a paraphrase of the rule and drifting from it. */
export function dedupFingerprintForTest(payload: ErrorNotifyPayload): string {
  return dedupFingerprint(payload);
}

/** A relative age ("1s ago", "3 min ago") in a dedup fingerprint. */
const RELATIVE_AGE = /\b\d+(?:\.\d+)?\s?(?:ms|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?)\s+ago\b/gi;

function dedupFingerprint(payload: ErrorNotifyPayload): string {
  // A plugin's condition is the PLUGIN's (its account, its API), and the task a
  // failed push named is context, not identity: with the sign-in expired, every
  // task the user touched minted its own "couldn't save a task change" card
  // (2026-10-05). The task still rides on the record as its deep link, and
  // follows the latest occurrence; a different error text is still its own card.
  // Unless the KEY itself names the task (`plugin:<id>:create:<taskId>`, one
  // refused create): that card is retired per task, so it must be minted per
  // task, or the first task's success would retire the card for the rest.
  const recoveryKey = recoveryKeyOf(payload);
  const taskId = payload.meta?.taskId;
  const pluginWideCondition = recoveryKey?.startsWith('plugin:') === true
    && !(typeof taskId === 'string' && taskId !== '' && recoveryKey.endsWith(`:${taskId}`));
  const stableMeta: Record<string, unknown> = {};
  for (const key of DEDUP_META_KEYS) {
    if (pluginWideCondition && key === 'taskId') continue;
    const value = payload.meta?.[key];
    if (value !== undefined) stableMeta[key] = value;
  }

  let meta = '';
  try {
    meta = JSON.stringify(stableMeta);
  } catch {
    meta = '[unserializable]';
  }
  // A relative age in an error ("Connection to devbox failed 1s ago: …") changes
  // with every retry and is never part of what failed: it split one session's
  // start failure into two cards (2026-10-08).
  return redactSensitiveText(`${payload.message}\n${meta}`).replace(RELATIVE_AGE, '<n> ago');
}

export interface LogErrorBridgeHooks {
  /**
   * A card with a recovery key was written. The server marks its session-family
   * tracker failing from here: recovery is an EDGE (recoverSessionErrors only
   * publishes for a key it saw fail), so a card the bridge raised on its own (a
   * stream-convergence violation after an otherwise clean turn) never retired on
   * the session's next clean result until this told the tracker about it.
   */
  onConditionRaised?: (recoveryKey: string) => void;
}

/**
 * Install the bridge. `broadcast` pushes the new record to connected UIs so the
 * bell updates live (the durable write alone only shows up after a refresh).
 */
export function installLogErrorNotifications(
  broadcast?: (name: string, data: unknown) => void,
  hooks?: LogErrorBridgeHooks,
): void {
  recentKeys.clear();
  recentKeyConditions.clear();
  setErrorNotificationSink((payload) => {
    // Producers that hand-publish a richer notification for the same failure
    // (e.g. server.ts's 'Subagent Error' with task ref + deep links) opt out
    // with `skipNotify: true` in the log meta — otherwise every such failure
    // lands in the feed TWICE under two different dedup keys.
    if (payload.meta?.skipNotify === true || isManagedDaemonUpdateDeferred(payload.message)) return;
    const now = Date.now();
    let dedupKey = `logerr:${payload.subsystem}:${djb2(dedupFingerprint(payload))}`;

    // sessionId/taskId in meta → deep-link targets on the card
    const sessionId = typeof payload.meta?.sessionId === 'string' ? payload.meta.sessionId : undefined;
    const taskId = typeof payload.meta?.taskId === 'string' ? payload.meta.taskId : undefined;
    // The condition this error belongs to, so a later success can retire it.
    const recoveryKey = recoveryKeyOf(payload);
    // The ROOT CAUSE it shares with other conditions (host link down), so one
    // daemon reconnect can retire the whole fan-out. Derived from the message
    // plus the error-ish meta strings — the route-5xx card's host is only ever
    // named inside meta.message, never structured.
    const causeText = [
      payload.message,
      ...['error', 'err', 'reason', 'cause', 'detail', 'message']
        .map((k) => payload.meta?.[k])
        .filter((v): v is string => typeof v === 'string'),
    ].join('\n');
    const metaHost = typeof payload.meta?.host === 'string' ? payload.meta.host : undefined;
    // Redacted first, like every other consumer of raw log text on this path:
    // a secret sitting where a pattern expects a host would otherwise be
    // persisted into the key and rendered as a group heading.
    const redactedCause = redactSensitiveText(causeText);
    // A producer that holds the error itself says its link-failure kind
    // (link-failure.ts) in `meta.linkFailureKind`: 'no-link' means the command never
    // reached the host, whatever words the dial failed with, so it is the host's
    // outage by kind, not by a wording this file must know. (`linkFailureKind`, since
    // other producers log a `linkFailure` sentence.)
    const noLink = payload.meta?.linkFailureKind === 'no-link';
    const causeKey = causeKeyForError({
      text: redactedCause,
      ...(metaHost ? { host: metaHost } : {}),
    }) ?? (noLink ? linkCauseKey(metaHost) : undefined);
    // One host outage is ONE card. A dead link to a host fails every session on
    // it at once, and each failure used to be its own card (2026-10-24: seven
    // "Couldn't start a session" and seven "A session hit an error" for one
    // clouddev outage). Folded by the cause, said plainly ("Cannot connect to
    // clouddev"), and retired by the cause's recovery: the host reconnecting.
    // Only for wording that says the link itself is down: a command that timed
    // out on a connected host stays its session's card, retired by that session.
    const outageHost = causeKey && isSessionFamilyKey(recoveryKey) && (noLink || namesLinkDown(redactedCause))
      ? hostOfCauseKey(causeKey) : null;
    if (outageHost && causeKey) dedupKey = outageCardKey(causeKey);

    // The storm absorber, on the card's final key (so a host outage's card is
    // released by the host's recovery, not held by a per-session key).
    const last = recentKeys.get(dedupKey);
    if (last && now - last < REPEAT_TTL_MS) return;
    pruneRecent(now);
    // Optimistically armed here (async persist below); re-armed OFF in the
    // catch so a failed write doesn't silence this error for a full TTL.
    recentKeys.set(dedupKey, now);
    // The RAW line the card keeps behind its Details toggle (was the body).
    const detail = buildDetail(payload);
    const cardRecoveryKey = outageHost ? causeKey : recoveryKey;
    const releaseKeys = [cardRecoveryKey, causeKey].filter((k): k is string => !!k);
    if (releaseKeys.length > 0) recentKeyConditions.set(dedupKey, releaseKeys);

    // Human copy. Note the ORDER relative to the dedupKey above: the fingerprint
    // hashes the RAW log message + stable meta and is computed BEFORE this, so
    // rewording a title here can never split one failure into two cards (nor
    // merge two). That independence is pinned by a test.
    //
    // `sanitize` is passed because this path reads RAW log meta, which can carry
    // a token inside an error string. The humanizer applies it to its inputs
    // before any rule runs — redacting the finished sentence instead would miss a
    // secret whose prefix got cut off by truncation.
    const human = outageHost ? hostOutageCopy(outageHost) : humanizeErrorNotification({
      title: payload.message,
      subsystem: payload.subsystem,
      ...(recoveryKey ? { recoveryKey } : {}),
      ...(payload.meta ? { meta: payload.meta } : {}),
    }, { sanitize: redactSensitiveText });
    const title = human.title.length > 120 ? `${human.title.slice(0, 120)}…` : human.title;
    // A title cut to its 120 characters loses the rest of the line (2026-11-05: the command a
    // daemon error named ended in "on…"), so the whole line leads the Details text.
    const fullDetail = withWholeLine(title, payload.message, detail);
    // On the cloud companion the sentence also says where this happened: the
    // feed is read on the Mac too, where the same card would read as a Mac failure.
    const body = capBody(withOriginNote(human.message));

    // Async wrapper because the side-thread suppression needs an awaited record
    // read, which the old fire-and-forget `void upsertNotification(...)` could
    // not do. Its `.catch` makes a failed dynamic import a log line, never an
    // unhandledRejection (this sink is installed during boot, where one is fatal).
    // Nobody awaits it, so it is kept store work (src/lib/kept-work.ts): a test's
    // end waits out the write and the hook after it, so a card one test set off
    // never lands in the next test's feed (2026-12-17: a cold import at load 140
    // held one past its test). In a server this only records the promise.
    void keepStoreWork((async () => {
      // Side threads are hidden asides: no list can show the session a card
      // would name, and the thread's transcript renders a TURN error in place.
      // But a thread that never initialized has no transcript to render into —
      // an init/spawn failure must still reach the human. The log line stays
      // for forensics either way; only the bell card is suppressed. A host
      // outage card is about every session on the host, so neither check applies.
      if (sessionId && !outageHost) {
        const [{ getSessionByClaudeId }, { isSideThreadLane }] = await Promise.all([
          import('../session-tracker.js'),
          import('../sessions/side-thread-fork.js'),
        ]);
        const rec = await getSessionByClaudeId(sessionId).catch(() => null);
        const initialized = !!rec && (!!rec.outputFile || rec.consumedOffset !== undefined);
        if (rec && isSideThreadLane(rec.lane) && initialized) return;
      }
      if (!outageHost && payload.subsystem === 'session' && payload.message === 'transport start failed' && taskId) {
        const { inboxOwnsStartFailure } = await import('../human-inbox/item-start-notification.js');
        if (await inboxOwnsStartFailure(taskId, sessionId).catch(() => false)) return;
      }
      await upsertNotification({
        kind: 'operation-error', severity: 'error', title, body,
        timestamp: now, dedupKey,
        category: human.category,
        ...(fullDetail ? { detail: fullDetail } : {}),
        // An outage card is about the host, not one of the sessions it stopped.
        ...(sessionId && !outageHost ? { sessionId } : {}),
        ...(taskId && !outageHost ? { taskId } : {}),
        ...(cardRecoveryKey ? { recoveryKey: cardRecoveryKey } : {}),
        ...(causeKey ? { causeKey } : {}),
      }).then(({ record, outcome }) => {
        // The card exists (new or folded): the condition it names is failing now.
        if (recoveryKey) hooks?.onConditionRaised?.(recoveryKey);
        // A first occurrence toasts; a later one (after the TTL window) patches the
        // existing card's count/body in place rather than re-toasting the UI.
        if (!broadcast || outcome === 'suppressed') return;
        broadcast(outcome === 'inserted' ? 'notification:new' : 'notification:updated', record);
      }).catch((err) => {
        // Persist failed → drop the TTL entry so the next occurrence retries
        // instead of being suppressed for a full window with nothing durable.
        if (recentKeys.get(dedupKey) === now) {
          recentKeys.delete(dedupKey);
          recentKeyConditions.delete(dedupKey);
        }
        // notif-subsystem logs are excluded from the sink, so this cannot loop.
        log.notif.warn('log-error bridge: failed to persist notification', {
          dedupKey, error: err instanceof Error ? err.message : String(err),
        });
      });
    })().catch((err) => {
      log.notif.warn('log-error bridge: suppression lookup failed', {
        dedupKey, error: err instanceof Error ? err.message : String(err),
      });
    }));
  });
}

/** Remove the bridge (stopServer / tests). */
export function uninstallLogErrorNotifications(): void {
  setErrorNotificationSink(null);
  recentKeys.clear();
  recentKeyConditions.clear();
}
