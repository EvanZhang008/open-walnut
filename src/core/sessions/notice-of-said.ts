/**
 * What a turn said at its end as one notice quotes it: its last message whole, the replies before it (each one a
 * Stop hook's note sent the turn on past; it stays the answer) cut first, as the last one may correct them. Each is
 * clipped on its own. One rule for the server's notice (session-request-notify.ts noticeOfSaid) and the one a host
 * writes while the server is away (providers/offline-host-core.ts); it imports nothing that a host's build lacks.
 */
import { cutEnd } from '../text-cut.js';

/** The least of an earlier reply a notice still quotes beside the words that came after it. */
const EARLIER_REPLY_MIN = 400;

type Words = { text: string; clipped?: boolean };

export function joinSaid<W extends Words>(
  said: readonly string[],
  clip: { last: (text: string) => W | undefined; before: (text: string) => W | undefined; max: number },
): W | undefined {
  const last = said.at(-1);
  if (last === undefined) return undefined;
  const lastWords = clip.last(last);
  const before = said.slice(0, -1).flatMap((t) => { const w = clip.before(t); return w?.text.trim() ? [w.text] : []; }).join('\n\n');
  if (!before) return lastWords;
  if (!lastWords?.text.trim()) return clip.before(before);
  const room = clip.max - lastWords.text.length - 4;
  if (before.length <= room) return { ...lastWords, text: `${before}\n\n${lastWords.text}` };
  if (room < EARLIER_REPLY_MIN) return { ...lastWords, clipped: true };
  return { ...lastWords, text: `${before.slice(0, cutEnd(before, room))}…\n\n${lastWords.text}`, clipped: true };
}
