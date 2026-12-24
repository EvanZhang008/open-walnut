/**
 * A task that pointed its decision at a card (org/card-pointer.ts) is told what he wrote there:
 * his words reach only the card's own task (thread-reply.ts), and the pointing task has no clock of
 * its own. The first note is the pointer's, marked told on its report. From then on the task follows
 * the card (task.card_follows) and gets one note for his later words there, whatever the card's state
 * and whether or not it still holds the pointer, until the card asks another decision (the same one
 * asked again goes on), is closed, moves or is merged, or the task completes. Only the first of those
 * ends is told, and only to a task that still waits on that card by its pointer. Each mark is written
 * before its send and taken back when the send fails, and every note goes to the task's session
 * stopped or not. The first note is tried when the task's status changes, his later words when the
 * card's Threads change (user-status-sync.ts), before its next question makes a reply with no decision
 * id uncertain; the needs re-check clock tries both again (runCardAnswers). A fold made by words alone
 * is not this (ask-answer.ts tellFoldAnswered).
 */
import { log } from '../../logging/index.js';
import { withoutCredentials } from '../credential-text.js';
import { asksHim } from '../org/ask-alike.js';
import { goneOn, hisRepliesSince, type DecisionPointer } from '../org/card-pointer.js';
import type { OrgThread, ThreadMessage } from '../org/threads-model.js';
import type { Task } from '../types.js';
import { followedPlace } from './standing-follow.js';
import type { CardFollow } from './task-record-types.js';

/** His words on the card, at most this many characters: the newest end, where a long answer says what it decides. */
const WORDS_MAX = 400;
/** How many cards a task follows: the newest told. */
const KEPT_MAX = 10;
const q = (s: string, max: number) => {
  const chars = Array.from(s.replace(/\s+/g, ' ').trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join('')}\u2026` : chars.join('');
};

const isOn = (f: CardFollow, node: string, threadId: string): boolean => f.node === node && f.threadId === threadId;
const newestAt = (replies: readonly ThreadMessage[]): string => replies.reduce((at, m) => (m.at > at ? m.at : at), '');
/** The pointer a follow reads its card by: the decision it was told of, from the newest word it was told. */
const pointerOf = (f: CardFollow): DecisionPointer => ({
  taskId: f.node, thread: f.threadId, ...(f.decision ? { decisionId: f.decision } : {}), askKey: f.key, at: f.at,
});

/** The card asks him another decision now, or did since the task was last told. The same one asked again is no end. */
const wentOn = (card: OrgThread, f: CardFollow): boolean => goneOn(card, pointerOf(f)) && (asksHim(card) || (card.needsAt ?? '') > f.at);

/** His words on a followed card the task was not told, to the decision it follows. */
const untold = (card: OrgThread, f: CardFollow): ThreadMessage[] => hisRepliesSince(card, pointerOf(f)).filter((m) => m.at > f.at);

/**
 * A followed card that moved or was merged, as its old place knew it (`left`, what it left there):
 * its title there and his words from before it left. Another holder has it now, maybe a private one:
 * none of what is there is the follower's. With no time it left at, none of his words are certain.
 */
function asLeft(now: OrgThread, f: CardFollow, left: OrgThread | undefined): OrgThread {
  const at = [left?.movedTo?.at, left?.mergedInto?.at].filter((x): x is string => !!x).sort()[0] ?? '';
  const its = now.id === f.threadId ? now.messages : now.messages.filter((m) => m.mergedFrom === f.threadId);
  return { ...now, id: f.threadId, title: left?.title ?? f.threadId, messages: its.filter((m) => m.at < at) };
}

/** The session a note to `task` goes into, or null: none yet, a team he stopped (team_stop), an Org node while the org is off. */
async function sessionToTell(task: Task, all: readonly Task[]): Promise<{ sid: string; inTurn: boolean } | null> {
  if (all.some((t) => t.team_stop?.members?.some((m) => m.id === task.id))) return null;
  const { isOrgEnabled, isOrgNode } = await import('../org/org-enabled.js');
  const orgOff = !(await isOrgEnabled());
  if (orgOff && isOrgNode(task)) return null;
  const { getSessionsForTask } = await import('../session-tracker.js');
  const { pickDeliverySession } = await import('../routines/session-target.js');
  const session = pickDeliverySession(await getSessionsForTask(task.id).catch(() => []));
  return session?.claudeSessionId ? { sid: session.claudeSessionId, inTurn: session.process_status === 'running' } : null;
}

/** What a note about a card says: his words there (`again`: later ones), and whether it went on to another decision (`gone`) or to another place (`away`, which the note never points at). */
interface CardNews { replies: readonly ThreadMessage[]; again?: boolean; gone?: boolean; away?: boolean }

function noteOf(card: OrgThread, node: string, all: readonly Task[], { replies, again, gone, away }: CardNews): { from: string; note: string; body: string } {
  const place = `card ${card.id} "${q(card.title, 80)}" of "${q(all.find((t) => t.id === node)?.title ?? node, 80)}" (${node})`;
  if (!replies.length) {
    return {
      from: 'Walnut: the card you pointed at went on', note: 'it went on to another question',
      body: `The ${place}, which you said asks your decision, went on to another question. If you still need your decision, ask it as a new one.`,
    };
  }
  // Masked before the cut, so no part of a value survives it.
  const said = Array.from(withoutCredentials([...replies].sort((a, b) => a.at.localeCompare(b.at)).map((m) => m.text.replace(/\s+/g, ' ').trim()).join(' / ')));
  const cut = said.length > WORDS_MAX;
  const words = cut ? `\u2026${said.slice(1 - WORDS_MAX).join('')}` : said.join('');
  return {
    from: 'Walnut: your decision was answered', note: `he ${again ? 'wrote again' : 'answered'} on the card you pointed at`,
    body: [
      `He ${again ? 'wrote again' : 'replied'} on ${place}, which you said asks your decision.`,
      `${again ? 'Only his new words' : 'He wrote there'}: "${words}"${cut ? ` (the start is cut${away ? '' : `: thread_get {"id":"${card.id}","task":"${node}"} reads the whole`})` : ''}`,
      // Why a new ask: any reply of his ends the decision a card asked (his words, 2026-12-23).
      again
        ? `If they decide yours, act on them and do not ask him again.${gone ? ' That card went on to another question: if you still need him, ask it as a new decision.' : ''}`
        : 'His reply ended that decision there. If it decides yours, act on it and do not ask him again; if you still need him after the card\'s task answered him, ask it as a new decision.',
    ].join('\n'),
  };
}

/** The one send about a card into the session of a task that pointed at it. False: not delivered. */
async function sendNews(task: Task, sid: string, card: OrgThread, node: string, all: readonly Task[], news: CardNews): Promise<boolean> {
  const { body, ...attrs } = noteOf(card, node, all, news);
  const { buildWalnutMessage } = await import('../peers/walnut-message-tag.js');
  const { sendMessageToSession } = await import('../session-message-queue.js');
  const { WAIT_UNTIL_SEND_SOURCE } = await import('../task-wait-until.js');
  try {
    await sendMessageToSession(sid, buildWalnutMessage({ kind: 'trigger', attrs, body }), { source: WAIT_UNTIL_SEND_SOURCE, taskId: task.id });
  } catch (err) {
    log.task.warn('card answered: note not delivered', { taskId: task.id, threadId: card.id, error: err instanceof Error ? err.message : String(err) });
    return false;
  }
  log.task.info('card answered: the task that pointed at it told', { taskId: task.id, holder: node, threadId: card.id, again: !!news.again, words: news.replies.length, gone: !!news.gone });
  return true;
}

/**
 * Put `to` where the task's follow of that card was told up to `from` (undefined: it has none; `to`
 * undefined: it follows no more), under the task's lock. False when the follow moved meanwhile.
 */
async function swapFollow(taskId: string, node: string, threadId: string, from: string | undefined, to: CardFollow | undefined): Promise<boolean> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const swapped = await updateTaskRaw(taskId, (cur) => {
    const kept = cur.card_follows ?? [];
    if (kept.find((f) => isOn(f, node, threadId))?.at !== from) return null;
    return { card_follows: [...kept.filter((f) => !isOn(f, node, threadId)), ...(to ? [to] : [])] };
  }, { push: false, source: 'card-answered' });
  return swapped.changed;
}

/**
 * The task follows the card from the words it was just told (`on` false: it holds another decision by
 * now, so nothing there is left to follow): its older follow of it ends, and so does every open
 * standing mark there (standing-asks.ts), whose end note would tell it the same words.
 */
async function follow(taskId: string, to: CardFollow, on: boolean): Promise<void> {
  const { updateTaskRaw } = await import('../task-manager.js');
  const ended = new Date().toISOString();
  await updateTaskRaw(taskId, (cur) => {
    const marks = cur.standing_asks ?? [];
    const there = (m: (typeof marks)[number]) => !m.ended && m.node === to.node && m.threadId === to.threadId;
    return {
      card_follows: [...(cur.card_follows ?? []).filter((f) => !isOn(f, to.node, to.threadId)), ...(on ? [to] : [])].slice(-KEPT_MAX),
      ...(marks.some(there) ? { standing_asks: marks.map((m) => (there(m) ? { ...m, ended } : m)) } : {}),
    };
  }, { push: false, source: 'card-answered' });
}

export async function tellCardAnswered(taskId: string): Promise<boolean> {
  const { getTask, taskStoreSnapshot } = await import('../task-manager.js');
  const task = await getTask(taskId).catch(() => null);
  const ref = task?.status_report?.decision_owner;
  if (!task || !ref?.thread || ref.told_at || task.phase === 'COMPLETE' || task.status === 'done' || task.plugin_only) return false;
  const { readThreads } = await import('../org/threads-store.js');
  const card = (await readThreads(ref.taskId)).threads.find((t) => t.id === ref.thread);
  if (!card) return false;
  // It may follow this card from an earlier pointer: nothing told then is told again, and what is
  // still owed of that decision goes in this one note.
  const before = task.card_follows?.find((f) => isOn(f, ref.taskId, card.id));
  const answers = hisRepliesSince(card, ref).filter((m) => !before || m.at > before.at);
  if (!answers.length) return false;
  const owed = before ? untold(card, before).filter((m) => !answers.includes(m)) : [];
  const replies = [...owed, ...answers];
  const all = await taskStoreSnapshot();
  const to = await sessionToTell(task, all);
  if (!to) return false;
  // Marked first: two passes never send two notes.
  const { markCardAnswerTold } = await import('./report-set.js');
  const toldAt = new Date().toISOString();
  if (!(await markCardAnswerTold(taskId, ref.thread, toldAt))) return false;
  if (!(await sendNews(task, to.sid, card, ref.taskId, all, { replies }))) {
    await markCardAnswerTold(taskId, ref.thread, toldAt, true);
    return false;
  }
  const from: CardFollow = { node: ref.taskId, threadId: card.id, at: newestAt(replies), ...(ref.decisionId ? { decision: ref.decisionId } : {}), key: ref.askKey };
  await follow(taskId, from, !wentOn(card, from)).catch((err) => log.task.warn('card answered: the card is not followed', { taskId, threadId: card.id, error: err instanceof Error ? err.message : String(err) }));
  // What he wrote while this note was on its way changed the card before the follow was there.
  void tellCardFollowers(ref.taskId, card.id).catch(() => {});
  return true;
}

/** His new words on one card `task` follows, told once; how an ended follow with none ends is said above. */
async function tellFollowed(
  task: Task, f: CardFollow, all: readonly Task[], threadsOf: (node: string) => Promise<readonly OrgThread[] | undefined>,
): Promise<boolean> {
  const drop = () => swapFollow(task.id, f.node, f.threadId, f.at, undefined);
  if (task.phase === 'COMPLETE' || task.status === 'done') { await drop(); return false; }
  if (task.plugin_only) return false;
  // His words from before a move or a merge are read where the card is now: the old place may keep none.
  const { mark: there, threads } = await followedPlace({ ask: '', with: '', at: f.at, node: f.node, threadId: f.threadId }, threadsOf);
  if (!threads) return false;
  const now = threads.find((t) => t.id === there.threadId);
  // An empty list may be a failed read (utils/fs.ts): nothing is known of a card missing from it.
  if (!now) {
    if (threads.length || !all.some((t) => t.id === there.node)) await drop();
    return false;
  }
  const away = there.node !== f.node || there.threadId !== f.threadId;
  const card = away ? asLeft(now, f, (await threadsOf(f.node))?.find((t) => t.id === f.threadId)) : now;
  const gone = !away && wentOn(card, f);
  const over = away || gone || !!card.closed;
  const replies = untold(card, f);
  const ref = task.status_report?.decision_owner;
  const held = ref?.thread === f.threadId && ref.taskId === f.node ? ref : undefined;
  // It waits on that card with no clock of its own: said, or it waits for ever.
  const waits = gone && !!held?.told_at;
  if (!replies.length && !waits) {
    if (over) await drop();
    return false;
  }
  // A pointer of it to this card whose own note is still to go carries these words.
  if (held && !held.told_at && hisRepliesSince(card, held).some((m) => m.at > f.at)) return false;
  const to = await sessionToTell(task, all);
  // In a turn it may be acting on his words right now, which takes its pointer off: the next pass sees.
  if (!to || (!replies.length && to.inTurn)) return false;
  const next = over ? undefined : { ...f, at: newestAt(replies) };
  // Marked first: two passes never send two notes.
  if (!(await swapFollow(task.id, f.node, f.threadId, f.at, next))) return false;
  if (await sendNews(task, to.sid, card, f.node, all, { replies, again: true, gone, away })) return true;
  await swapFollow(task.id, f.node, f.threadId, next?.at, f);
  return false;
}

/** One run at a time: a note that failed takes its mark back only while no other run moved it on. */
let line: Promise<unknown> = Promise.resolve();

/** His later words on the followed cards `wanted` names, each to the tasks that follow it. The tasks told now. */
function tellFollowers(wanted: (f: CardFollow) => boolean, begun?: () => void): Promise<string[]> {
  const run = async (): Promise<string[]> => {
    begun?.();
    const { taskStoreSnapshot } = await import('../task-manager.js');
    const all = await taskStoreSnapshot();
    const { readThreads } = await import('../org/threads-store.js');
    const read = new Map<string, Promise<readonly OrgThread[] | undefined>>();
    const threadsOf = (node: string) => read.get(node) ?? read.set(node, readThreads(node).then((file) => file.threads, () => undefined)).get(node)!;
    const told: string[] = [];
    for (const task of all) {
      for (const f of task.card_follows ?? []) {
        if (!wanted(f)) continue;
        try {
          if (await tellFollowed(task, f, all, threadsOf)) told.push(task.id);
        } catch (err) {
          log.task.warn('card answered: a followed card was not read', { taskId: task.id, threadId: f.threadId, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    return told;
  };
  const mine = line.then(run);
  line = mine.catch(() => {});
  return mine;
}

/** The changes whose run has not begun: one more of the same is read by that run. */
const waiting = new Set<string>();

/**
 * The Threads of `node` changed, on `threadId` when the change names one: its followers are told his
 * new words now, while the card still holds the decision they answer. Reads the node's Threads only
 * when a task follows a card there.
 */
export async function tellCardFollowers(node: string, threadId?: string): Promise<void> {
  const key = `${node} ${threadId ?? ''}`;
  if (waiting.has(key)) return;
  waiting.add(key);
  await tellFollowers((f) => f.node === node && (!threadId || f.threadId === threadId), () => waiting.delete(key));
}

/**
 * The clock's pass: every task whose pointer to a card reads answered and was not told (a send that
 * failed, a session that was not there, or a restart between the status and the mark), then his later
 * words on the cards tasks follow. The tasks told now. Exported for the clock and tests.
 */
export async function runCardAnswers(): Promise<string[]> {
  const { taskStoreSnapshot } = await import('../task-manager.js');
  const due = (await taskStoreSnapshot()).filter((t) => {
    const ref = t.status_report?.decision_owner;
    return !!ref?.thread && !ref.told_at && !!t.user_status?.sameAsk?.answered && t.user_status.sameAsk.id === ref.taskId;
  });
  const told: string[] = [];
  for (const task of due) if (await tellCardAnswered(task.id)) told.push(task.id);
  told.push(...await tellFollowers(() => true));
  return told;
}
