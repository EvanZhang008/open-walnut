/**
 * The draft store's mirror (utils/drafts.ts): every draft key this browser writes goes up to the
 * server (src/web/routes/drafts.ts), and the server's copy comes back down before the first render
 * and whenever the window comes back to the front, so a draft survives cleared browser data and
 * reaches every other browser of this Walnut. Last writer wins per key, by the stamps kept here.
 *
 * The store hands it what only the store knows (startDraftMirror): its revisions and open boxes,
 * and which words a send took. Moved out of drafts.ts unchanged.
 */
import { apiGet, apiPut } from '@/api/client';
import { getDeviceToken } from '@/api/device-token';
import { log } from '@/utils/log';
import { foldPending, hasCredential, isDraftKey, MAX_SYNCED_DRAFT_LEN, planDraftMerge, type DraftEntry } from './draft-merge';
import { onLocalStorageWrite, rawLocalStorage } from './ui-prefs-sync';

/** What the draft store tells the mirror (drafts.ts initDraftSync). */
export interface DraftMirrorStore {
  /** A write of a draft key in this window, from any code path: the store's revision and its boxes. */
  written(key: string, value: string | null): void;
  /** A server copy of words a send from this window took: no draft. */
  isSentCopy(key: string, text: string | null, stampedAt: number): boolean;
  /** A server copy was adopted into this browser: a new revision of the key. */
  adopted(key: string): void;
  /** Tell the key's open boxes what it holds now. */
  show(key: string): void;
  /** The server's drafts were read for the first time, or could not be. */
  read(): void;
  /** The page is going: every box writes the words it still holds, before the last save goes up. */
  saveOwed(): void;
}
let store: DraftMirrorStore | null = null;

/** When this browser last wrote each draft key (deletes included). */
const META_KEY = 'walnut-drafts-meta';
const FLUSH_DEBOUNCE_MS = 800;
/** After a failed save (the request's own quiet retries spent), the next waits, doubling to the cap. */
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 60_000;
const PULL_MIN_GAP_MS = 3_000;
/** The first pull when the render does not wait for it: a stalled server's answer still lands. */
const BACKGROUND_PULL_MS = 15_000;
/** The server keeps a removal 30 days; a stamp for a key with no words here goes after that. */
const META_KEEP_MS = 30 * 86_400_000;
/** fetch keepalive refuses a body over 64 KB. */
const KEEPALIVE_MAX_BYTES = 60 * 1024;

/** When this browser last wrote each draft key: the refused-send records check their stamp against it (drafts.ts). */
export function readDraftMeta(): Record<string, number> {
  try {
    const parsed = JSON.parse(rawLocalStorage.get(META_KEY) ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, number> : {};
  } catch { return {}; }
}
function writeMeta(meta: Record<string, number>): void {
  try { rawLocalStorage.set(META_KEY, JSON.stringify(meta)); } catch { /* quota */ }
}

let pending = new Map<string, DraftEntry>();
let flushTimer: ReturnType<typeof setTimeout> | undefined;
/** The save on its way, if any: one at a time, so a slow server gets one PUT per window, not one per pause. */
let inFlight: Promise<void> | null = null;
/** The words of that save: a page leaving meanwhile sends them again with keepalive. */
let sending: Map<string, DraftEntry> | null = null;
let failures = 0;

function schedule(ms: number): void {
  clearTimeout(flushTimer);
  flushTimer = setTimeout(() => { void flush(); }, ms);
}

/** The wait after `n` failed saves in a row: 5 s, 10 s, 20 s ... up to a minute. */
export function draftRetryDelay(n: number): number {
  return Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** Math.max(0, n - 1));
}

async function flush(): Promise<void> {
  // Words typed while a save is out go in the next one, sent when it is back.
  if (inFlight || pending.size === 0) return;
  const batch = pending;
  pending = new Map();
  sending = batch;
  inFlight = (async () => {
    try {
      // A save nobody clicked: tried again quietly first (api/background-retry.ts), and a
      // failure is only logged. The words stay in this browser whatever the server says.
      // keepalive: a reload while it is out does not cancel it. The timeout outlasts the
      // server's own wait for a busy file (routes/drafts.ts), so a busy store answers 503.
      await apiPut('/api/drafts', { drafts: Object.fromEntries(batch) }, { background: true, quietRetry: true, keepalive: true, timeoutMs: 20_000 });
      failures = 0;
    } catch (err) {
      // Kept for the next try, under anything typed since (the newer stamp wins).
      for (const [key, entry] of batch) foldPending(pending, key, entry);
      failures++;
      log.warn('drafts', 'draft mirror write failed, retrying', { keys: batch.size, failures, error: err instanceof Error ? err.message : String(err) });
    }
  })();
  await inFlight;
  inFlight = null;
  sending = null;
  if (pending.size > 0) schedule(failures > 0 ? draftRetryDelay(failures) : 0);
}

function onWrite(key: string, value: string | null): void {
  if (!isDraftKey(key)) return;
  // The store first: its revision of the key, and the boxes of this window that show it (two boxes
  // of one object, a question's card and the panel composer aimed at it, show the same words).
  store?.written(key, value);
  const meta = readDraftMeta();
  // A remove of a draft this browser never wrote nor took from the server is not news.
  if (value === null && meta[key] === undefined) return;
  const ts = Math.max(Date.now(), (meta[key] ?? 0) + 1);
  meta[key] = ts;
  writeMeta(meta);
  // Too long, or holding a credential: kept in this browser only. Its stamp still
  // counts, so an older copy elsewhere never wins over it here. A credential that
  // replaced words the server holds goes up as a removal of those words.
  if (value !== null && value.length > MAX_SYNCED_DRAFT_LEN) return;
  if (value !== null && hasCredential(value)) { foldPending(pending, key, { v: null, ts }); schedule(FLUSH_DEBOUNCE_MS); return; }
  foldPending(pending, key, { v: value, ts });
  // A clear (sent, or the box emptied) is one event, not a run of keystrokes: it goes
  // up at once, so a window closed right after it (no pagehide under automation, a
  // crash) leaves no stale words on the server for the next browser to bring back.
  schedule(value === null ? 0 : FLUSH_DEBOUNCE_MS);
}

function flushKeepalive(): void {
  store?.saveOwed();
  // The save still on its way goes too: the page leaving may cut it.
  const all = new Map(sending ?? []);
  for (const [key, entry] of pending) foldPending(all, key, entry);
  if (all.size === 0) return;
  clearTimeout(flushTimer);
  const entries = [...all].sort((a, b) => b[1].ts - a[1].ts);
  const body: Record<string, DraftEntry> = {};
  let bytes = 16;
  for (const [key, entry] of entries) {
    const size = key.length + (entry.v?.length ?? 4) * 3 + 32;
    if (bytes + size > KEEPALIVE_MAX_BYTES) continue;
    body[key] = entry;
    bytes += size;
  }
  // What did not fit is still in localStorage, stamped newer: the next boot pushes it.
  pending = new Map();
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = getDeviceToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    // Offline: nothing is lost, the local stamps are newer and the next boot pushes them.
    void fetch('/api/drafts', { method: 'PUT', headers, body: JSON.stringify({ drafts: body }), keepalive: true }).catch(() => {});
  } catch { /* best effort */ }
}

function localView() {
  const meta = readDraftMeta();
  return {
    meta,
    view: {
      get: (key: string) => rawLocalStorage.get(key),
      ts: (key: string) => meta[key],
      keys: () => {
        const out: string[] = [];
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && isDraftKey(k)) out.push(k);
          }
        } catch { /* storage off */ }
        return out;
      },
    },
  };
}

/** Read the server's drafts and merge them here; `notify` tells open boxes about adopted ones. */
async function pull(notify: boolean, timeoutMs: number): Promise<void> {
  const res = await apiGet<{ drafts: Record<string, DraftEntry> }>('/api/drafts', undefined, { timeoutMs });
  const { meta, view } = localView();
  const plan = planDraftMerge(res.drafts ?? {}, view);
  const adopted: string[] = [];
  for (const [key, entry] of Object.entries(plan.adopt)) {
    // A write waiting to go up is newer than anything the server could hold.
    if (pending.has(key)) continue;
    // Words this window sent are not a draft, however the copy is stamped:
    // this browser's value (or none, for one kept here only) goes back up over it.
    if (store?.isSentCopy(key, entry.v, entry.ts)) {
      const ts = Math.max(Date.now(), entry.ts + 1);
      const v = rawLocalStorage.get(key);
      meta[key] = ts;
      foldPending(pending, key, { v: v === null || v.length > MAX_SYNCED_DRAFT_LEN || hasCredential(v) ? null : v, ts });
      continue;
    }
    try {
      if (entry.v === null) rawLocalStorage.remove(key);
      else rawLocalStorage.set(key, entry.v);
      meta[key] = entry.ts;
      store?.adopted(key);
      adopted.push(key);
    } catch { /* quota */ }
  }
  for (const [key, entry] of Object.entries(plan.push)) {
    meta[key] = entry.ts;
    foldPending(pending, key, entry);
  }
  // A removal's stamp outlives the server's tombstone for no use.
  const horizon = Date.now() - META_KEEP_MS;
  for (const [key, ts] of Object.entries(meta)) {
    if (ts < horizon && !pending.has(key) && rawLocalStorage.get(key) === null) delete meta[key];
  }
  writeMeta(meta);
  if (pending.size) schedule(FLUSH_DEBOUNCE_MS);
  if (notify) for (const key of adopted) store?.show(key);
  if (adopted.length || Object.keys(plan.push).length) {
    log.info('drafts', 'drafts merged with the server', { adopted: adopted.length, pushed: Object.keys(plan.push).length });
  }
}

let lastPullAt = 0;
function pullSoon(): void {
  if (Date.now() - lastPullAt < PULL_MIN_GAP_MS) return;
  lastPullAt = Date.now();
  void pull(true, 5_000).catch(() => { /* offline: local drafts stand */ });
}

/**
 * Merge the server's drafts into this browser, then mirror every draft write. Never throws;
 * offline keeps this browser's drafts.
 */
export async function startDraftMirror(s: DraftMirrorStore, opts: { firstRead?: 'before-render' | 'background' } = {}): Promise<void> {
  store = s;
  onLocalStorageWrite(onWrite);
  lastPullAt = Date.now();
  if (opts.firstRead === 'background') {
    // The console renders on this browser's drafts at once (console-boot.ts); the server's copy is
    // shown in the boxes when it answers, as a pull on focus is.
    void pull(true, BACKGROUND_PULL_MS).catch(() => { /* offline: this browser's drafts stand */ }).then(() => s.read());
  } else {
    try {
      await pull(false, 2_500);
    } catch { /* offline or an older server: this browser's drafts stand */ }
    s.read();
  }
  window.addEventListener('pagehide', flushKeepalive);
  window.addEventListener('focus', pullSoon);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pullSoon();
    else flushKeepalive();
  });
  window.addEventListener('online', () => { void flush(); });
}
