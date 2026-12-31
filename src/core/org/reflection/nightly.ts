/**
 * The reflection: every two hours a node reads what the user wrote to its team since and decides itself what went
 * wrong, whom to tell and which lesson to write. Code only gathers: his messages, whole (day-words.ts), and facts the
 * node cannot see from its chat (how much of its guidance the sessions read, the lines he deleted, the pain
 * registry). Before 2026-12-28 a model that saw an excerpt judged each moment, corrected the session in the node's
 * name and rewrote the guidance, and six more calls repaired what it wrote; a model without the context is quick, but wrong too often.
 *
 * One note at most in each two hours (slotOf), only when he wrote to the team since the last (2026-12-30: a
 * note once a night reached the node about 6 hours after his words). The one after NIGHTLY_AT, or the
 * first once the server runs again, also goes for questions alone and for what the pain registry says new.
 *
 * It must not pile up, or two hours cost more than they bring: a note holds only his new words and the questions still to check, what
 * never changes goes whole once per conversation (hints/standing-lines.ts), and a lesson takes the place of a line.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { standingLine } from '../../hints/standing-lines.js';
import { clause } from '../../../utils/format.js';
import { nodeArtifactsDir } from '../../artifacts/paths.js';
import { messageOf, renderWords, wordsOfTeam, type TaskWords, type WordsDeps } from './day-words.js';
import { askCode, asksToCheck, namedBefore, placeOf } from './asks-checked.js';
import { guidanceFileOf, keepLeftOut, leftOutFileOf, linesGone, readGuidance, readWaitingKept, waitingFileOf } from './guidance-file.js';
import { forgetPutBack, hisDeletedOf, olderKey } from './guidance-user-edit.js';
import { GUIDANCE_READ_MAX, GUIDANCE_TEXT_ROOM } from './guidance-budget.js';
import { painsFileOf, painsNightlyText, painsReport } from './pains.js';
import { readGuardRun, readPainsFile } from './pains-store.js';
import { localDate, readReflectionState, updateReflectionState } from './state.js';
import { guidanceRoomLeft } from './team-guidance-hint.js';

/** Minutes after local midnight: before the leads' evening routines. One of the slots (slotOf). */
export const NIGHTLY_AT_MIN = 19 * 60 + 45;
/** The first note of a node reads this far back. */
const FIRST_LOOKBACK_MS = 48 * 3600_000;
/** A message no note listed is still looked for this long: a send that failed, a server that stood still. */
export const LOOKBACK_MS = 7 * 24 * 3600_000;

/** One file a note: it holds that note's messages alone, and a node that was busy still finds the one before. */
export const wordsFileOf = (nodeId: string, nowMs: number): string => {
  const d = new Date(nowMs);
  const time = `${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
  return path.join(nodeArtifactsDir(nodeId), 'reflections', `${localDate(nowMs)}-${time}-his-words.md`);
};

export interface NightlyDeps extends WordsDeps {
  allTasks: () => Promise<readonly Task[]>;
  send: (node: Task, text: string, title: string) => Promise<boolean>;
}

/** What the node is told of its guidance file, in facts. Pure. */
export function guidanceFacts(nodeId: string, nodeName: string, lines: readonly string[], waiting: number, hisDeleted: readonly string[], leftOut: number): string {
  const left = guidanceRoomLeft(nodeName, lines);
  const lost = guidanceRoomLeft(nodeName, lines, GUIDANCE_READ_MAX) < 0;
  return [
    `Your team guidance (${guidanceFileOf(nodeId)}), which every session of your team reads when it starts: ${lines.length} line${lines.length === 1 ? '' : 's'}.`,
    `- Room: ${GUIDANCE_TEXT_ROOM} characters in all, ${left >= 0 ? `${left} still free` : `${-left} too many now`}. A session reads ${GUIDANCE_READ_MAX} at most, for lines only he may shorten${lost ? ': the last lines reach no session now' : ''}.`,
    ...(waiting ? [`- ${waiting} older lesson${waiting === 1 ? ' waits' : 's wait'} under "New lessons" in ${waitingFileOf(nodeId)}: give each its place in the guidance, then take it out there (Walnut writes that file no more, whatever its head says; leave its other parts).`] : []),
    ...(leftOut ? [`- ${leftOut} line${leftOut === 1 ? '' : 's'} left the guidance since you were last told, kept word for word in ${leftOutFileOf(nodeId)}: put back any rule still needed.`] : []),
    ...(hisDeleted.length ? ['- The user deleted these himself, so never write them again:', ...hisDeleted.map((l) => `  - ${l}`)] : []),
  ].join('\n');
}

const agoText = (at: string | undefined, nowMs: number): string => {
  const h = at ? Math.floor((nowMs - Date.parse(at)) / 3600_000) : NaN;
  return Number.isNaN(h) ? '' : h < 24 ? `, ${h}h ago` : `, ${Math.floor(h / 24)}d ago`;
};
/** The questions the node has not reported checked, a part of them a note (asks-checked.ts). */
const askingText = (nodeId: string, asks: ReturnType<typeof asksToCheck>, nowMs: number): string[] => [
  `Questions that wait on him now, on a card or as a task's own question, and that you have not reported checked: ${asks.now.length}${asks.later ? ` (${asks.later} more come with the next notes)` : ''}.`,
  ASKS_HOW,
  ...asks.now.map((a) => `  - ${a.id === nodeId ? 'Your own' : a.title} (${a.id}${a.card ? `, card ${a.card}` : ''}${agoText(a.at, nowMs)}${a.again ? ', named before' : ''}): ${a.ask} [${askCode(a.hash)}]`),
];

/** What the node does with his words. One line, for a standing line is one: whole once per conversation, then short. */
export const REFLECT_HOW = 'Read all of it now and reflect on it yourself, so that no mistake has to be pointed out by him twice. Nobody judged these messages and no session was told anything: only you know what each task was asked, so only you can tell a mistake from a change of mind. '
  + '(1) Before you call something a mistake, read what the session did there (task_history), or ask it: a guess about a session is worth less than nothing. '
  + '(2) Still wrong now: tell that task what was wrong and the right way (task_send). He said it to the session already, so one that took it up needs nothing from you. '
  + '(3) A lesson another task could need goes in your guidance, by you, and the guidance stays light: every session of your team reads it at its start, and in a list that keeps growing the rules that matter are missed. So sharpen the line that is nearly it, or fold lines that share a cause into one general line starting "- ". A new line only for what none there can be made to say, and past a dozen lines it takes the place of one no longer needed, or two that are close become one. No limit he set is lost in a merge, only he may shorten a line that quotes him, and a line his newer words overrule goes. When he had to repeat what the guidance already says, the line failed: change it, or hand the fix to the task that owns that part of the product. A yes he gave once is no lesson: never write a line that lets a session take a step his rules keep with him. '
  + '(4) About you, not your team: your MEMORY.md, kept light the same way. '
  + '(5) A complaint, about the product or about how an agent went about it, goes in the pain registry with his words, so its fix is followed up: POST /api/v1/org/nodes/<your task id>/pains (the api op) with { "complaint": { "same_as": "<the pain it repeats, from pains.md beside your guidance when there is one; left out for a new one>", "title", "scope": "all_users" or "only_him", "quote": { "at", "text", "taskId", "images" } as the file shows them, "rootCause", "owner": { "taskId", "title" }, "habit": true when only about how an agent went about it (no test can guard that) } }. '
  + 'Nothing to learn is the usual answer: write nothing then. Nothing here is his yes to a step his rules keep with him, and this needs no message to him.';
/** Enough to act on alone: a note may be read before the one that said it whole, or after a compaction dropped that one. */
export const REFLECT_HOW_SHORT = 'Read all of it now and reflect on it yourself, as the first of these notes said in full. Read what a session did before you call it a mistake, and tell a task that is still wrong now (task_send). Fold a lesson into the line of your guidance that is nearly it: the guidance stays light, no limit he set is lost and a line quoting him stays as it is. A complaint of his goes in the pain registry (POST /api/v1/org/nodes/<your task id>/pains). Nothing to learn is the usual answer: write nothing then, and send him nothing.';
export const ASKS_HOW = 'Go through every one: nobody else checks them, and each that should not be there costs him a read. Open each now, also one you know (thread_get for a card, with "task" when another task holds it; task_get for a task\'s own question): it may have changed since you last read it, and a report is taken only for one read after this note. Look up every card, task, person or date it speaks of too, and hold it against what he said since it was written: is it his to decide, asked nowhere else, still true, and can he answer it at a glance, with the words he is to choose between in the question itself? One that is not, put right now: on your own card yourself (thread_update: other words, or closed with why; asked in another place too, its ask_owner names the task that asks it), a task\'s by telling that task what is wrong with it (task_send). A question that sends him to other cards is right only when those are. '
  + 'Then report the ones you opened and that are right now, by the code in [ ]: POST /api/v1/org/nodes/<your task id>/asks-checked (the api op) with { "checked": ["<code>", ...] }. One you did not get to, or that a task still has to change, leave out: it comes again a day later, and a task you told is not told again unless it did nothing. A card you reworded counts as a new question and comes once more.';
export const ASKS_HOW_SHORT = 'Go through every one, as told before: read each now (thread_get, with "task" when another task holds the card, or task_get for a task\'s own question; a report is taken only for one read after this note) with what it speaks of and what he said since, and put right now each that is not his, asked twice, no longer true or not clear at a glance. Then report the ones that are right by their code: POST /api/v1/org/nodes/<your task id>/asks-checked { "checked": ["<code>", ...] }. One a task still has to change, leave out and do not tell that task twice: it comes again a day later.';
// A lead reads dozens of messages in two hours: the usual net (STANDING_FULL_EVERY) would say these whole every time.
const HOW_WHOLE_EVERY = 400;
standingLine('reflection-how', REFLECT_HOW, REFLECT_HOW_SHORT, HOW_WHOLE_EVERY);
standingLine('reflection-asks-opened', ASKS_HOW, ASKS_HOW_SHORT, HOW_WHOLE_EVERY);

/** The note. Pure. */
export function nightlyText(p: { nodeId: string; words: readonly TaskWords[]; unread: ReadonlyArray<{ id: string; title: string }>; asks: ReturnType<typeof asksToCheck>; nowMs: number; file: string; guidance: string; pains: string }): string {
  const team = p.words.filter((w) => !w.own);
  const n = team.reduce((s, w) => s + w.messages.length, 0);
  const unread = p.unread.length ? [`Not in it, for its record could not be read: ${p.unread.map((t) => `${t.title} (${t.id})`).join(', ')}. The next note tries again.`] : [];
  const asks = p.asks.now.length ? askingText(p.nodeId, p.asks, p.nowMs) : [];
  return [
    ...(n ? [
      `What the user ("he" below) wrote to your team since the last note, every message in his own words (${n} in ${team.length} task${team.length === 1 ? '' : 's'}): ${p.file} (on the machine Walnut runs on; from another host read it there with host_exec, host "__local__", and leave no copy)`,
      ...unread,
      '',
      REFLECT_HOW,
      '',
      ...(asks.length ? [...asks, ''] : []),
      p.guidance,
    ] : [`The user ("he" below) wrote nothing ${unread.length ? 'that could be read ' : ''}to your team since the last note; ${[p.asks.now.length ? 'questions wait on him' : '', p.pains ? 'the pain registry needs you' : ''].filter(Boolean).join(', and ')}.`, ...unread]),
    ...(!n && asks.length ? ['', ...asks] : []),
    ...(p.pains ? ['', p.pains] : []),
    '', 'No reply is needed.',
  ].join('\n');
}

/** The pain registry's lines for tonight: its unowned pains and the guard tests not known to pass ('' for none). */
export async function painsNightly(nodeId: string, nowMs: number): Promise<string> {
  const read = await readPainsFile(nodeId);
  const waits = await fsp.stat(path.join(path.dirname(painsFileOf(nodeId)), 'pains-pending.jsonl')).then(() => true, () => false)
    ? `Pain registry: complaints an older release could not file wait in ${path.join(path.dirname(painsFileOf(nodeId)), 'pains-pending.jsonl')}: file each, then delete that file.` : '';
  if (read.state === 'missing') return waits;
  // A registry that cannot be read is never written over: someone must fix it, so it is said.
  if (read.state === 'bad') return `Pain registry (${painsFileOf(nodeId)}): it cannot be read and no complaint is filed until it is fixed: ${clause(read.why)}.`;
  const run = await readGuardRun(nodeId);
  return [painsNightlyText(painsFileOf(nodeId), painsReport(read.entries, run, nowMs), run), waits].filter(Boolean).join('\n');
}

const hashOf = (t: string) => crypto.createHash('sha256').update(t).digest('hex').slice(0, 16);

/** Of ids kept with a time, those still within reach. */
const recentAt = (nowMs: number) => (kept: Record<string, string> | undefined): Record<string, string> =>
  Object.fromEntries(Object.entries(kept ?? {}).filter(([, t]) => nowMs - Date.parse(t) < 2 * LOOKBACK_MS));

/** The start of the two hours `nowMs` is in, as ISO: a quarter to each even hour, so 19:45 (NIGHTLY_AT_MIN) is one. Pure. */
export function slotOf(nowMs: number): string {
  const d = new Date(nowMs - 45 * 60_000);
  const h = d.getHours();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h % 2 ? h : h - 1, 45).toISOString();
}

/** The local day whose 19:45 passed last. Pure. */
export function eveningOf(nowMs: number): string {
  const d = new Date(nowMs);
  if (d.getHours() * 60 + d.getMinutes() >= NIGHTLY_AT_MIN) return localDate(nowMs);
  return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 12).getTime());
}

/** The note of these two hours to one node, once. Answers what it did. */
export async function nightlyNote(node: Task, nodeName: string, nowMs: number, deps: NightlyDeps): Promise<'sent' | 'done' | 'none' | 'failed'> {
  const date = eveningOf(nowMs);
  const recent = recentAt(nowMs);
  const state = await readReflectionState(node.id);
  const slot = slotOf(nowMs);
  const evening = !(state.nightly && state.nightly >= date);
  if (!evening && state.slot && state.slot >= slot) return 'done';
  // First seen by day: its first note comes with the next two hours, not now.
  if (!state.nightly && date !== localDate(nowMs)) {
    await updateReflectionState(node.id, (s) => { s.nightly = date; s.slot = slot; });
    return 'done';
  }
  const listFrom = state.listFrom ?? new Date(nowMs - FIRST_LOOKBACK_MS).toISOString();
  const lookback = new Date(nowMs - LOOKBACK_MS).toISOString();
  // Read before these two hours are marked done: a read that fails is tried again on the next tick.
  const all = await deps.allTasks();
  const { words, unread, asking: askingNow } = await wordsOfTeam(node, all, listFrom > lookback ? listFrom : lookback, deps, nowMs, new Set(Object.keys(state.listed ?? {})));

  const lines = (await readGuidance(node.id)).map((l) => l.text);
  forgetPutBack(state, lines);
  const deleted = hisDeletedOf(state).filter((x) => !x.told).map((x) => x.text);
  const his = new Set([...hisDeletedOf(state).map((x) => olderKey(x.text)), ...(state.userRemoved ?? [])]);
  const gone = linesGone(state.guidanceCopy ?? state.guidanceSeen?.lines ?? [], lines).filter((l) => !his.has(olderKey(l)));
  await keepLeftOut(node.id, gone, localDate(nowMs));
  const leftOut = (state.leftOutUntold ?? 0) + gone.length;
  // Marked before the send: one that fails is not sent again in these two hours, and all it would have said is said the next.
  await updateReflectionState(node.id, (s) => { s.nightly = date; s.slot = slot; s.listFrom = listFrom; s.guidanceCopy = lines; s.leftOutUntold = leftOut; forgetPutBack(s, lines); });

  const painsNow = evening ? await painsNightly(node.id, nowMs).catch(() => '') : '';
  const painsHash = painsNow ? hashOf(painsNow) : '';
  // An unchanged list is not sent again: every note wakes the node's session.
  const pains = !painsHash || painsHash === state.painsNote ? '' : painsNow;
  // What he said to the node alone it read in its chat: that waits for a note that goes out anyway.
  const team = words.some((w) => !w.own);
  const open = askingNow.map((a) => ({ ...a, hash: hashOf(a.key) }));
  const asks = asksToCheck(open, state, nowMs);
  if (!team && !(evening && (pains || asks.now.length))) return 'none';
  const file = wordsFileOf(node.id, nowMs);
  if (team) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, renderWords(nodeName, new Date(nowMs).toISOString(), words));
  }
  // What a rewrite took out is said once a day, in the first note about the team after 19:45: said each time, it asks for the lines back that were just folded.
  const tellLeftOut = state.leftOutTold === date ? 0 : leftOut;
  const guidance = guidanceFacts(node.id, nodeName, lines, (await readWaitingKept(node.id).catch(() => [])).length, deleted, tellLeftOut);
  const ok = await deps.send(node, nightlyText({ nodeId: node.id, words, unread, asks, nowMs, file, guidance, pains }), 'Reflect on what he wrote to your team').catch((err) => {
    log.task.warn('reflection: the nightly note was not sent', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) });
    return false;
  });
  if (!ok) return 'failed';
  const at = new Date(nowMs).toISOString();
  const keptOpen = (told: Record<string, string> = {}) => Object.fromEntries(open.filter((a) => told[a.hash]).map((a) => [a.hash, told[a.hash]!]));
  await updateReflectionState(node.id, (s) => {
    s.askedTold = { ...recent(namedBefore(s)), ...keptOpen(namedBefore(s)), ...Object.fromEntries(asks.now.map((a) => [a.hash, at])) };
    const named = <T>(m: Record<string, T> = {}) => Object.fromEntries(Object.entries(m).filter(([h]) => s.askedTold![h]));
    s.askedAt = { ...named(s.askedAt), ...Object.fromEntries(asks.now.map((a) => [a.hash, placeOf(a)])) };
    s.askedOpened = named(s.askedOpened);
    // Kept a while past the last time it was open: a task in a turn shows no question for that moment.
    s.asksChecked = { ...recent(s.asksChecked), ...Object.fromEntries(open.filter((a) => s.asksChecked?.[a.hash]).map((a) => [a.hash, at])) };
    if (pains) s.painsNote = painsHash;
    // The guidance and his words are in a note about the team only.
    if (!team) return;
    s.leftOutUntold = Math.max(0, (s.leftOutUntold ?? 0) - tellLeftOut);
    s.leftOutTold = date;
    s.hisDeleted = hisDeletedOf(s).map((x) => (deleted.includes(x.text) ? { ...x, told: true as const } : x));
    s.listed = {
      ...recent(s.listed),
      ...Object.fromEntries(words.flatMap((w) => w.messages.flatMap((m) => m.ids.map((id) => [id, at])))),
    };
  });
  return 'sent';
}

/** The real dependencies. */
export function nightlyDeps(): NightlyDeps {
  return {
    allTasks: async () => (await import('../org-store.js')).orgTasks(),
    readMessages: async (taskId) => (await (await import('../../sessions/user-asks.js')).readUserAsks(taskId)).asks.flatMap(messageOf),
    readThreads: async (taskId) => {
      const [{ readThreads }, { decisionsAsked }, { threadAskText, snoozedNow }, { shownAskId }] = await Promise.all([
        import('../threads-store.js'), import('../ask-alike.js'), import('../thread-view.js'), import('../ask-id-words.js'),
      ]);
      return (await readThreads(taskId)).threads.map((t) => {
        const asking = snoozedNow(t) ? [] : decisionsAsked(t).map((as) => { const id = shownAskId(as); return { ask: threadAskText(as) ?? t.title, ...(id ? { id } : {}), ...(as.needsAt ? { at: as.needsAt } : {}) }; });
        return { id: t.id, title: t.title, messages: t.messages.flatMap(messageOf), asking };
      });
    },
    send: async (node, text, title) => {
      const { performSessionSend } = await import('../../sessions/session-send-core.js');
      await performSessionSend({ to: node.id, text, title, source: 'org-reflection', expectReply: false });
      return true;
    },
  };
}
