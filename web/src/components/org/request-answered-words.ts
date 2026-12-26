/**
 * Where the answer to his words stands on the card, in words he can find there (request-answered-at.ts finds the box). Pure.
 */
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { RequestHead } from './request-runs';
import { opening, type CardBox } from './thread-card-boxes-model';
import { clock, hisWords } from './thread-card-text';

type Box = CardBox<OrgThreadMessage>;

export const answeredIn = (n: number): string => `Answered with Request ${n}`;
/**
 * That place in words he can find on the card: the Request's number, else his own message there by its first words, else what
 * the box is. None: `b` has its answer, or it stands in the Request `here` itself. `n`: the Request's number. Pure.
 */
export function answeredAtWords(b: Box, t: OrgThread, heads: ReadonlyMap<string, RequestHead>, here: string, now: number): { words: string; n?: number } | undefined {
  const to = b.answeredAt;
  if (!to) return undefined;
  const h = to.message ? heads.get(to.message) : undefined, m = to.message ? t.messages.find((x) => x.id === to.message) : undefined;
  if (to.kind === 'decision') return { words: 'Answered with the question to you' };
  if (h?.id === here) return undefined;
  if (h?.n) return { words: answeredIn(h.n), n: h.n };
  if (m) return { words: `Answered with your message \u201c${opening(hisWords(m, t))}\u201d` };
  return { words: to.kind === 'opener' ? 'Answered in the first message here' : `Answered in the update${to.at ? ` of ${clock(to.at, now)}` : ''}` };
}
