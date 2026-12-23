/**
 * One matter, one thread, by the object it is about (experiment threads_one_matter_open; design note
 * 28, 2026-12-08, the user: agents kept opening a new thread for a matter already open, "I keep
 * asking agent keep give new thread and create so many therad"). The object a thread is about is
 * what its words name exactly: its `ref`, and the links, letter ids and ticket keys in its title or
 * its first post. Two threads naming the same object are one matter: an agent, cron job or trigger
 * opening a second one writes on the open one instead (threads-store.ts openNodeThread), and an
 * agent never makes one a sub-thread of the other (thread-layers.ts). Words that only resemble
 * each other decide nothing here: that is the meaning check's (thread-one-matter-check.ts).
 * Pure.
 */
import { isPointerThread } from './thread-requests.js';
import type { OrgThread } from './threads-model.js';

/** A link, its case, query, fragment and trailing slash folded: the same page however it was pasted. */
const URL_RE = /\bhttps?:\/\/[^\s<>()[\]{}"'`]+/gi;
const LETTER_RE = /\blt-[a-z0-9]{6,32}\b/gi;
/**
 * A ticket or review key (ABC-1234, CR-123456): two to ten capitals, a dash, at least three digits,
 * and nothing more of the number after it (CVE-2024-1234 names no key CVE-2024).
 */
const KEY_RE = /\b[A-Z]{2,10}-\d{3,}\b(?![-.]\d)/g;
/** Standards, ciphers, encodings and zones named the same way, never an object of work. */
const NOT_KEYS = new Set(['ISO', 'UTF', 'RFC', 'SHA', 'MD', 'TLS', 'SSL', 'HTTP', 'IPV', 'AES', 'RSA', 'DES', 'GPT', 'UTC', 'GMT', 'PST', 'PDT', 'ARM', 'CVE']);
/** A thread naming more objects than this is a list of them (a digest), about none in particular. */
const NAMES_MAX = 3;
/** A link to one of these pages names no object of its own (a home page, a search, a dashboard). */
const BARE_PATH = /^\/?(?:index\.html?)?$/i;

function urlKey(raw: string): string | null {
  const s = raw.replace(/[.,;:!?)\]}>'"`]+$/, '');
  try {
    const u = new URL(s);
    const p = u.pathname.replace(/\/+$/, '');
    // Its query may name the object (/view?id=42): kept, its keys in order; the fragment is only a place on the page.
    const q = [...u.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join('&');
    if (BARE_PATH.test(p) && !q) return null;
    return `url:${u.host.toLowerCase()}${p}${q ? `?${q}` : ''}`;
  } catch {
    return null;
  }
}

/** The objects words name: links, letter ids, ticket keys. */
export function objectsIn(words: string | undefined): Set<string> {
  const out = new Set<string>();
  if (!words) return out;
  for (const m of words.match(URL_RE) ?? []) { const k = urlKey(m); if (k) out.add(k); }
  for (const m of words.match(LETTER_RE) ?? []) out.add(`letter:${m.toLowerCase()}`);
  for (const m of words.match(KEY_RE) ?? []) if (!NOT_KEYS.has(m.split('-')[0]!)) out.add(`key:${m}`);
  return out;
}

/**
 * The object a `ref` names when it is one: a link, a letter, a key. A task id or a mail's subject is
 * no object of its own (two questions about one task, or one sender's mails, are not one matter).
 */
export function refObject(ref: string | undefined): string | null {
  const named = [...objectsIn(ref?.trim())];
  return named.length === 1 ? named[0]! : null;
}

export interface ObjectWords { ref?: string; title?: string; text?: string }

/**
 * Every object a thread names: what it is about, and what its title and first post name when they
 * name no more than NAMES_MAX (a digest of ten tickets takes none of them).
 */
export function objectsOf(w: ObjectWords): Set<string> {
  const named = new Set<string>([...objectsIn(w.title), ...objectsIn(w.text)]);
  const out = aboutObjects(w);
  if (named.size <= NAMES_MAX) for (const o of named) out.add(o);
  return out;
}

/**
 * The objects a thread is ABOUT: its ref, what its title names, and its first post's object when that
 * post names only one. A first post naming several links only mentions them (a design page, a log, a
 * dashboard): on his data copy of 12-08, joining on every link of both sides joined 16 opens, 5 of
 * them on one node by one shared link; about-objects against named objects joined 6, the repeat
 * that showed the bug among them.
 */
export function aboutObjects(w: ObjectWords): Set<string> {
  const out = objectsIn(w.title);
  const r = refObject(w.ref);
  if (r) out.add(r);
  const named = objectsIn(w.text);
  if (named.size === 1) for (const o of named) out.add(o);
  return out;
}

/** What the first post said beside its summary is in the Description (thread-one-body.ts), so both are its words. */
const threadWords = (t: OrgThread): ObjectWords => ({ ref: t.opener?.ref, title: t.title, text: t.opener && [t.opener.text, t.description].filter(Boolean).join('\n\n') });

/**
 * The open thread of `threads` that names an object `input` is about (the one written on last when
 * several do), with the object; null when none. `skip`: a thread the open may not join.
 */
export function openThreadOnObject(threads: readonly OrgThread[], input: ObjectWords, skip?: (t: OrgThread) => boolean): { thread: OrgThread; object: string } | null {
  const want = aboutObjects(input);
  if (!want.size) return null;
  let best: { thread: OrgThread; object: string } | null = null;
  for (const t of threads) {
    if (t.closed || t.movedTo || isPointerThread(t) || skip?.(t)) continue;
    const object = [...objectsOf(threadWords(t))].find((o) => want.has(o));
    if (!object) continue;
    if (!best || t.updatedAt > best.thread.updatedAt) best = { thread: t, object };
  }
  return best;
}

/** The object one of two threads is about and the other names, or null. */
export function sharedObject(a: OrgThread, b: OrgThread): string | null {
  const [wa, wb] = [threadWords(a), threadWords(b)];
  const nb = objectsOf(wb);
  const na = objectsOf(wa);
  return [...aboutObjects(wa)].find((o) => nb.has(o)) ?? [...aboutObjects(wb)].find((o) => na.has(o)) ?? null;
}
