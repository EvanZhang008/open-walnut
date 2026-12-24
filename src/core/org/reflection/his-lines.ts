/** Which guidance lines are the user's own: never said in other words by the reflection, and put back when a rewrite drops them. */
import { quotesSomeone } from './guidance-budget.js';
import type { GuidanceLine } from './records.js';

/** The user's name in his settings ('' when he set none): a line whose source note names him is his. */
export const userName = async (): Promise<string> =>
  import('../../config-manager.js').then(async (m) => (await m.getConfig()).user?.name?.trim() ?? '').catch(() => '');

/** A source note that names the user. Pure. */
export function fromHim(from: string | undefined, name = ''): boolean {
  const f = from?.trim().toLowerCase();
  return !!f && (f === 'the user' || (!!name && f === name.toLowerCase()));
}

/** A line of the user's own: no source note (he wrote it), one that names him, or his words in quotes. Pure. */
export const isHisLine = (l: GuidanceLine, name = ''): boolean => !l.from?.trim() || fromHim(l.from, name) || quotesSomeone(l.text);
