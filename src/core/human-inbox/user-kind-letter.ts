/**
 * A decision letter from a task session names which of the user's own kinds it is (org/user-kind.ts).
 *
 * A task decides for itself whatever it can, and a lead does not hand such a question on to the user.
 * The charter and USER.md state that rule; this is the check that enforces it, because instructions
 * alone do not guarantee it. Every `action_required` letter a task session sends is judged (Main, a lead or a
 * worker: nothing sends a worker's letter to its lead first). Not judged: a plugin's, Walnut's own
 * (mail approvals), an Inbox Triage run's (its decisions are mail steps with their own budget) and a
 * host's journal op; `user_asked` does not skip it, because that flag is the agent's own claim and
 * `user_own` already covers what the user asked to decide. Without a kind and a reason the letter is
 * refused (409 `user_kind`); with them they lead the body, so the user reads why it is theirs.
 */
import { log } from '../../logging/index.js';
import { userKindLead, userKindVerdict } from '../org/user-kind.js';
import { LetterError } from './store.js';
import type { LetterSender, NewLetter } from './types.js';

type LetterInput = Omit<NewLetter, 'sender'>;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The letter without the kind fields (never stored). */
export function withoutUserKind(input: LetterInput): LetterInput {
  const { userKind: _a, user_kind: _b, userKindWhy: _c, user_kind_why: _d, user_kind_words: _e, user_kind_about: _f, design_review: _g, ...rest } = input;
  return rest;
}

/** The letter as it may go out (the kind leading its body), or a 409. Judged: a decision letter a task's own session sent, not a plugin's. */
export async function admitUserKindLetter(input: LetterInput, sender: LetterSender): Promise<LetterInput> {
  const rest = withoutUserKind(input);
  if (input.type !== 'action_required') return rest;
  if (!sender.taskId || !sender.sessionId || sender.sessionId === 'external' || sender.pluginId) return rest;
  // A letter the store would refuse anyway (no options, a bad shape) gets the store's own teaching
  // message first, not a second round trip for the kind.
  const { createLetterCheck } = await import('./letter-check.js');
  if (!createLetterCheck().shape(rest as unknown as Record<string, unknown>).ok) return rest;
  const { isTriageSender } = await import('./triage-quota.js');
  if (await isTriageSender(sender, {})) return rest;
  // The ask's own words (its subject and preview), never the body, where a sender names its source.
  const subject = [input.subject, input.text].filter((v): v is string => typeof v === 'string').join('\n');
  const verdict = userKindVerdict({ ...input, subject });
  // Words the letter cites as the user's must be in the user's record (org/cited-words.ts).
  const notHis = verdict.ok ? await (await import('../org/cited-words.js')).citedWordsNotHis(sender.taskId, sender.taskId, { kind: input.user_kind ?? input.userKind, words: input.user_kind_words }) : null;
  if (notHis) throw new LetterError(notHis, 'user_kind', 409);
  if (!verdict.ok) {
    log.notif.info('human-inbox: decision letter refused, no user kind named', { senderTaskId: sender.taskId });
    throw new LetterError(verdict.message, 'user_kind', 409);
  }
  const { walnutLetterLanguage } = await import('./walnut-letters/languages.js');
  log.notif.info('human-inbox: decision letter from a node', { senderTaskId: sender.taskId, kind: verdict.kind, why: verdict.why });
  return withKindLead(rest, userKindLead(verdict, await walnutLetterLanguage()));
}

/** The letter with the kind's lead first in its body (or its preview, with no body). Pure. */
function withKindLead(input: LetterInput, lead: string): LetterInput {
  if (typeof input.markdown === 'string') return { ...input, markdown: `_${lead.replace(/([_*\\])/g, '\\$1')}_\n\n${input.markdown}` };
  if (typeof input.html === 'string') return { ...input, html: `<p><em>${escapeHtml(lead)}</em></p>\n${input.html}` };
  return { ...input, text: typeof input.text === 'string' && input.text.trim() ? `${lead}. ${input.text}` : lead };
}
