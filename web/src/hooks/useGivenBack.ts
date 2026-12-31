/**
 * An answer he took back stands in the session's message box again (hooks/handed-back.ts). Once he answers the same thing
 * anywhere else, on a card, in the letter, on his phone, those words go from the box: he decided against them, and one press of
 * Enter would send them. Only that paragraph goes, exactly as it was given back (utils/drafts.ts takeFromDraft).
 *
 * The server says what the words had answered (`session:answer-given-back`) and whether he answered it since
 * (src/core/sessions/given-back.ts); a line he typed in the chat answered nothing by name and is never touched.
 *
 * The words belong to a draft, not to the box on screen: they are noted with its key (a page of the session has its own), and
 * leave it whether or not a box shows it. Every open page keeps its own list, since a box he left with the caret in it does not
 * hear what another page wrote; the stored copy is for a page loaded again. A browser that was not open at the Stop has the
 * words by the draft's mirror and no note of them: they go there once a page that has one is open.
 */
import { useEffect, useRef } from 'react';
import { apiGet } from '@/api/client';
import { draftHoldsWords, readDraftJson, takeFromDraft, writeDraftJson } from '@/utils/drafts';
import { log } from '@/utils/log';
import { useLeanCallback } from './useLeanCallback';
import { useEvent } from './useWebSocket';
import { marksOnly } from '../../../src/lib/threads-change';

/** src/core/sessions/given-back.ts AnswerTo and `session:answer-given-back` (src/core/event-types.ts), handed back to the server as they came. */
type AnswerTo = { kind: string; id: string; task?: string };
interface GivenBackEvent { row: string; to: AnswerTo[]; at: string }
/** One row's words, in the draft `key` since `at`. */
interface Kept { row: string; key: string; text: string; files?: string[]; at: number; to?: AnswerTo[]; since?: string }

const KEEP_MS = 7 * 24 * 3600_000;
const KEEP_MAX = 20;
/** The box writes its draft a moment after the words come back: before that, a draft without them says nothing. */
const LANDS_MS = 5_000;
const CHECK_MS = 400;

const listKey = (sessionId: string): string => `given-back:${sessionId}`;
const stored = (sessionId: string): Kept[] => readDraftJson<Kept[]>(listKey(sessionId)) ?? [];
/** `list` with `k` as `now` (none: without it). One row can stand in two drafts, two pages of the session open at the Stop. */
const put = (list: readonly Kept[], k: Pick<Kept, 'row' | 'key'>, now?: Kept): Kept[] => [...list.filter((x) => x.row !== k.row || x.key !== k.key), ...(now ? [now] : [])].slice(-KEEP_MAX);

interface Page { of: string; list: Kept[] }
/** On this page's list and on the stored one, whose other rows stay as another page left them. */
function keep(page: Page, k: Pick<Kept, 'row' | 'key'>, now?: Kept): void {
  page.list = put(page.list, k, now);
  const list = put(stored(page.of), k, now);
  writeDraftJson(listKey(page.of), list.length ? list : undefined);
}

export interface GivenBackWords { row: string; text: string; files: string[] }

/** Returns what notes the words a Stop just put in the draft `key`. */
export function useGivenBack(sessionId: string): (key: string, words: readonly GivenBackWords[]) => void {
  const mine = useRef<Page>({ of: '', list: [] });
  if (mine.current.of !== sessionId) mine.current = { of: sessionId, list: stored(sessionId) };
  // What an answer was to can be told before its words come back.
  const early = useRef(new Map<string, { to: AnswerTo[]; since: string }>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const busy = useRef(false);

  const check = useLeanCallback(async () => {
    const page = mine.current;
    for (const k of [...page.list]) {
      let answered: AnswerTo | undefined;
      for (const to of k.to ?? []) {
        const said = await apiGet<{ answered: boolean }>(`/api/sessions/${encodeURIComponent(page.of)}/answered-since`, { to: JSON.stringify(to), since: k.since! }, { quietStatuses: [404, 501], timeoutMs: 10_000 }).catch(() => null);
        if (said?.answered) { answered = to; break; }
      }
      if (answered) {
        log.info('session-panel', 'words he took back left the draft: he answered that elsewhere', { sessionId: page.of, messageId: k.row, kind: answered.kind });
        takeFromDraft(k.key, k.text, k.files);
        keep(page, k);
        continue;
      }
      // Sent, taken out or changed by him: they are his own by now.
      const age = Date.now() - k.at;
      if (age > KEEP_MS || (age > LANDS_MS && !draftHoldsWords(k.key, k.text, k.files))) keep(page, k);
    }
  }, []);
  /** One check at a time, soon after the first word of a change: a steady stream never puts it off. */
  const soon = useLeanCallback(() => {
    if (timer.current !== undefined || !mine.current.list.length) return;
    timer.current = setTimeout(() => {
      timer.current = undefined;
      if (busy.current) { soon(); return; }
      busy.current = true;
      void check().finally(() => { busy.current = false; });
    }, CHECK_MS);
  }, [check]);

  const note = useLeanCallback((key: string, words: readonly GivenBackWords[]) => {
    const page = mine.current;
    for (const w of words) {
      const now: Kept = { row: w.row, key, text: w.text, ...(w.files.length ? { files: w.files } : {}), at: Date.now(), ...early.current.get(w.row) };
      early.current.delete(w.row);
      keep(page, now, now);
    }
    soon();
  }, [soon]);

  useEvent('session:answer-given-back', (data) => {
    const d = data as GivenBackEvent, page = mine.current, its = page.list.filter((x) => x.row === d.row);
    if (!its.length) {
      const was = early.current.get(d.row);
      early.current.set(d.row, { to: [...(was?.to ?? []), ...d.to], since: was?.since ?? d.at });
      for (const row of early.current.keys()) { if (early.current.size <= KEEP_MAX) break; early.current.delete(row); }
      return;
    }
    for (const k of its) keep(page, k, { ...k, to: [...(k.to ?? []), ...d.to], since: k.since ?? d.at });
    soon();
  });
  // Whatever may say that he answered; asked only while such words stand in a draft.
  useEvent('session:message-queued', soon);
  useEvent('human-inbox:answered', soon);
  useEvent('human-inbox:letter', soon);
  useEvent('board:changed', soon);
  useEvent('org-threads:changed', (data) => { if (!marksOnly(data)) soon(); });
  useEvent('task:updated', soon);
  useEvent('_ws:reconnected', soon);
  useEffect(() => { soon(); return () => { clearTimeout(timer.current); timer.current = undefined; }; }, [sessionId, soon]);
  return note;
}
