/**
 * What he sent from a message's Reply, standing greyed in the field's place (thread-box-reply.tsx, threads_keys_below).
 * One rule for both draws of the same words, so they stand once and nothing under them moves (2026-12-24: filed, they
 * were drawn as a new box at the card's end while the line left its place, and the message under it went 98 px up):
 * while the message they were filed as waits for its answer the line stands and the card leaves that message out; the
 * answer come, the card draws his words with it and the line is over. Pure.
 */
import { waitsForAnswer } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';

/** The words, and the messages the thread had as he sent them: the same words of his from before are another message. */
export interface SentInPlace { words: string; had: ReadonlySet<string>; height: number }

export const sentNow = (t: OrgThread, words: string, height: number): SentInPlace => ({ words, had: new Set(t.messages.map((m) => m.id)), height });

const filedAs = (t: OrgThread, s: SentInPlace) => t.messages.find((m) => !s.had.has(m.id) && m.text.trim() === s.words.trim());

/** The line stands: his words are not filed yet, or filed and still waiting. */
export function stillSent(t: OrgThread, s: SentInPlace): boolean {
  const m = filedAs(t, s);
  return !m || waitsForAnswer(t, m);
}

/** `drawn`, the card's rows of `t`, without the messages lines standing on the card say. `drawn` itself with none. */
export function withoutSent(drawn: OrgThread, t: OrgThread, sent: readonly SentInPlace[]): OrgThread {
  const said = new Set(sent.filter((s) => stillSent(t, s)).map((s) => filedAs(t, s)?.id));
  return drawn.messages.some((m) => said.has(m.id)) ? { ...drawn, messages: drawn.messages.filter((m) => !said.has(m.id)) } : drawn;
}
