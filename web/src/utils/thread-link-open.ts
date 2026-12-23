/**
 * A click on a thread id link (`a.thread-link`, utils/id-links.ts; experiment thread_id_links).
 *
 * The id names no task, so the click asks the server once where the thread lives
 * (GET /api/v1/threads/:id/holder, src/web/routes/thread-holder-v1.ts) and the app's window
 * opens it there (components/org/ThreadLinkOpener.tsx: the Threads view of that task, at that
 * card). Resolved on click, never on render: a chat that names many ids asks nothing until one
 * is clicked, and the answer is kept (utils/thread-link-facts.ts) for the link's hover.
 *
 * Never a dead or hanging link: the ask has one deadline for all of it (its wait for a connection
 * and its quiet retries too), it goes in the lane of what the person waits on, the link shows it is
 * busy meanwhile, and every outcome but an open says so in a short note beside the link: an id no
 * thread has, a thread whose task was deleted (the server says so: 404 task_gone, so nothing opens a
 * task that is not there), and an ask that failed, which is never kept, so the next click asks again
 * (2026-12-15, a walk on the deployed build: a deleted task's thread did nothing on its first click,
 * and once, with the server's other hosts away, a click opened nothing and said nothing). A thread of
 * a task nothing can show the Threads of (one that never had a chat: the server says `no_view`) says
 * so too, where the click used to select that task and say nothing about the thread (2026-12-16).
 *
 * One rule maps a lookup to what the click does (`clickOutcome`): the thread's card opens, or a note
 * says why it cannot; tests/web/thread-link-open-outcomes.test.ts enumerates the outcomes from here.
 */
import { apiGet } from '@/api/client';
import { ApiError } from '@/api/api-error';
import { isPopoutPath } from '@/popout/openPopout';
import { log } from '@/utils/log';
import { openThreadHere } from './thread-open-here';
import { noteThreadLookup, THREAD_TASK_GONE, type ThreadFound } from './thread-link-facts';

/** The app's window opens a found thread on it: `detail` is ThreadOpenRequest. */
export const OPEN_THREAD_EVENT = 'walnut:open-thread-link';
/** A pop-out has no Threads view of its own: it asks the app's window to open the thread. */
export const OPEN_THREAD_CHANNEL = 'walnut-open-thread';
export interface ThreadOpenRequest { threadId: string; node: string }

export const LOOKUP_MS = 5_000;
const NOTE_MS = 4_000;
const asking = new Set<string>();

export type Lookup = { kind: 'found'; hit: ThreadFound } | { kind: 'no_view'; hit: ThreadFound } | { kind: 'missing' } | { kind: 'gone' } | { kind: 'failed' };

/** The note each outcome that opens nothing shows. */
export const THREAD_LINK_NOTES = {
  no_view: "This thread's task has no chat yet, so its card has nowhere to open.",
  missing: 'No thread has this id.',
  gone: `${THREAD_TASK_GONE}.`,
  failed: 'Could not find this thread just now. Try again.',
} as const satisfies Record<Exclude<Lookup['kind'], 'found'>, string>;

/** What a click does with a lookup's answer: the thread's card opens, or a note says why it cannot. */
export type ClickOutcome = { open: ThreadOpenRequest } | { note: string };

export function clickOutcome(threadId: string, r: Lookup): ClickOutcome {
  if (r.kind === 'found') return { open: { threadId, node: r.hit.node } };
  return { note: THREAD_LINK_NOTES[r.kind] };
}

const codeOf = (err: ApiError) => (err.body as { error?: { code?: unknown } } | undefined)?.error?.code;

export async function lookupThreadHolder(threadId: string): Promise<Lookup> {
  // One deadline for the whole ask: the request's own timeout starts only once it has a connection.
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), LOOKUP_MS);
  try {
    const r = await apiGet<{ task_id: string; title?: string; closed?: boolean; no_view?: boolean }>(
      `/api/v1/threads/${encodeURIComponent(threadId)}/holder`, undefined,
      { timeoutMs: LOOKUP_MS, signal: deadline.signal, quietStatuses: [404, 503], priority: 'interactive' },
    );
    const hit: ThreadFound = { node: r.task_id, ...(r.title ? { title: r.title } : {}), ...(r.closed ? { closed: true } : {}) };
    noteThreadLookup(threadId, hit);
    return { kind: r.no_view ? 'no_view' : 'found', hit };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      const gone = codeOf(err) === 'task_gone';
      noteThreadLookup(threadId, gone ? 'gone' : null);
      return { kind: gone ? 'gone' : 'missing' };
    }
    log.warn('threads', 'thread link lookup failed', { threadId, error: err instanceof Error ? err.message : String(err) });
    return { kind: 'failed' };
  } finally {
    clearTimeout(timer);
  }
}

/** Ask the app's window to open a thread whose holder is known. */
export function requestThreadOpen(req: ThreadOpenRequest): void {
  if (isPopoutPath(window.location.pathname) && typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel(OPEN_THREAD_CHANNEL);
    channel.postMessage(req);
    channel.close();
    return;
  }
  window.dispatchEvent(new CustomEvent<ThreadOpenRequest>(OPEN_THREAD_EVENT, { detail: req }));
}

export function openThreadLink(threadId: string, anchor?: HTMLElement): void {
  // threads_ref_cards: it opens where he clicked (org/ThreadPeek.tsx), never in the task that owns it.
  if (openThreadHere(threadId, anchor ?? null)) return;
  if (asking.has(threadId)) return;
  asking.add(threadId);
  // A note an earlier click left is about that click: it goes now, so a "try again" never stays up
  // beside the thread this click opens (2026-12-15 review: it floated over the opened Threads view).
  hideThreadLinkNote();
  anchor?.setAttribute('aria-busy', 'true');
  // Taken now: the lookup's answer redraws the text, and this anchor leaves the page with it.
  const at = anchor?.getBoundingClientRect() ?? null;
  void lookupThreadHolder(threadId).then((r) => {
    asking.delete(threadId);
    anchor?.removeAttribute('aria-busy');
    const out = clickOutcome(threadId, r);
    if ('open' in out) {
      log.info('threads', 'thread link opened', { threadId, taskId: out.open.node, closed: r.kind === 'found' && !!r.hit.closed });
      requestThreadOpen(out.open);
      return;
    }
    log.info('threads', 'thread link not opened', { threadId, why: r.kind, ...('hit' in r ? { taskId: r.hit.node } : {}) });
    showThreadLinkNote(at, out.note);
  });
}

let note: { el: HTMLElement; timer: number } | null = null;

/** The note on screen, if any, goes. */
function hideThreadLinkNote(): void {
  if (!note) return;
  window.clearTimeout(note.timer);
  note.el.remove();
  note = null;
}

/** A short note beside the link (or at the top of the window), read out by a screen reader. */
export function showThreadLinkNote(rect: DOMRect | null, text: string): void {
  hideThreadLinkNote();
  const el = document.createElement('div');
  // The family's tooltip (styles/overlay-family.css): small, beside the link, gone by itself.
  el.className = 'wn-tip thread-link-note';
  el.setAttribute('role', 'status');
  el.setAttribute('data-testid', 'thread-link-note');
  el.textContent = text;
  document.body.append(el);
  const win = window;
  const width = el.offsetWidth;
  const left = rect ? Math.max(8, Math.min(rect.left, win.innerWidth - width - 8)) : Math.max(8, (win.innerWidth - width) / 2);
  const below = rect ? rect.bottom + 6 : 16;
  const top = rect && below + el.offsetHeight > win.innerHeight - 8 ? rect.top - el.offsetHeight - 6 : below;
  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(Math.max(8, top))}px`;
  note = { el, timer: window.setTimeout(() => { el.remove(); if (note?.el === el) note = null; }, NOTE_MS) };
}
