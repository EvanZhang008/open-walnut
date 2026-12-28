/**
 * Whether a card stands on words the user himself wrote elsewhere: how he ended a letter or a Board choice is written on its card in
 * his words, quoted (letter-threads.ts letterOutcome). A module of its own that imports none of them: the writers of a card and of its
 * messages both ask it, and one of them asking the other would close an import cycle. Pure.
 */
import { cardSays } from './thread-said.js';
import type { OrgThread } from './threads-model.js';

/** The summary is how the item ended in his own words (quoted, long ones cut), and they are `text`. */
export function endedInHisWords(t: Pick<OrgThread, 'reply' | 'reply_by'>, text: string): boolean {
  const words = text.replace(/\s+/g, ' ').trim();
  return t.reply_by === 'human' && !!words && !!cardSays(t)?.text.includes(words.length > 200 ? `\u201c${words.slice(0, 200)}` : `\u201c${words}\u201d`);
}
