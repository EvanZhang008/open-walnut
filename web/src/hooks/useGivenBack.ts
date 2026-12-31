/**
 * An answer he took back stands in the session's message box again (hooks/handed-back.ts). Once he answers the same thing
 * anywhere else, on a card, in the letter, on his phone, those words go from the box: he decided against them, and one press of
 * Enter would send them. Only that paragraph goes, exactly as it was given back (chat/prefill-place.ts 'withdraw').
 *
 * The server says what the words had answered (`session:answer-given-back`) and whether he answered it since
 * (src/core/sessions/given-back.ts); a line he typed in the chat answered nothing by name and is never touched. What stands in
 * the box is kept beside its draft, so a page loaded again, or one that slept while he answered on his phone, still knows it.
 */
import { useCallback, useEffect, useRef } from 'react';
import { apiGet } from '@/api/client';
import { placePrefill } from '@/components/chat/prefill-place';
import { sessionDraftKey } from '@/utils/composer-insert';
import { readDraft, readDraftJson, writeDraftJson } from '@/utils/drafts';
import { log } from '@/utils/log';
import { useEvent } from './useWebSocket';

/** src/core/sessions/given-back.ts AnswerTo and `session:answer-given-back` (src/core/event-types.ts), handed back to the server as they came. */
type AnswerTo = { kind: string; id: string; task?: string };
interface GivenBackEvent { row: string; to: AnswerTo[]; at: string }
interface Kept { row: string; text: string; files?: string[]; at: number; to?: AnswerTo[]; since?: string }

const KEEP_MS = 7 * 24 * 3600_000;
const KEEP_MAX = 20;
/** The box writes its draft a moment after the words come back: before that, a draft without them says nothing. */
const LANDS_MS = 5_000;
const CHECK_MS = 400;

const storeKey = (sessionId: string): string => `given-back:${sessionDraftKey(sessionId)}`;
const holds = (draft: string, text: string): boolean => placePrefill('withdraw', draft, text).text !== draft;

export interface GivenBackWords { row: string; text: string; files: string[] }

/** `withdraw` takes those words out of the box. Returns what notes the words a Stop just put there. */
export function useGivenBack(sessionId: string, withdraw: (words: GivenBackWords) => void): (words: readonly GivenBackWords[]) => void {
  const live = useRef({ sessionId, withdraw });
  live.current = { sessionId, withdraw };
  // What an answer was to can be told before its words come back.
  const early = useRef(new Map<string, { to: AnswerTo[]; since: string }>());
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const read = useCallback((): Kept[] => readDraftJson<Kept[]>(storeKey(live.current.sessionId)) ?? [], []);
  const write = useCallback((kept: Kept[]) => writeDraftJson(storeKey(live.current.sessionId), kept.length ? kept.slice(-KEEP_MAX) : undefined), []);

  const check = useCallback(async () => {
    const of = live.current.sessionId, now = Date.now(), all = read();
    if (!all.length) return;
    const draft = readDraft(sessionDraftKey(of));
    // Sent, taken out or changed by him: they are his own by now.
    const kept = all.filter((k) => now - k.at < KEEP_MS && (now - k.at < LANDS_MS || (k.text ? holds(draft, k.text) : true)));
    if (kept.length !== all.length) write(kept);
    for (const k of kept) {
      for (const to of k.to ?? []) {
        const { answered } = await apiGet<{ answered: boolean }>(`/api/sessions/${encodeURIComponent(of)}/answered-since`, { to: JSON.stringify(to), since: k.since! }, { quietStatuses: [404, 501], timeoutMs: 10_000 }).catch(() => ({ answered: false }));
        if (live.current.sessionId !== of) return;
        if (!answered) continue;
        log.info('session-panel', 'words he took back left the composer: he answered that elsewhere', { sessionId: of, messageId: k.row, kind: to.kind });
        write(read().filter((x) => x.row !== k.row));
        live.current.withdraw({ row: k.row, text: k.text, files: k.files ?? [] });
        // The box takes one change at a time.
        timer.current = setTimeout(() => void check(), CHECK_MS);
        return;
      }
    }
  }, [read, write]);
  const soon = useCallback(() => { clearTimeout(timer.current); timer.current = setTimeout(() => void check(), CHECK_MS); }, [check]);

  const note = useCallback((words: readonly GivenBackWords[]) => {
    const at = Date.now(), rows = new Set(words.map((w) => w.row));
    write([...read().filter((k) => !rows.has(k.row)), ...words.map((w): Kept => ({ row: w.row, text: w.text, ...(w.files.length ? { files: w.files } : {}), at, ...early.current.get(w.row) }))]);
    for (const row of rows) early.current.delete(row);
    soon();
  }, [read, write, soon]);

  useEvent('session:answer-given-back', (data) => {
    const d = data as GivenBackEvent, all = read();
    if (!all.some((k) => k.row === d.row)) {
      const was = early.current.get(d.row);
      early.current.set(d.row, { to: [...(was?.to ?? []), ...d.to], since: was?.since ?? d.at });
      for (const row of early.current.keys()) { if (early.current.size <= KEEP_MAX) break; early.current.delete(row); }
      return;
    }
    write(all.map((k) => (k.row === d.row ? { ...k, to: [...(k.to ?? []), ...d.to], since: k.since ?? d.at } : k)));
    soon();
  });
  // Whatever may say that he answered; asked only while such words stand in the box.
  useEvent('session:message-queued', soon);
  useEvent('human-inbox:answered', soon);
  useEvent('human-inbox:letter', soon);
  useEvent('board:changed', soon);
  useEvent('org-threads:changed', soon);
  useEvent('task:updated', soon);
  useEvent('_ws:reconnected', soon);
  useEffect(() => { soon(); return () => clearTimeout(timer.current); }, [sessionId, soon]);
  return note;
}
