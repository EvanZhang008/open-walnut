/** What the session is told at once, as a note of its own, of the lines of its last reply (reply-card-told.ts tellNow sends it). */
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';

/**
 * The note for decisions that were not written (`texts`), for those he has another message to read with (`leftUnread`), and for
 * those asked over his unanswered words (`over`), and for words of the turn that are on no card he waits on (`bare`): Walnut's notification, each one's own words once. Pure.
 */
export function decisionNote(texts: readonly string[], leftUnread: readonly string[] = [], over: readonly string[] = [], bare: readonly string[] = []): string {
  const one = texts.length === 1;
  const parts = [
    ...(texts.length ? [[
      `${one ? 'A decision line' : `${texts.length} decision lines`} of your last reply ${one ? 'was' : 'were'} not written, so he does not see ${one ? 'the decision' : 'these decisions'} and cannot answer until a line for ${one ? 'it' : 'each'} is written:`,
      ...texts.map((t) => `- ${t}`),
    ]] : []),
    ...([over, bare].flatMap((x) => (x.length ? [x.map((t) => `- ${t}`)] : []))),
    ...(leftUnread.length ? [texts.length || over.length ? ['Written, with messages he has to read beside it:', ...leftUnread.map((t) => `- ${t}`)] : [...leftUnread]] : []),
  ];
  const note = texts.length ? `${one ? 'a decision line' : 'decision lines'} of your last reply not written` : over.length ? 'you asked him again before answering him' : bare.length ? 'his answer is not on the card' : 'messages he has to read beside your decision';
  return buildWalnutMessage({ kind: 'notification', attrs: { from: 'Walnut: threads', outcome: 'card-line-late', note }, body: parts.map((x) => x.join('\n')).join('\n\n') });
}
