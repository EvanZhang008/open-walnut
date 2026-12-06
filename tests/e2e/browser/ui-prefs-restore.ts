import type { BrowserContext } from '@playwright/test'

/**
 * Put the shared fixture server's UI prefs back the way a test found them.
 *
 * isolateUiPrefs (todo-panel-helpers.ts) keeps a page off `/api/ui-prefs` on the ONE fixture
 * server every spec file shares. A test that must see the real round trip takes that stub off,
 * and then everything its page mirrors (the view it picks, its folds, its Recent opens) lands on
 * the server for every later spec file to adopt at boot: on 2026-12-05 recent-opened-tab left
 * `walnut-todo-active-section = recent` there, and session-voice-selection, later in the same CI
 * leg, opened on View: Recent and never found its task.
 *
 * So such a test reads the server's prefs before it takes the stub off (snapshotUiPrefs) and
 * puts back every key that changed after it (restoreUiPrefs, from an afterEach or a finally).
 */
interface PrefEntry { v: string | null; ts: number }
export interface UiPrefsSnapshot { base: string; prefs: Record<string, PrefEntry> }

async function readPrefs(base: string): Promise<Record<string, PrefEntry>> {
  const res = await fetch(`${base}/api/ui-prefs`)
  if (!res.ok) throw new Error(`GET /api/ui-prefs: ${res.status} ${await res.text()}`)
  return ((await res.json()) as { prefs?: Record<string, PrefEntry> }).prefs ?? {}
}

async function putPrefs(base: string, prefs: Record<string, PrefEntry>): Promise<void> {
  const res = await fetch(`${base}/api/ui-prefs`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefs }),
  })
  if (!res.ok) throw new Error(`PUT /api/ui-prefs: ${res.status} ${await res.text()}`)
}

/** The keys whose value now differs from the snapshot's (a missing key and a tombstone read the same). */
function changedKeys(before: Record<string, PrefEntry>, now: Record<string, PrefEntry>): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(now)])]
    .filter((k) => (before[k]?.v ?? null) !== (now[k]?.v ?? null))
}

/** The server's prefs as they are now. Call it BEFORE the stub comes off. */
export async function snapshotUiPrefs(base: string): Promise<UiPrefsSnapshot> {
  return { base, prefs: await readPrefs(base) }
}

/**
 * Every key that changed since `snap` gets its old value back (a key that was not there gets a
 * tombstone, the route's delete). The context's pages are cut off and closed first, so nothing
 * they still send (a debounced batch, the pagehide flush) lands after the restore; then it reads
 * again until the server holds the snapshot's values. Call it from an afterEach: it ends the pages.
 */
export async function restoreUiPrefs(context: BrowserContext, snap: UiPrefsSnapshot): Promise<void> {
  await context.route(/\/api\/ui-prefs(\?|$)/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: route.request().method() === 'GET' ? '{"prefs":{}}' : '{"ok":true}',
  }).catch(() => undefined))
  // Closed now, so their pagehide flush meets the route above instead of landing after the restore.
  await Promise.all(context.pages().map((p) => p.close()))
  const until = Date.now() + 15_000
  for (;;) {
    const now = await readPrefs(snap.base)
    const changed = changedKeys(snap.prefs, now)
    if (changed.length === 0) return
    if (Date.now() > until) throw new Error(`ui-prefs still differ from the test's start: ${changed.join(', ')}`)
    // A write wins only with a ts at least the stored one (last writer wins). A tombstone first:
    // a list the server unions (the Recent opens) takes an older value back only over a null.
    const ts = (k: string) => Math.max(Date.now(), (now[k]?.ts ?? 0) + 1)
    const stamps = Object.fromEntries(changed.map((k) => [k, ts(k)]))
    await putPrefs(snap.base, Object.fromEntries(changed.map((k) => [k, { v: null, ts: stamps[k] }])))
    const back = changed.filter((k) => typeof snap.prefs[k]?.v === 'string')
    if (back.length) await putPrefs(snap.base, Object.fromEntries(back.map((k) => [k, { v: snap.prefs[k].v, ts: stamps[k] + 1 }])))
  }
}
