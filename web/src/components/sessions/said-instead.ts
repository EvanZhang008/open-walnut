/**
 * Words the session said aloud beside its running step (core/sessions/voice-aside.ts) are a row of the chat
 * from the moment they are made. When the person was talking by then they were never said, and the next answer
 * covers both messages: the chat then shows that one alone, or the same sentence stands there twice
 * (2026-12-29). Which rows those are is the later row's own record, the id of the message whose words it stands
 * for (`saidInstead`), never a likeness of words nor what stands next to it.
 */
import { parseSessionEnvelopes, saidAloudOnly } from '@open-walnut/history-session-envelope';

export interface SaidRow { text?: string | undefined }

/** The rows of `rows` that another one of them stands for. One that holds anything besides such words stays. */
export function rowsSaidInstead<T extends SaidRow>(rows: Iterable<T>): Set<T> {
  const saidFor = new Map<string, T[]>();
  const instead = new Set<string>();
  for (const row of rows) {
    // (Most rows hold no such words, and are not parsed for it.)
    if (!row.text?.includes('said-aloud')) continue;
    const segments = parseSessionEnvelopes(row.text);
    const alone = saidAloudOnly(segments) !== null && segments!.length === 1;
    for (const s of segments ?? []) {
      if (s.kind !== 'envelope') continue;
      if (s.envelope.saidInstead) instead.add(s.envelope.saidInstead);
      if (alone && s.envelope.saidFor) saidFor.set(s.envelope.saidFor, [...(saidFor.get(s.envelope.saidFor) ?? []), row]);
    }
  }
  return new Set([...instead].flatMap((id) => saidFor.get(id) ?? []));
}
