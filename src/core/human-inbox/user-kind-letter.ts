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
import { htmlText, type CardFace, type DoorRead } from '../org/card-whole.js';
import { derivePreview, truncatePreview } from './preview.js';

type LetterInput = Omit<NewLetter, 'sender'>;

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** The letter without the kind fields (never stored) and without any card read a sender put in (only its door writes one). */
export function withoutUserKind(input: LetterInput): LetterInput {
  const { userKind: _a, user_kind: _b, userKindWhy: _c, user_kind_why: _d, user_kind_words: _e, user_kind_about: _f, design_review: _g, askRead: _h, ...rest } = input;
  return rest;
}

/** The parts of a decision letter its card shows, as the store keeps them (store.ts sendLetter): the door builds them before the write. */
export interface LetterCardParts { subject: string; textPreview: string; bodyFormat: 'markdown' | 'html'; body: string; actions?: readonly LetterAction[] }

/** The kind's lead line this door puts first in the body (admitUserKindLetter), taken off: Walnut's words, not the card's. Pure. */
function withoutKindLead(body: string, format: LetterCardParts['bodyFormat']): string {
  return format === 'html' ? body.replace(/^<p><em>[^<>]{0,2000}<\/em><\/p>\n/, '') : body.replace(/^_[^\n]{0,2000}_\n\n/, '');
}

/**
 * A decision letter's card as he reads it: its subject, the preview row when the sender wrote one
 * (a preview drawn from the body is the body's own words), its body without the kind's lead, and its
 * buttons. The one builder, over the parts as stored: the door's read and the later read
 * (org/card-owed.ts) read the same face. Pure.
 */
export function letterFace(l: LetterCardParts): CardFace {
  const drawn = derivePreview(l.bodyFormat === 'html' ? { html: l.body } : { markdown: l.body });
  const body = withoutKindLead(l.body, l.bodyFormat);
  return {
    title: l.subject, ...(l.textPreview && l.textPreview !== drawn ? { question: l.textPreview } : {}),
    summary: l.bodyFormat === 'html' ? htmlText(body) : body, buttons: choiceShapes(l.actions as LetterAction[] | undefined),
  };
}

/** The letter's parts as the store will keep them (subject cut, preview drawn as it draws it). Pure. */
function storedParts(input: LetterInput): LetterCardParts {
  const bodyFormat = typeof input.markdown === 'string' ? 'markdown' as const : 'html' as const;
  const body = (bodyFormat === 'markdown' ? input.markdown : input.html) ?? '';
  return {
    subject: truncatePreview((input.subject ?? '').trim(), 200), bodyFormat, body,
    textPreview: derivePreview({ text: input.text, ...(bodyFormat === 'html' ? { html: body } : { markdown: body }) }),
    ...(input.actions ? { actions: input.actions } : {}),
  };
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
  // A close-only ask on his cited words stands on words of his in the record (org/close-only-ask.ts).
  const closeWords = verdict.ok ? await (await import('../org/close-ask-doors.js')).closeAskWordsRefusal(sender.taskId!, sender.taskId!, { kind: input.user_kind ?? input.userKind, words: input.user_kind_words, question: subject }) : null;
  if (closeWords) throw new LetterError(closeWords, 'user_kind', 409);
  if (!verdict.ok) {
    log.notif.info('human-inbox: decision letter refused, no user kind named', { senderTaskId: sender.taskId });
    throw new LetterError(verdict.message, 'user_kind', 409);
  }
  const { walnutLetterLanguage } = await import('./walnut-letters/languages.js');
  const led = withKindLead(rest, userKindLead(verdict, await walnutLetterLanguage()));
  // What the letter refers to is on it (org/card-whole.ts): its subject, body and buttons are all he
  // reads, read as the store will keep them (the later read rebuilds the same face from the record).
  const { cardNotWholeRefusal } = await import('../org/card-whole.js');
  // With the kind it names, for the kind read (org/card-kind-read.ts).
  const read = await cardNotWholeRefusal(letterFace(storedParts(led)), 'letter', sender.taskId!, sender.taskId!, { claim: { kind: verdict.kind, why: verdict.why } });
  if (read.refusal) throw new LetterError(read.refusal, 'not_on_card', 409);
  log.notif.info('human-inbox: decision letter from a node', { senderTaskId: sender.taskId, kind: verdict.kind, why: verdict.why });
  // The letter's words never change once sent: its read is for the letter (org/card-owed.ts LETTER_SIG).
  return { input: read.mark ? { ...led, askRead: { ...read.mark, sig: LETTER_SIG } } : led, read };
}

/** The letter with the kind's lead first in its body (or its preview, with no body). Pure. */
function withKindLead(input: LetterInput, lead: string): LetterInput {
  if (typeof input.markdown === 'string') return { ...input, markdown: `_${lead.replace(/([_*\\])/g, '\\$1')}_\n\n${input.markdown}` };
  if (typeof input.html === 'string') return { ...input, html: `<p><em>${escapeHtml(lead)}</em></p>\n${input.html}` };
  return { ...input, text: typeof input.text === 'string' && input.text.trim() ? `${lead}. ${input.text}` : lead };
}

/** A letter's card signature: its words never change once sent, so a read holds for the letter. */
export const LETTER_SIG = 'letter';
