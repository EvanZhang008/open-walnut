/**
 * The user's reply on a thread that popped up from a task below (thread-popup.ts; experiment
 * `threads_pop_up`). A reply goes straight to the thread it answers, and the leaders above only
 * need to know of it. Wherever the user answers, the reply is written into the one record on the
 * owner's Threads and goes to the owner's session as the user's own message; the leaders above get
 * one line riding their next message (thread-answered-notes.ts), never a wake.
 *
 * Each reply keeps its way there on the message (`delivery`, threads-model.ts):
 *
 *   pending ──wake──▶ claimed (in the owner's queue; a task's reply after its running turn, the user's at once) ──read──▶ delivered
 *      │                                                                     └─▶ the leaders' line, once
 *      └─ an agent's reply whose thread closed before it went ──▶ dropped
 *
 * One wake per owner: a burst of replies to one task's cards gathers for GATHER_MS and goes as one
 * message. At the wake the owner's threads are read again under the lock: an agent's reply whose
 * thread settled meanwhile is dropped; the user's own still goes (a task that closes the thread
 * after a read must never lose words the user wrote). With no session (or the task closed) the replies
 * stay pending and go when a session of the task starts (SESSION_STARTED) or at the sweep.
 */
import crypto from 'node:crypto';
import { tasksByIdOf } from '../task-tree-index.js';
import { log } from '../../logging/index.js';
import { withReadScope } from '../read-scope.js';
import type { SessionRecord } from '../types.js';
import { sameDecisionId } from './ask-id-words.js';
import { threadsPopUpNow } from './thread-popup-rules.js';
import { deliveryOpen, personsReply, threadIdNow, type FileMessageResult, type OrgThread, type ThreadDelivery, type ThreadMessage, type ThreadWriter } from './threads-model.js';
import { REPLY_ROW_PREFIX, backToPending, carries, ledgerTrailsOf, placeUnplaced, rowsOf, takeBackRow, withdrawOnHost } from './thread-reply-rows.js';
import type { DeliveryTrail } from '../sessions/delivery-ledger.js';
import { rowsHeTookBack } from '../sessions/person-row-guard.js';
import { ambientStandIn } from '../sessions/stand-in-client.js';
import { marksOnly } from '../../lib/threads-change.js';
import { idOverPlace, NO_PLACE } from './pressed-question.js';
import { namingThreads } from './threads-named.js';

const GATHER_MS = 1_500;
const SWEEP_MS = 5 * 60_000;

function gatherMs(): number {
  const n = Number(process.env.WALNUT_THREAD_REPLY_GATHER_MS);
  return Number.isFinite(n) && n >= 0 && process.env.WALNUT_THREAD_REPLY_GATHER_MS !== '' ? n : GATHER_MS;
}

const q = (s: string) => JSON.stringify(s);

/** Owner → its one pending wake. */
const wakes = new Map<string, ReturnType<typeof setTimeout>>();
const flushing = new Set<string>();
const again = new Set<string>();
/** Owners holding a reply not yet sent (filled by a reply and by the sweep). */
const pendingOwners = new Set<string>();
/** Queue row → owner, for the delivered event. */
const queuedRows = new Map<string, string>();
/** Queue row → the node its reply's thread moved to while the row stayed with the old owner (thread-reply-follow.ts). */
const movedRows = new Map<string, string>();

/** The owners whose replies row `id` carries: the one that queued it, and the node a thread of it moved to. */
function ownersOfRow(id: string): string[] {
  return [...new Set([queuedRows.get(id), movedRows.get(id)].filter((o): o is string => !!o))];
}

/** A moved reply's row stayed in the old owner's queue: its delivered event or his take-back settles it on `node` too. */
export function followMovedRow(qm: string, node: string): void {
  if (movedRows.size >= 2_000) movedRows.clear();
  movedRows.set(qm, node);
}

export interface ThreadReplyInput {
  /** The node whose card he answered on. */
  viewer: string;
  /** The node that holds the thread (its owner). */
  node: string;
  threadId: string;
  text: string;
  images?: string[];
  /** The ask his card showed (PoppedThread.ask_id). */
  askId?: string;
  /** With it: the option he pressed (box-ref.ts PressRef). */
  pick?: string;
  by: ThreadWriter;
  at: string;
  /** The send's own id: the same reply again is filed once. */
  key?: string;
  /** Not sent live from his card (its own time older than its arrival: threads-model.ts ThreadMessage.notLive). */
  notLive?: true;
  /** Typed in one box of a card (threads_box_input): it never reads more than that box (reads-nothing.ts typedInBox). */
  re?: string;
  /** With `re`: the decision there whose pick his words change (thread-repick.ts). */
  reReplies?: string[];
  /** With `re`: the one reply he pressed Reply on (threads-model.ts FileMessageInput.reReply). */
  reReply?: { id: string; at?: string };
  /** How far the card before him went (ThreadMessage.drewTo). */
  drewTo?: string;
  /** The time of the chat card he pressed Reply on (ThreadMessage.fromCard). */
  fromCard?: string;
  /** The time its Acknowledge drew at his press: read with his words; and the switch off, the box refused (thread-capture.ts boxFields). */
  reAt?: string;
  boxOff?: true;
  /** The viewer's session got the user's words already (a chat Follow up, thread-capture.ts): no line tells it again. */
  viewerHeard?: true;
}

/** File the reply on the owner's thread, pending, and line up the owner's one wake. */
export function replyOnThread(input: ThreadReplyInput): Promise<FileMessageResult & { node: string }> {
  return namingThreads([input.threadId], () => replyThere(input));
}
async function replyThere(input: ThreadReplyInput): Promise<FileMessageResult & { node: string }> {
  const store = await import('./threads-store.js');
  const file = await store.readThreads(input.node), cur = file.threads.find((t) => t.id === threadIdNow(file, input.threadId));
  // From a page that draws the question by an id its task said is this one's too.
  if (input.askId && cur?.reportAsk?.also?.some((id) => sameDecisionId(id, input.askId))) input = { ...input, askId: cur.reportAsk.id };
  // A place that names another question than the id beside it is none: his answer is to the one he named (pressed-question.ts idOverPlace).
  if (cur && input.askId && idOverPlace(cur, { ask: input.askId }, input)) input = { ...input, ...NO_PLACE };
  // Current: the needs the card stores, or the task's own question it holds (its place: the card reads
  // needs under that id, thread-report-ask.ts withHeldAsk). Without the second case, an answer on a request
  // card holding the question reads as stale, and the needs card asking that question keeps asking.
  const asksNow = !!cur && !cur.closed && !cur.movedTo && ((cur.state === 'needs' && cur.askId === input.askId) || cur.reportAsk?.id === input.askId);
  const stale = !!input.askId && !asksNow;
  // The user's reply goes after a gather window, outside this request: the app it was sent from goes with it (sessions/sent-from.ts).
  const { requestSentFrom, sentFromArg } = await import('../sessions/sent-from.js');
  const from = input.by === 'human' ? requestSentFrom() : null;
  // A stand-in's reply is filed as an agent's (thread-caller.ts): which stand-in goes with it too, for the same reason.
  const standIn = input.by === 'agent' ? ambientStandIn()?.source : undefined;
  const delivery: ThreadDelivery = { state: 'pending', at: input.at, via: input.viewer, ...(input.by !== 'human' ? { by: input.by } : {}), ...(from ? { from: sentFromArg(from) } : {}), ...(standIn ? { standIn } : {}) };
  const res = await store.fileThreadMessage(input.node, {
    text: input.text, images: input.images ?? [], via: 'follow-up', threadId: input.threadId, at: input.at,
    key: input.key ?? `pr-${crypto.randomBytes(6).toString('hex')}`, delivery, ...(input.notLive ? { notLive: true as const } : {}), ...(input.drewTo ? { drewTo: input.drewTo } : {}), ...(input.re ? { re: input.re } : {}), ...(input.reReplies ? { reReplies: input.reReplies } : {}), ...(input.reReply ? { reReply: input.reReply } : {}), ...(input.fromCard ? { fromCard: input.fromCard } : {}), ...(input.reAt !== undefined ? { reAt: input.reAt } : {}), ...(input.boxOff ? { boxOff: true as const } : {}),
    // A box names its own question: the press beside it says which option he gave, never an answer to the card's.
    ...(input.askId ? { ...(input.re ? {} : { answers: { ask_id: input.askId, ...(stale ? { stale: true } : {}) } }), press: { ask: input.askId, ...(input.pick ? { pick: input.pick } : {}) } } : {}),
  });
  if (!res.duplicate) {
    pendingOwners.add(res.node);
    scheduleWake(res.node, { reply: true });
    if (input.by === 'human' && input.viewer !== res.node && !input.viewerHeard) await tellViewer(input.viewer, res.node, res.thread, input.text);
  }
  log.task.info('org thread reply filed on its owner', { viewer: input.viewer, owner: res.node, threadId: res.thread.id, messageId: res.message.id, stale, duplicate: res.duplicate });
  return res;
}

/**
 * He took back the reply filed on `owner`'s threads as `key` (from a box that is no card's: sessions/hold-box.ts): out of the queue
 * while it waits there, the other replies of its row sent again, and the decision it ended is before him again unless
 * something came after it (thread-take-back.ts). A task that read it by then, or is reading it now, is told (sessions/answer-taken-back.ts).
 */
export async function takeBackReply(owner: string, key: string, byHim = true): Promise<void> {
  const store = await import('./threads-store.js');
  const at = new Date().toISOString();
  const waits: ThreadDelivery[] = [];
  let read: { card: string; words: string } | undefined, heard = false;
  const back = await store.updateReplyDeliveries(owner, (t, m) => {
    if (m.key !== key || m.delivery!.withdrawn) return undefined;
    read = { card: t.id, words: m.text };
    if (deliveryOpen(m)) waits.push(m.delivery!);
    else if (m.delivery!.state === 'delivered') heard = true;
    return { ...m.delivery!, state: 'dropped', at, withdrawn: true, ...(m.delivery!.state === 'delivered' ? { wasRead: true as const } : {}) };
  });
  if (!back.length) return;
  if (await outOfQueue(owner, waits, at)) heard = true;
  await store.noteWordsTakenBack(owner, key);
  if (byHim && heard && read) await (await import('../sessions/answer-taken-back.js')).tellTakenBack(owner, read.card, read.words);
}

/** The rows of replies he took back leave the queue, the other replies of each sent again. True: one was read by then, or is being read now. */
async function outOfQueue(owner: string, waits: readonly ThreadDelivery[], at: string): Promise<boolean> {
  const store = await import('./threads-store.js');
  let heard = false;
  for (const { state, queued: qm } of waits) {
    if (state !== 'claimed' || !qm) continue;
    queuedRows.delete(qm);
    const { row, taken, asked } = await takeBackRow(qm, (await sessionOf(owner).catch(() => null))?.claudeSessionId);
    const others = taken ? await store.updateReplyDeliveries(owner, (_t, m) => (m.delivery!.state === 'claimed' && m.delivery!.queued === qm ? backToPending(m.delivery!, at) : undefined)) : [];
    if (others.length) wakeOwner(owner);
    else if (row && !taken) queuedRows.set(qm, owner);
    if (taken) continue;
    heard = true;
    if (asked) await store.updateReplyDeliveries(owner, (_t, m) => (m.delivery!.withdrawn && !m.delivery!.wasRead && carries(m.delivery, qm) ? { ...m.delivery!, wasRead: true } : undefined));
  }
  return heard;
}

/**
 * The messages of a pick he took back (thread-pick-back.ts), as they stood before it, leave the queue: one typed on a card above by its
 * delivery, one sent in the task's own chat by its key, which is its row. True: the task read one, or is reading it now.
 */
export async function pickOutOfQueue(owner: string, messages: readonly ThreadMessage[]): Promise<boolean> {
  const rows = messages.map((m): ThreadDelivery => m.delivery ?? { state: 'claimed', at: m.at, ...(m.key ? { queued: m.key } : {}) });
  const left = await outOfQueue(owner, rows, new Date().toISOString());
  return left || rows.some((d) => d.state === 'delivered' || (d.state === 'claimed' && !d.queued));
}

/** The user's words in the viewer's line, at most this many characters. */
const VIEWER_WORDS_MAX = 160;

/**
 * The user's reply on a card of another task's, typed in this node's Threads (`viewer`): the node
 * hears at once, in one line riding its next message (never a wake), that it went to that task and
 * what it said. Without this line the node's chat shows nothing of a reply under a child's card, and
 * its session cannot tell where the reply went. The leaders' line after delivery (tellAbove) still
 * comes: it says the task read it. Never throws.
 */
async function tellViewer(viewer: string, owner: string, t: Pick<OrgThread, 'id' | 'title' | 'tasks'>, text: string): Promise<void> {
  try {
    const [{ orgTasks, leadSession }, { orgDisplayTitle }, { rideAnswered }] = await Promise.all([
      import('./org-store.js'), import('./org-tree.js'), import('./thread-answered-notes.js'),
    ]);
    const ownerTask = (await orgTasks()).find((x) => x.id === owner);
    const s = await leadSession(viewer).catch(() => null);
    if (!ownerTask || !s) return;
    const words = Array.from(text.replace(/\s+/g, ' ').trim());
    const said = words.length > VIEWER_WORDS_MAX ? `${words.slice(0, VIEWER_WORDS_MAX - 1).join('')}\u2026` : words.join('');
    await rideAnswered(s.claudeSessionId, `- ${q(orgDisplayTitle(ownerTask))} (${owner}): his reply on its card ${t.id} ${q(t.title)}, typed in your Threads, goes to it, not to you${said ? `: ${q(said)}` : ''}.`);
  } catch (err) {
    log.task.warn('org thread reply: the node he typed in was not told', { viewer, owner, threadId: t.id, error: err instanceof Error ? err.message : String(err) });
  }
}

/** A reply of `owner`'s came to it some other way (a move brought the thread, thread-reply-follow.ts): its wake. */
export function wakeOwner(owner: string): void {
  pendingOwners.add(owner);
  scheduleWake(owner);
}

/** Owners whose wake a test holds (holdReplyWakesForTest), each with whether a reply asked for it, or null. */
let heldWakes: Map<string, boolean> | null = null;
/** How many times startThreadReplies().stop ran: a hold's release after a stop starts nothing. */
let stops = 0;
/** Owners whose waiting wake a reply started (its gather window counts from that reply). */
const replyWakes = new Set<string>();
/** Owner → when its waiting wake fires (epoch ms), for _wakeDueAt. */
const wakeDue = new Map<string, number>();

/**
 * Tests: hold every owner's wake, the ones already waiting too, until the returned release runs,
 * then start each one held as what it was: one a reply asked for gathers from the release, a
 * re-check stays a re-check (the next reply still starts its own window). Replies filed meanwhile
 * all wait on it however long their requests take, so a test of "replies close together go as one
 * message" (or of a reply still pending while it does more) does not depend on its host filing
 * them inside the gather window.
 */
export function holdReplyWakesForTest(): () => void {
  const held = new Map<string, boolean>([...wakes.keys()].map((owner) => [owner, replyWakes.has(owner)]));
  for (const timer of wakes.values()) clearTimeout(timer);
  wakes.clear();
  replyWakes.clear();
  wakeDue.clear();
  heldWakes = held;
  const at = stops;
  return () => {
    if (heldWakes === held) heldWakes = null;
    // A stop meanwhile ended the hold and the wakes it held (startThreadReplies().stop).
    if (stops !== at) return;
    for (const [owner, reply] of held) scheduleWake(owner, { reply });
  };
}

/**
 * At most one wake waits per owner: later replies join it. A reply that finds only a wake no
 * reply started (a re-check after a send, a session start, the sweep) starts the window again from
 * itself: a burst of his replies gathers from its first one (2026-12-11: a re-check wake left from
 * the reply before fired just after the first of five quick replies and sent that one alone).
 */
export function scheduleWake(owner: string, opts: { reply?: boolean } = {}): void {
  if (heldWakes) { heldWakes.set(owner, heldWakes.get(owner) === true || opts.reply === true); return; }
  const waiting = wakes.get(owner);
  if (waiting) {
    if (!opts.reply || replyWakes.has(owner)) return;
    clearTimeout(waiting);
  }
  const ms = gatherMs();
  const timer = setTimeout(() => { wakes.delete(owner); replyWakes.delete(owner); wakeDue.delete(owner); void flushOwner(owner); }, ms);
  timer.unref?.();
  wakes.set(owner, timer);
  wakeDue.set(owner, Date.now() + ms);
  if (opts.reply) replyWakes.add(owner);
  else replyWakes.delete(owner);
}

async function flushOwner(owner: string): Promise<void> {
  if (flushing.has(owner)) { again.add(owner); return; }
  flushing.add(owner);
  try {
    await deliverPending(owner);
  } catch (err) {
    log.task.warn('org thread replies not delivered', { owner, error: err instanceof Error ? err.message : String(err) });
  } finally {
    flushing.delete(owner);
    if (again.delete(owner)) scheduleWake(owner);
  }
}

/** The session of `owner` his replies go to (none: they wait, pending). */
export async function sessionOf(owner: string): Promise<SessionRecord | null> {
  const { listTasksByIds } = await import('../task-manager.js');
  const task = (await listTasksByIds([owner]))[0];
  return task ? (await import('./thread-popup.js')).ownerSession(task) : null;
}

async function deliverPending(owner: string): Promise<void> {
  const session = await sessionOf(owner);
  // Kept: sent when a session of the task starts, or at the sweep.
  if (!session) return;
  const store = await import('./threads-store.js');
  const at = new Date().toISOString();
  const qm = `${REPLY_ROW_PREFIX}${crypto.randomUUID()}`;
  // One writer per message: his own replies go as his, each task's as that task's own (its frame
  // names one sender); a reply of another writer waits for the next wake, a moment later.
  let writer: ThreadWriter | undefined;
  // A stand-in's replies go apart from an agent's: the row says which stand-in wrote them (ThreadDelivery.standIn).
  let standIn: string | undefined;
  const claimed = await store.updateReplyDeliveries(owner, (t, m) => {
    if (m.delivery!.state !== 'pending') return undefined;
    // His own reply goes even when the thread closed meanwhile (the task or he settled it before it
    // went): his words reach the task, which reads them against the closed thread. An agent's goes no more.
    if (t.closed && !personsReply(m)) return { ...m.delivery!, state: 'dropped', at };
    const by: ThreadWriter = personsReply(m) ? 'human' : m.delivery!.by!;
    const wroteAs = by === 'human' ? undefined : m.delivery!.standIn;
    if (writer === undefined) { writer = by; standIn = wroteAs; }
    if (by !== writer || wroteAs !== standIn) return undefined;
    return { ...m.delivery!, state: 'claimed', at, queued: qm };
    // Each claimed reply names this session in the claim's own write, before the send: a short turn's
    // read cannot miss it, and the queued fence keeps one not read yet out of the read mark
    // (reply-queued.ts). Provisional: the delivered event's session replaces it (markDelivered).
  }, { sid: session.claudeSessionId });
  const going = claimed.filter((c) => c.message.delivery?.state === 'claimed');
  if (claimed.some((c) => c.message.delivery?.state === 'dropped')) {
    log.task.info('org thread replies dropped: their threads settled first', { owner, messages: claimed.filter((c) => c.message.delivery?.state === 'dropped').map((c) => c.message.id) });
  }
  if (!going.length) { if (!(await store.hasOpenDeliveries(owner))) pendingOwners.delete(owner); return; }
  queuedRows.set(qm, owner);
  try {
    await sendReplies(session, owner, going, qm, writer ?? 'human', standIn);
  } catch (err) {
    queuedRows.delete(qm);
    await store.updateReplyDeliveries(owner, (_t, m) => (m.delivery?.queued === qm && m.delivery.state === 'claimed' ? backToPending(m.delivery, at) : undefined));
    throw err;
  }
  log.task.info('org thread replies sent to their owner', { owner, sessionId: session.claudeSessionId, messageId: qm, replies: going.map((g) => g.message.id) });
  if (await store.hasOpenDeliveries(owner)) again.add(owner);
  else pendingOwners.delete(owner);
}

function wordsOf(m: ThreadMessage, header: (paths: readonly string[]) => string): string {
  return `${header(m.images ?? [])}${m.delivery?.whole ?? m.text}`;
}

/**
 * One message into the owner's session (his reply at once, as his chat; a task's after its running turn, queue-after-turn.ts): his words as
 * he wrote them, under the threads hint of the first; several replies each say their thread. A
 * reply to an ask the thread no longer asks gets Walnut's note riding in front, never in his words.
 */
async function sendReplies(s: SessionRecord, owner: string, going: Array<{ thread: OrgThread; message: ThreadMessage }>, qm: string, writer: ThreadWriter, standIn?: string): Promise<void> {
  // Where this reply's time went, logged when it ends, failed or not (sessions/send-steps.ts).
  const { withSendSteps } = await import('../sessions/send-steps.js');
  return withSendSteps('thread:reply', (clock) => sendRepliesTimed(s, owner, going, qm, writer, clock, standIn), () => ({ sessionId: s.claudeSessionId, taskId: owner }), { log: 'task' });
}

async function sendRepliesTimed(s: SessionRecord, owner: string, going: Array<{ thread: OrgThread; message: ThreadMessage }>, qm: string, writer: ThreadWriter, clock: import('../../lib/step-clock.js').StepClock, standIn?: string): Promise<void> {
  const sid = s.claudeSessionId;
  const human = writer === 'human';
  const { attachmentHeaderBlock } = await import('../../lib/attachment-headers.js');
  const header = (paths: readonly string[]) => attachmentHeaderBlock('images', paths);
  // Several at once: the note names the first alone, so each says the question of his it follows.
  const { boxWords, endedByWords } = await import('./thread-capture.js');
  const { boxQuestionOf } = await import('./thread-box-follow-up.js');
  const follows = (g: { thread: OrgThread; message: ThreadMessage }) => { const b = g.message.re ? boxQuestionOf(g.thread, g.message.re) : null; return b ? `${boxWords(b).trim()}\n` : ''; };
  // The note says the first one's press and what it ended (thread-capture.ts): each other one of his says its own.
  const { pressOf } = await import('./thread-pressed.js');
  const { pressedButtonLine } = await import('../pressed-button.js');
  const pressedIn = (g: { thread: OrgThread; message: ThreadMessage }) => {
    const p = human && g !== going[0] ? pressOf(g.thread, g.message) : undefined;
    return p ? `${pressedButtonLine(p)}\n` : '';
  };
  const endedIn = (g: { thread: OrgThread; message: ThreadMessage }) => { const e = human && g !== going[0] ? endedByWords(g.thread, g.message) : ''; return e ? `${e}\n` : ''; };
  const body = going.length === 1
    ? wordsOf(going[0].message, header)
    : going.map((g) => `In thread ${g.thread.id} ${q(g.thread.title)}:\n${follows(g)}${pressedIn(g)}${endedIn(g)}${wordsOf(g.message, header)}`).join('\n\n');
  const { rideLine } = await import('../sessions/status-riding.js');
  const { waitingDecision } = await import('./kept-served.js');
  for (const g of going) {
    if (!g.message.answers?.stale) continue;
    const now = waitingDecision(g.thread)?.ask;
    rideLine(sid, `thread-stale:${g.message.id}`, `- His reply in thread ${g.thread.id} ${q(g.thread.title)} answers what it asked before${now ? `; it asks now: ${q(now)}` : ''}. Read his words against what the thread asks now.`, undefined, undefined, undefined, undefined, true);
  }
  const first = going[0];
  const { prepareHintedSend } = await import('../hints/hint-send.js');
  const { sendMessageToSession } = await import('../session-message-queue.js');
  const { frameAsTaskWriter } = await import('../sessions/send-frame.js');
  clock.mark('words');
  // Already filed (under its key): the capture finds it filed and only names the thread.
  const { sentFromOfArg } = await import('../sessions/sent-from.js');
  // The app he sent them from, kept on each delivery when it was filed: this send runs after its request
  // ended. Replies gathered from different apps name none: one block cannot say two.
  const froms = new Set(going.map((g) => g.message.delivery?.from));
  const sentFrom = human ? (froms.size === 1 ? sentFromOfArg([...froms][0]) ?? null : null) : null;
  const prepared = await prepareHintedSend(sid, s, body, { sentBy: human ? 'person' : 'agent', sentFrom, threadId: first.thread.id, ...(first.message.key ? { threadKey: first.message.key } : {}), clock });
  // A task's reply is that task's note, named as its task_send names it (send-frame.ts), its hints
  // inside the one envelope as the queue's frame holds them; a writer Walnut cannot name (no task
  // behind it, or the task is gone) is framed as Walnut's by the queue (frameForSource), as before.
  const enqueue = (human ? null : await frameAsTaskWriter(prepared.enqueueText, writer)) ?? prepared.enqueueText;
  clock.mark('hints');
  await sendMessageToSession(sid, prepared.displayText, {
    // His reply goes into the running turn, as his chat does; a task's reply waits for the turn's end.
    source: human ? 'ui' : 'agent', taskId: owner, enqueueMessage: enqueue, hinted: true, messageId: qm, ...(human ? {} : { afterTurn: true }), clock,
    // A stand-in wrote it: the row keeps which one, so a hold's release is its send and reopens no finished task.
    ...(!human && standIn ? { standIn } : {}),
  });
  clock.mark('enqueue');
  // Queued: from here it is on its way, whatever the hints' bookkeeping does (never sent twice).
  await prepared.commit(sid).catch((err: unknown) => log.task.warn('org thread replies: hints not committed', { owner, error: err instanceof Error ? err.message : String(err) }));
  clock.mark('commit');
}

async function markWithdrawn(owner: string, qm: string): Promise<void> {
  await saidWhatItAsked(owner, qm, () => settleByRow(owner, qm, (d, at) => ({ ...d, state: 'dropped', at, withdrawn: true })));
}

/** The words of row `qm` on the threads of `owner` are taken back (`settle` first), and his chat box is told which questions they had answered. */
async function saidWhatItAsked(owner: string, qm: string, settle?: () => Promise<unknown>): Promise<void> {
  const [store, { askedByRow, saysGivenBack }] = await Promise.all([import('./threads-store.js'), import('../sessions/given-back.js')]);
  const ids = await store.readThreads(owner).then((all) => askedByRow(all.threads, qm)).catch(() => []);
  await settle?.();
  await store.noteWordsTakenBack(owner, qm);
  saysGivenBack(qm, ids.map((id) => ({ kind: 'ask', task: owner, id })));
}

const takeBackMissed = (err: unknown): void => log.task.warn('org thread replies: a take-back was not written', { error: err instanceof Error ? err.message : String(err) });

/** He took back a row of his own chat: his words on its task's threads (their key is the row's id: hints/hint-send.ts rowId). */
async function markChatWithdrawn(sid: string | undefined, qm: string): Promise<void> {
  const owner = sid ? (await import('../session-db.js')).sessionTaskAndEngineInStore(sid)?.taskId : undefined;
  if (owner) await saidWhatItAsked(owner, qm);
}

/**
 * Row `qm` went to the owner's session, or he took it back: every reply sent under it, now or before
 * (`earlierRows`), is settled so. A newer row such a reply went under since would carry his words a
 * second time, and is taken back (takeBackSpent).
 */
async function settleByRow(owner: string, qm: string, settle: (d: ThreadDelivery, at: string) => ThreadDelivery, sid?: string): Promise<Array<{ thread: OrgThread; message: ThreadMessage }>> {
  const store = await import('./threads-store.js');
  const at = new Date().toISOString();
  const done = await store.updateReplyDeliveries(owner, (_t, m) => (deliveryOpen(m) && carries(m.delivery, qm) ? settle(m.delivery!, at) : undefined), sid ? { sid } : {});
  queuedRows.delete(qm);
  const newer = new Set(done.flatMap((d) => { const rows = rowsOf(d.message.delivery); return rows.slice(rows.indexOf(qm) + 1); }));
  if (newer.size) await takeBackSpent(owner, done, newer);
  return done;
}

/**
 * Rows of replies just settled by another row of theirs (one that went into the session, or one he
 * took back): each that carries no reply still on its way is taken back, here or in the queue of the
 * host that runs the session, so his words reach the task once. A host that could not be asked
 * marks those replies `hostRow`: the sweep asks again until it answers (withdrawHostRows).
 */
async function takeBackSpent(owner: string, settled: ReadonlyArray<{ message: ThreadMessage }>, rows: ReadonlySet<string>): Promise<void> {
  const store = await import('./threads-store.js');
  // A row that also carries a reply still on its way keeps going.
  const still = new Set((await store.readThreads(owner)).threads.flatMap((t) => t.messages.filter(deliveryOpen).flatMap((m) => rowsOf(m.delivery))));
  const sid = (await sessionOf(owner).catch(() => null))?.claudeSessionId;
  const unasked = new Set<string>();
  for (const qm of rows) {
    queuedRows.delete(qm);
    if (still.has(qm)) continue;
    // Not here: the host that runs the session holds it (a row handed with its hold). Taken back
    // there too, or it goes at that turn's end and his words reach the task twice.
    const { asked } = await takeBackRow(qm, sid);
    if (!asked) unasked.add(qm);
  }
  if (unasked.size) {
    const ids = new Set(settled.map((x) => x.message.id));
    await store.updateReplyDeliveries(owner, (_t, m) => (ids.has(m.id) && rowsOf(m.delivery).some((r) => unasked.has(r)) ? { ...m.delivery!, hostRow: true } : undefined));
  }
}

/**
 * The task that owns this thread read his replies `messageIds` whole (its thread_get answer held
 * their words, ops/org-threads.ts): those still on their way are marked `seen`, so a
 * reply it writes may answer them (thread-requests-edit.ts unreadByNode), and no reader counts them
 * unread (replyUnread).
 *
 * A read never takes his words out of the queue: the row still goes as his own message (a task's after the
 * running turn), and stays his message's unread mark (reply-queued.ts queuedLines) until it does.
 * If a read withdrew the row, a thread_list of one thread could mark a reply on another thread read,
 * the session would never see its words, and a status line could rewrite that thread's summary as if
 * it had been answered. Reading the words twice costs a line; never reading them costs the user's
 * request (tests/core/org/person-row-takeback-guard.test.ts).
 * So the row says it was read (hints/thread-seen-note.ts), when it still waits in this server's queue.
 */
export async function repliesSeenByOwner(owner: string, threadId: string, messageIds: readonly string[]): Promise<number> {
  const store = await import('./threads-store.js');
  const ids = new Set(messageIds);
  // One whose rest is still on its way (`whole`) was shown cut, so it is not read yet.
  const unseen = (t: OrgThread, m: ThreadMessage) => t.id === threadId && ids.has(m.id) && deliveryOpen(m) && !m.delivery?.seen && !m.delivery?.whole;
  if (!(await store.readThreads(owner)).threads.some((t) => t.messages.some((m) => unseen(t, m)))) return 0;
  const at = new Date().toISOString();
  const seen = await store.updateReplyDeliveries(owner, (t, m) => (unseen(t, m) ? { ...m.delivery!, seen: at } : undefined));
  log.task.info('org thread replies seen by their owner in its thread; each still goes as his message', { owner, messages: seen.map((r) => r.message.id), rows: seen.map((r) => r.message.delivery?.queued).filter(Boolean) });
  await noteSeenOnRows(seen).catch((err: unknown) => log.task.warn('org thread replies: seen note not written', { owner, error: err instanceof Error ? err.message : String(err) }));
  return seen.length;
}

/** Each row carrying a reply just seen says so: in its text while it waits here, else riding the next message. */
async function noteSeenOnRows(seen: ReadonlyArray<{ thread: OrgThread; message: ThreadMessage }>): Promise<void> {
  const { withThreadSeenNote } = await import('../hints/thread-seen-note.js');
  const byRow = new Map<string, Array<{ threadId: string; seenAt: string; messageId: string }>>();
  for (const s of seen) {
    const qm = s.message.delivery?.queued;
    if (qm) byRow.set(qm, [...(byRow.get(qm) ?? []), { threadId: s.thread.id, seenAt: s.message.delivery!.seen!, messageId: s.message.id }]);
  }
  if (!byRow.size) return;
  const { findQueuedMessage, rewriteFrozenRows } = await import('../session-message-queue.js');
  for (const [qm, items] of byRow) {
    // Only a row still waiting in this server's queue gets the note (the queue checks it under its
    // lock: never one in its CLI's hands or already written). A row the host that runs the session
    // holds, or one in transit or the spool, goes without it: a note riding some later message would
    // reach the task after the reply, so none is sent, and the task reads the reply as it is.
    const row = await findQueuedMessage(qm);
    if (row) await rewriteFrozenRows(row.sessionId, [{ id: qm, from: row.message, to: withThreadSeenNote(row.message, items) }], { onlyWaiting: true });
  }
}

/** Replies settled whose row the host could not be asked to take back: asked again. */
async function withdrawHostRows(node: string): Promise<void> {
  const store = await import('./threads-store.js');
  const left = (await store.readThreads(node)).threads.flatMap((t) => t.messages.filter((m) => m.delivery?.hostRow && rowsOf(m.delivery).length));
  if (!left.length) return;
  const sid = (await sessionOf(node).catch(() => null))?.claudeSessionId;
  const done = new Set<string>();
  for (const qm of new Set(left.flatMap((m) => rowsOf(m.delivery)))) if (!sid || await withdrawOnHost(sid, qm)) done.add(qm);
  if (!done.size) return;
  await store.updateReplyDeliveries(node, (_t, m) => {
    if (!m.delivery?.hostRow || !rowsOf(m.delivery).every((r) => done.has(r))) return undefined;
    const { hostRow: _h, ...rest } = m.delivery;
    return rest;
  });
}

/**
 * A task's threads changed: every node that lists them above it hears it as a change of its own
 * Threads (`kind: 'below'`), so its list, its count and its dot follow; owners changed within
 * VIEWERS_MS go together.
 */
const VIEWERS_MS = 250;
const changedOwners = new Set<string>();
let viewersTimer: ReturnType<typeof setTimeout> | null = null;
function noteOwnerChanged(owner: string): void {
  changedOwners.add(owner);
  if (viewersTimer) return;
  viewersTimer = setTimeout(() => {
    viewersTimer = null;
    const owners = [...changedOwners];
    changedOwners.clear();
    void (async () => {
      const { orgTasks } = await import('./org-store.js');
      const { viewerIdsOf } = await import('./thread-popup.js');
      const { bus, EventNames } = await import('../event-bus.js');
      const all = await orgTasks();
      for (const o of owners) {
        for (const v of await viewerIdsOf(o, all)) {
          bus.emit(EventNames.ORG_THREADS_CHANGED, { taskId: v, kind: 'below', owner: o }, ['web-ui'], { source: 'org-threads' });
        }
      }
    })().catch((err) => log.task.warn('org threads: the nodes above were not told', { error: err instanceof Error ? err.message : String(err) }));
  }, VIEWERS_MS);
  viewersTimer.unref?.();
}

/**
 * Rows written to a CLI that still holds them in its queue (written into a running turn): the reply
 * reaches the model only when the CLI takes the line (SESSION_USER_LINE) or the row leaves the queue
 * answered. Until then the reply stays unread, so nothing the owner writes in the same turn the reply
 * was written into counts as an answer to it (thread-requests-edit.ts unreadByNode), and its close of
 * that thread is refused (thread-owed.ts). The write alone must not mark a reply delivered, because
 * the model has not read it yet.
 */
const writtenRows = new Set<string>();
/** The session each written row went to (its delivered event's), named on its replies once it is taken (markDelivered). Row ids are unique, so one left here is never misread; bounded with writtenRows. */
const writtenSessions = new Map<string, string>();
/** Rows the CLI took before their write's delivered event was handled (the two race). */
const takenRows = new Set<string>();

function noteTaken(id: string): void {
  const sid = writtenSessions.get(id);
  writtenSessions.delete(id);
  const waited = writtenRows.delete(id);
  if (!waited) {
    if (takenRows.size >= 2_000) takenRows.clear();
    takenRows.add(id);
    return;
  }
  settleDelivered(id, sid);
}

function settleDelivered(id: string, sid?: string): void {
  const owners = ownersOfRow(id);
  movedRows.delete(id);
  for (const owner of owners) void markDelivered(owner, id, sid).catch(() => {});
}

/** A delivered event: a row the session's queue no longer holds was read; one it still holds waits for its take. */
async function deliveredOrWritten(sessionId: string | undefined, ids: string[]): Promise<void> {
  let held = new Set<string>();
  if (sessionId) {
    try {
      const { getQueue } = await import('../session-message-queue.js');
      held = new Set((await getQueue(sessionId)).map((r) => r.id));
    } catch { /* unknown: count it read, as before */ }
  }
  for (const id of ids) {
    if (takenRows.delete(id) || !held.has(id)) { settleDelivered(id, sessionId); continue; }
    if (writtenRows.size >= 2_000) { writtenRows.clear(); writtenSessions.clear(); }
    writtenRows.add(id);
    if (sessionId) writtenSessions.set(id, sessionId);
  }
}

/**
 * The owner's session read the replies in row `qm` (or an earlier row of theirs): delivered, then the
 * leaders above hear it once. `sid`: the session the delivered event came from, which each takes
 * (ThreadMessage.sid), over the one a later claim named (review r28c r1, m1: a row left unsent in one
 * session and sent again to another, then read late by the first). Unknown (a sweep): the claim's stands.
 */
export async function markDelivered(owner: string, qm: string, sid?: string): Promise<void> {
  const done = await settleByRow(owner, qm, (d, at) => ({ ...d, state: 'delivered', at }), sid);
  if (done.length) await tellAbove(owner);
}

/** Each delivered reply the leaders were not told of yet: one line each, riding their next message. */
async function tellAbove(owner: string): Promise<void> {
  const store = await import('./threads-store.js');
  const untold = (await store.readThreads(owner)).threads.flatMap((t) => t.messages.filter((m) => m.delivery?.state === 'delivered' && !m.delivery.told).map((m) => ({ t, m })));
  if (!untold.length) return;
  const told = new Set(untold.map((x) => x.m.id));
  await store.updateReplyDeliveries(owner, (_t, m) => (told.has(m.id) && m.delivery && !m.delivery.told ? { ...m.delivery, told: true } : undefined));
  try {
    const { orgTasks, leadSession } = await import('./org-store.js');
    const { openTask, viewerIdsOf } = await import('./thread-popup.js');
    const { keepsThreads } = await import('./keeps-threads.js');
    const { orgDisplayTitle } = await import('./org-tree.js');
    const { rideAnswered } = await import('./thread-answered-notes.js');
    const all = await orgTasks();
    const ownerTask = all.find((t) => t.id === owner);
    if (!ownerTask) return;
    const byId = tasksByIdOf(all);
    const name = orgDisplayTitle(ownerTask);
    for (const id of await viewerIdsOf(owner, all)) {
      const v = byId.get(id);
      if (!v || !keepsThreads(v) || !openTask(v)) continue;
      const s = await leadSession(id).catch(() => null);
      if (!s) continue;
      for (const { t } of untold) await rideAnswered(s.claudeSessionId, `- ${q(name)} (${owner}): he answered its thread ${t.id} ${q(t.title)}.`);
    }
  } catch (err) {
    log.task.warn('org thread reply: the leaders were not told', { owner, error: err instanceof Error ? err.message : String(err) });
  }
}

/**
 * Every node's replies on their way, read again (a boot, every SWEEP_MS): pending ones get their
 * wake when the owner can take them; a claimed one whose row is not in this server's queue is placed
 * by thread-reply-rows.ts (the queue's settled lines, then the delivery ledger): delivered when it
 * went, left claimed while it waits in the queue of the host that runs the session, dropped when a
 * Stop handed it back, and back to pending (sent again rather than lost, every row of it taken back
 * first) only when it left unsent; the leaders are never told of a reply that did not arrive.
 * Delivered ones the leaders were not told of are told. One sweep at a time: a call while one runs
 * runs once after it.
 */
let sweeping: Promise<void> | null = null;
let sweepAgain: Promise<void> | null = null;
export function sweepThreadReplies(): Promise<void> {
  // One read (core/read-scope.ts): every node's file stat'd once, all at once, its own reads of a node after its loop's included.
  if (!sweeping) return (sweeping = withReadScope(sweepOnce).finally(() => { sweeping = null; }));
  return (sweepAgain ??= sweeping.catch(() => {}).then(() => { sweepAgain = null; return sweepThreadReplies(); }));
}

async function sweepOnce(): Promise<void> {
  const { threadsPopUpOn } = await import('./thread-popup-rules.js');
  if (!(await threadsPopUpOn())) return;
  const store = await import('./threads-store.js');
  const { findQueuedMessage } = await import('../session-message-queue.js');
  const { wentOutAsLine } = await import('../session-queue-lines.js');
  const unplaced: Array<{ node: string; m: ThreadMessage }> = [];
  const nodes = await store.threadTaskIds();
  await store.prefetchThreadReads(nodes);
  for (const node of nodes) {
    const msgs = (await store.readThreads(node)).threads.flatMap((t) => t.messages.filter((m) => m.delivery));
    if (!msgs.length) continue;
    if (msgs.some((m) => m.delivery!.state === 'pending')) { pendingOwners.add(node); scheduleWake(node); }
    for (const m of msgs.filter((x) => x.delivery!.state === 'claimed')) {
      const qm = m.delivery!.queued;
      if (qm && await findQueuedMessage(qm)) { queuedRows.set(qm, node); continue; }
      // Its row went out as a line and left the queue (its delivered event fell before this
      // server mapped the row, at a restart): delivered, never sent a second time.
      if (qm && await wentOutAsLine(qm)) { await markDelivered(node, qm); continue; }
      unplaced.push({ node, m });
    }
    if (msgs.some((m) => m.delivery!.state === 'delivered' && !m.delivery!.told)) await tellAbove(node);
    if (msgs.some((m) => m.delivery!.hostRow)) await withdrawHostRows(node);
  }
  if (!unplaced.length) return;
  // The ledger, read once for every reply not placed here, from the day of the oldest claim.
  const since = unplaced.map((u) => u.m.delivery!.at).sort()[0]!;
  const trails = await ledgerTrailsOf(new Set(unplaced.flatMap((u) => rowsOf(u.m.delivery))), since)
    .catch((err) => { log.task.warn('org thread replies: the delivery ledger was not read; replies are placed without it', { error: err instanceof Error ? err.message : String(err) }); return new Map<string, DeliveryTrail>(); });
  for (const { node, m } of unplaced) await placeClaimed(node, m, trails);
}

/** A claimed reply whose row is not in this server's queue: where it is decides (thread-reply-rows.ts). */
async function placeClaimed(node: string, m: ThreadMessage, trails: Map<string, DeliveryTrail>): Promise<void> {
  const qm = m.delivery!.queued;
  const out = await placeUnplaced(m, trails, !!qm && queuedRows.has(qm), async () => (await sessionOf(node).catch(() => null))?.claudeSessionId);
  if (out.place === 'delivered') return markDelivered(node, out.row!);
  if (out.place === 'taken-back') return markWithdrawn(node, qm!);
  // Waits on the host: its delivered event comes over the host's channel, heard here again after a restart.
  if (out.place === 'waits-on-host') { queuedRows.set(qm!, node); return; }
  if (!out.ready) return;
  // Its late delivered event still finds the reply (settleByRow covers its earlier rows).
  if (qm) queuedRows.set(qm, node);
  const at = new Date().toISOString();
  const moved = await (await import('./threads-store.js')).updateReplyDeliveries(node, (_t, x) => (x.id === m.id && x.delivery?.state === 'claimed' && x.delivery.queued === qm ? backToPending(x.delivery, at) : undefined));
  if (!moved.length) return;
  log.task.info('org thread reply: sent again, its row left unsent', { owner: node, messageId: qm, reply: m.id, place: out.place });
  pendingOwners.add(node);
  scheduleWake(node);
}

/** Primary only (server.ts): the delivered events, a session coming back for an owner, the sweep. */
export function startThreadReplies(opts: { firstMs?: number } = {}): { stop: () => void } {
  let stopped = false;
  void (async () => {
    const { bus, EventNames } = await import('../event-bus.js');
    if (stopped) return;
    bus.subscribe('org-thread-replies', (event) => {
      const d = (event.data ?? {}) as { messageIds?: string[]; rowIds?: string[]; taskId?: string; kind?: string; sessionId?: string };
      if (event.name === EventNames.SESSION_MESSAGES_DELIVERED) {
        const ids = (d.messageIds ?? []).filter((id) => ownersOfRow(id).length > 0);
        if (ids.length) void deliveredOrWritten(d.sessionId, ids).catch(() => {});
        return;
      }
      if (event.name === EventNames.SESSION_USER_LINE) {
        // The CLI took the line that carries these rows: the model has his words now.
        for (const id of d.rowIds ?? []) noteTaken(id);
        return;
      }
      if (event.name === EventNames.SESSION_QUEUED_CANCELLED || event.name === EventNames.SESSION_QUEUE_LEFT) {
        // He took his reply back from the queue (a Stop, or his own Delete of that row: person-row-guard.ts):
        // it stays in the thread, and is not sent again. Any other way a row left is not his (the sweep places it).
        const exits = (event.data as { exits?: Record<string, { step?: string; why?: string }> } | undefined)?.exits, his = rowsHeTookBack(event);
        for (const id of d.messageIds ?? []) {
          if (!his.includes(id)) {
            // A row written into a running turn that the CLI read (or that rode another line) has reached the
            // model; one that left unsent is the sweep's to place again.
            const step = exits?.[id]?.step;
            if (step === 'read' || step === 'written') { if (writtenRows.has(id)) noteTaken(id); } else if (step === 'removed' || step === 'dropped') writtenRows.delete(id);
            continue;
          }
          writtenRows.delete(id);
          const owners = ownersOfRow(id);
          movedRows.delete(id);
          for (const owner of owners) void markWithdrawn(owner, id).catch(takeBackMissed);
          if (!owners.length) void markChatWithdrawn(d.sessionId, id).catch(takeBackMissed);
        }
        return;
      }
      if (event.name === EventNames.ORG_THREADS_CHANGED) {
        // A turn's marks only (lib/threads-change.ts) change nothing the nodes above list.
        if (d.taskId && d.kind !== 'below' && !marksOnly(d) && threadsPopUpNow()) noteOwnerChanged(d.taskId);
        return;
      }
      if (d.taskId && pendingOwners.has(d.taskId)) scheduleWake(d.taskId);
    }, { global: true, interest: [EventNames.SESSION_MESSAGES_DELIVERED, EventNames.SESSION_USER_LINE, EventNames.SESSION_QUEUED_CANCELLED, EventNames.SESSION_QUEUE_LEFT, EventNames.SESSION_STARTED, EventNames.ORG_THREADS_CHANGED] });
  })();
  const sweep = () => { void sweepThreadReplies().catch((err) => log.task.warn('org thread replies: sweep failed', { error: err instanceof Error ? err.message : String(err) })); };
  const first = setTimeout(sweep, opts.firstMs ?? 20_000);
  first.unref?.();
  const every = setInterval(sweep, SWEEP_MS);
  every.unref?.();
  return {
    stop: () => {
      stopped = true;
      if (viewersTimer) clearTimeout(viewersTimer);
      viewersTimer = null;
      changedOwners.clear();
      clearTimeout(first);
      clearInterval(every);
      for (const t of wakes.values()) clearTimeout(t);
      wakes.clear();
      replyWakes.clear();
      wakeDue.clear();
      // A test's hold ends with the replies it held: one left by a test that threw before its release
      // would swallow every wake of the process after it.
      heldWakes = null;
      stops++;
      void import('../event-bus.js').then(({ bus }) => bus.unsubscribe('org-thread-replies'));
    },
  };
}

/** Test seam: the wakes waiting now. */
export function _pendingWakes(): string[] { return [...wakes.keys()]; }
/** Tests: when `owner`'s waiting wake fires (epoch ms), or undefined. */
export function _wakeDueAt(owner: string): number | undefined { return wakeDue.get(owner); }
