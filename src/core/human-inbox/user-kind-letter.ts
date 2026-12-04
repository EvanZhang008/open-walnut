/**
 * A decision letter from a task session names which of the user's own kinds it is (org/user-kind.ts).
 *
 * 2026-11-01, the user: "why ask me, just go, make your decision": a task asked a question it could
 * have decided itself and its lead handed it on to the user. The charter and USER.md already said so;
 * this is the check. Every `action_required` letter a task session sends is judged (Main, a lead or a
 * worker: nothing sends a worker's letter to its lead first). Not judged: a plugin's, Walnut's own
 * (mail approvals), an Inbox Triage run's (its decisions are mail steps with their own budget) and a
 * host's journal op; `user_asked` does not skip it, because that flag is the agent's own claim and
 * `user_own` already covers what the user asked to decide. Without a kind and a reason the letter is
 * refused (409 `user_kind`); with them they lead the body, so the user reads why it is theirs.
 */
import { choiceLabels, choiceShapes } from '../org/ask-clarity.js';
import { log } from '../../logging/index.js';
import { userKindLead, userKindVerdict } from '../org/user-kind.js';
import { LetterError } from './store.js';
import type { LetterAction, LetterSender, NewLetter } from './types.js';
import type { CardFace, DoorRead } from '../org/card-whole.js';

type LetterInput = Omit<NewLetter, 'sender'>;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The letter without the kind fields (never stored) and without any card read a sender put in (only its door writes one). */
export function withoutUserKind(input: LetterInput): LetterInput {
  const { userKind: _a, user_kind: _b, userKindWhy: _c, user_kind_why: _d, user_kind_words: _e, user_kind_about: _f, design_review: _g, askRead: _h, ...rest } = input;
  return rest;
}

/** A decision letter's card as he reads it: its subject, its preview, its body and its buttons. The one builder, the door's and the later read's (org/card-owed.ts). Pure. */
export function letterFace(l: { subject?: string; text?: string; body: string; actions?: readonly LetterAction[] }): CardFace {
  return { title: l.subject, question: l.text, summary: l.body, buttons: choiceShapes(l.actions as LetterAction[] | undefined) };
}

/** A letter its door reads (admitUserKindLetter): a decision letter a task's own session sent, not a plugin's. Pure. */
export function letterSenderIsDoor(sender: LetterSender): boolean {
  return !!sender.taskId && !!sender.sessionId && sender.sessionId !== 'external' && !sender.pluginId;
}

/**
 * The letter as it may go out (the kind leading its body, the door's read of its card kept with it),
 * or a 409; with the door's read (org/card-whole.ts DoorRead: owed a read, the caller arms it once
 * the letter is written), null when its card was not read.
 */
export async function admitUserKindLetter(input: LetterInput, sender: LetterSender): Promise<{ input: LetterInput; read: DoorRead | null }> {
  const rest = withoutUserKind(input);
  const none = { input: rest, read: null };
  if (input.type !== 'action_required') return none;
  if (!letterSenderIsDoor(sender)) return none;
  // A letter the store would refuse anyway (no options, a bad shape) gets the store's own teaching
  // message first, not a second round trip for the kind.
  const { createLetterCheck } = await import('./letter-check.js');
  if (!createLetterCheck().shape(rest as unknown as Record<string, unknown>).ok) return none;
  const { isTriageSender } = await import('./triage-quota.js');
  if (await isTriageSender(sender, {})) return none;
  // The ask's own words (its subject and preview), never the body, where a sender names its source.
  const subject = [input.subject, input.text].filter((v): v is string => typeof v === 'string').join('\n');
  const detail = [input.markdown, input.html].filter((v): v is string => typeof v === 'string').join('\n');
  const verdict = userKindVerdict({ ...input, subject, detail, labels: choiceLabels(input.actions), choices: choiceShapes(input.actions) });
  if (!verdict.ok) {
    log.notif.info('human-inbox: decision letter refused, no user kind named', { senderTaskId: sender.taskId });
    throw new LetterError(verdict.message, 'user_kind', 409);
  }
  // What the letter refers to is on it (org/card-whole.ts): its subject, body and buttons are all he reads.
  const { cardNotWholeRefusal, htmlText } = await import('../org/card-whole.js');
  const body = typeof input.markdown === 'string' ? input.markdown : typeof input.html === 'string' ? htmlText(input.html) : '';
  const read = await cardNotWholeRefusal(letterFace({ subject: input.subject, text: input.text, body, actions: input.actions }), 'letter', sender.taskId!, sender.taskId!);
  if (read.refusal) throw new LetterError(read.refusal, 'not_on_card', 409);
  log.notif.info('human-inbox: decision letter from a node', { senderTaskId: sender.taskId, kind: verdict.kind, why: verdict.why });
  const { walnutLetterLanguage } = await import('./walnut-letters/languages.js');
  const lead = userKindLead(verdict, await walnutLetterLanguage());
  // The letter's words never change once sent: its read is for the letter (org/card-owed.ts LETTER_SIG).
  const kept = read.mark ? { ...rest, askRead: { ...read.mark, sig: LETTER_SIG } } : rest;
  if (typeof kept.markdown === 'string') return { input: { ...kept, markdown: `_${lead.replace(/([_*\\])/g, '\\$1')}_\n\n${kept.markdown}` }, read };
  if (typeof kept.html === 'string') return { input: { ...kept, html: `<p><em>${escapeHtml(lead)}</em></p>\n${kept.html}` }, read };
  const preview = typeof kept.text === 'string' && kept.text.trim() ? `${lead}. ${kept.text}` : lead;
  return { input: { ...kept, text: preview }, read };
}

/** A letter's card signature: its words never change once sent, so a read holds for the letter. */
export const LETTER_SIG = 'letter';
