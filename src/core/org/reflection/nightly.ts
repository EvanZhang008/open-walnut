/**
 * The reflection: once a night a node reads what the user wrote to its team that day and decides itself what went
 * wrong, whom to tell and which lesson to write. Code only gathers: his messages, whole (day-words.ts), and facts the
 * node cannot see from its chat (how much of its guidance the sessions read, the lines he deleted, the pain
 * registry). Before 2026-12-28 a model that saw an excerpt judged each moment, corrected the session in the node's
 * name and rewrote the guidance, and six more calls repaired what it wrote; the user: a model without the context
 * "is fast, but not accurate at all".
 *
 * One note an evening, after NIGHTLY_AT on the server's clock, or as soon as the server runs again when it slept
 * through it. A day he wrote nothing to the team, and the registry says nothing new, sends none.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Task } from '../../types.js';
import { log } from '../../../logging/index.js';
import { clause } from '../../../utils/format.js';
import { nodeArtifactsDir } from '../../artifacts/paths.js';
import { messageOf, renderWords, type Asking, wordsOfTeam, type TaskWords, type WordsDeps } from './day-words.js';
import { guidanceFileOf, keepLeftOut, leftOutFileOf, linesGone, readGuidance, readWaitingKept, waitingFileOf } from './guidance-file.js';
import { forgetPutBack, hisDeletedOf, olderKey } from './guidance-user-edit.js';
import { GUIDANCE_QUOTED_ROOM, GUIDANCE_TEXT_ROOM } from './guidance-budget.js';
import { painsFileOf, painsNightlyText, painsReport } from './pains.js';
import { readGuardRun, readPainsFile } from './pains-store.js';
import { localDate, readReflectionState, updateReflectionState } from './state.js';
import { guidanceRoomLeft, quotedLinesCut } from './team-guidance-hint.js';

/** Minutes after local midnight: before the leads' evening routines. */
export const NIGHTLY_AT_MIN = 19 * 60 + 45;
/** The first note of a node reads this far back. */
const FIRST_LOOKBACK_MS = 48 * 3600_000;
/** A message no note listed is still looked for this long: a send that failed, a server that stood still. */
export const LOOKBACK_MS = 7 * 24 * 3600_000;

export const wordsFileOf = (nodeId: string, date: string): string => path.join(nodeArtifactsDir(nodeId), 'reflections', `${date}-his-words.md`);

export interface NightlyDeps extends WordsDeps {
  allTasks: () => Promise<readonly Task[]>;
  send: (node: Task, text: string, title: string) => Promise<boolean>;
}

/** What the node is told of its guidance file, in facts. Pure. */
export function guidanceFacts(nodeId: string, nodeName: string, lines: readonly string[], waiting: number, hisDeleted: readonly string[], leftOut: number): string {
  const left = guidanceRoomLeft(nodeName, lines);
  const cut = quotedLinesCut(lines);
  return [
    `Your team guidance (${guidanceFileOf(nodeId)}), which every session of your team reads when it starts: ${lines.length} line${lines.length === 1 ? '' : 's'}.`,
    `- Room: ${GUIDANCE_TEXT_ROOM} characters in all, ${left >= 0 ? `${left} still free` : `${-left} too many now, so the last lines reach no session`}. Lines quoting him have ${GUIDANCE_QUOTED_ROOM} of their own${cut.length ? `; line ${cut.join(', ')} no longer fit${cut.length === 1 ? 's' : ''} there and reach${cut.length === 1 ? 'es' : ''} no session` : ''}.`,
    ...(waiting ? [`- ${waiting} older lesson${waiting === 1 ? ' waits' : 's wait'} under "New lessons" in ${waitingFileOf(nodeId)}: give each its place in the guidance, then take it out there (Walnut writes that file no more, whatever its head says; leave its other parts).`] : []),
    ...(leftOut ? [`- ${leftOut} line${leftOut === 1 ? '' : 's'} left the guidance since you were last told, kept word for word in ${leftOutFileOf(nodeId)}: put back any rule still needed.`] : []),
    ...(hisDeleted.length ? ['- The user deleted these himself, so never write them again:', ...hisDeleted.map((l) => `  - ${l}`)] : []),
  ].join('\n');
}

const agoText = (at: string | undefined, nowMs: number): string => {
  const h = at ? Math.floor((nowMs - Date.parse(at)) / 3600_000) : NaN;
  return Number.isNaN(h) ? '' : h < 24 ? `, ${h}h ago` : `, ${Math.floor(h / 24)}d ago`;
};
/** The questions no note named yet: a list said again whole each night is read past. */
const askingText = (nodeId: string, asking: readonly Asking[], before: number, nowMs: number): string[] => [
  `Then go through every question below: they wait on him now, on a card or as a task's own question, and are new since your last note${before ? ` (${before} more you were told of before still wait)` : ''}. Nobody else checks them, and each one that should not be there costs him a read. Per question: is it his to decide, asked nowhere else, still true, and can he answer it at a glance? One that is right needs nothing. One that is not, put right now: on your own card yourself (thread_update: other words, or closed with why; asked in another place too, its ask_owner names the task that asks it), a task's by telling that task what is wrong with it (task_send).`,
  ...asking.map((a) => `  - ${a.id === nodeId ? 'Your own' : a.title} (${a.id}${a.card ? `, card ${a.card}` : ''}${agoText(a.at, nowMs)}): ${a.ask}`),
];

/** The note. Pure. */
export function nightlyText(p: { nodeId: string; words: readonly TaskWords[]; unread: ReadonlyArray<{ id: string; title: string }>; asking: readonly Asking[]; askingBefore: number; nowMs: number; file: string; guidance: string; pains: string }): string {
  const team = p.words.filter((w) => !w.own);
  const n = team.reduce((s, w) => s + w.messages.length, 0);
  const unread = p.unread.length ? [`Not in it, for its record could not be read: ${p.unread.map((t) => `${t.title} (${t.id})`).join(', ')}. The next note tries again.`] : [];
  const asks = p.asking.length ? askingText(p.nodeId, p.asking, p.askingBefore, p.nowMs) : [];
  return [
    ...(n ? [
      `What the user ("he" below) wrote to your team since the last note, every message in his own words (${n} in ${team.length} task${team.length === 1 ? '' : 's'}): ${p.file} (on the machine Walnut runs on; from another host read it there with host_exec, host "__local__", and leave no copy)`,
      ...unread,
      '',
      'Read all of it now and reflect on it yourself, so that no mistake has to be pointed out by him twice. Nobody judged these messages and no session was told anything: only you know what each task was asked, so only you can tell a mistake from a change of mind.',
      '',
      '- Before you call something a mistake, read what the session did there (task_history), or ask it. A guess about a session is worth less than nothing.',
      '- Still wrong now: tell that task what was wrong and the right way (task_send). He said it to the session already, so one that took it up needs nothing from you.',
      '- A lesson another task could need: write it in your guidance (routine upkeep: do it yourself), one general line starting "- ". Sharpen the line that is nearly it before you add one. When he had to repeat something the guidance already says, the line failed: change it, or hand the fix to the task that owns that part of the product.',
      '- Only he may shorten a line that quotes him, and a line his newer words overrule goes. A yes he gave once is no lesson: never write a line that lets a session take a step his rules keep with him.',
      '- About you, not your team: your MEMORY.md.',
      `- A complaint, about the product or about how an agent went about it, goes in the pain registry with his words, so its fix is followed up: POST /api/v1/org/nodes/${p.nodeId}/pains (the api op) with { "complaint": { "same_as": "<the pain it repeats, from pains.md beside your guidance when there is one; left out for a new one>", "title", "scope": "all_users" or "only_him", "quote": { "at", "text", "taskId", "images" } as the file shows them, "rootCause", "owner": { "taskId", "title" }, "habit": true when only about how an agent went about it (no test can guard that) } }.`,
      '',
      ...(asks.length ? [...asks, ''] : []),
      'A day with nothing to learn is a good answer: write no lesson then. Nothing here is his yes to a step his rules keep with him, and this needs no message to him.',
      '',
      p.guidance,
    ] : [`The user ("he" below) wrote nothing ${unread.length ? 'that could be read ' : ''}to your team since the last note; ${[p.asking.length ? 'new questions wait on him' : '', p.pains ? 'the pain registry needs you' : ''].filter(Boolean).join(', and ')}.`, ...unread]),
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

/** The local day whose 19:45 passed last. Pure. */
export function eveningOf(nowMs: number): string {
  const d = new Date(nowMs);
  if (d.getHours() * 60 + d.getMinutes() >= NIGHTLY_AT_MIN) return localDate(nowMs);
  return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1, 12).getTime());
}

/** The note of the last evening to one node, once. Answers what it did. */
export async function nightlyNote(node: Task, nodeName: string, nowMs: number, deps: NightlyDeps): Promise<'sent' | 'done' | 'none' | 'failed'> {
  const date = eveningOf(nowMs);
  const recent = recentAt(nowMs);
  const state = await readReflectionState(node.id);
  if (state.nightly && state.nightly >= date) return 'done';
  // First seen by day: its first note comes this evening, not now.
  if (!state.nightly && date !== localDate(nowMs)) {
    await updateReflectionState(node.id, (s) => { s.nightly = date; });
    return 'done';
  }
  const listFrom = state.listFrom ?? new Date(nowMs - FIRST_LOOKBACK_MS).toISOString();
  const lookback = new Date(nowMs - LOOKBACK_MS).toISOString();
  // Read before the evening is marked done: a read that fails is tried again on the next tick.
  const all = await deps.allTasks();
  const { words, unread, asking: askingNow } = await wordsOfTeam(node, all, listFrom > lookback ? listFrom : lookback, deps, nowMs, new Set(Object.keys(state.listed ?? {})));

  const lines = (await readGuidance(node.id)).map((l) => l.text);
  forgetPutBack(state, lines);
  const deleted = hisDeletedOf(state).filter((x) => !x.told).map((x) => x.text);
  const his = new Set([...hisDeletedOf(state).map((x) => olderKey(x.text)), ...(state.userRemoved ?? [])]);
  const gone = linesGone(state.guidanceCopy ?? state.guidanceSeen?.lines ?? [], lines).filter((l) => !his.has(olderKey(l)));
  await keepLeftOut(node.id, gone, date);
  const leftOut = (state.leftOutUntold ?? 0) + gone.length;
  // Marked before the send: one that fails is not sent again this evening, and all it would have said is said the next.
  await updateReflectionState(node.id, (s) => { s.nightly = date; s.listFrom = listFrom; s.guidanceCopy = lines; s.leftOutUntold = leftOut; forgetPutBack(s, lines); });

  const painsNow = await painsNightly(node.id, nowMs).catch(() => '');
  const painsHash = painsNow ? hashOf(painsNow) : '';
  // An unchanged list is not sent again: every note wakes the node's session.
  const pains = painsHash === state.painsNote ? '' : painsNow;
  // What he said to the node alone it read in its chat: that waits for a note that goes out anyway.
  const team = words.some((w) => !w.own);
  const open = askingNow.map((a) => ({ ...a, key: hashOf(a.key) }));
  const asking = open.filter((a) => !state.askedTold?.[a.key]);
  if (!team && !pains && !asking.length) return 'none';
  const file = wordsFileOf(node.id, date);
  if (team) {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, renderWords(nodeName, new Date(nowMs).toISOString(), words));
  }
  const guidance = guidanceFacts(node.id, nodeName, lines, (await readWaitingKept(node.id).catch(() => [])).length, deleted, leftOut);
  const ok = await deps.send(node, nightlyText({ nodeId: node.id, words, unread, asking, askingBefore: open.length - asking.length, nowMs, file, guidance, pains }), 'Reflect on your team\'s day').catch((err) => {
    log.task.warn('reflection: the nightly note was not sent', { nodeId: node.id, error: err instanceof Error ? err.message : String(err) });
    return false;
  });
  if (!ok) return 'failed';
  const at = new Date(nowMs).toISOString();
  await updateReflectionState(node.id, (s) => {
    // Kept a while past the last time it was open: a task in a turn shows no question for that moment.
    s.askedTold = { ...recent(s.askedTold), ...Object.fromEntries(open.map((a) => [a.key, at])) };
    if (pains) s.painsNote = painsHash;
    // The guidance and his words are in a note about the team only.
    if (!team) return;
    s.leftOutUntold = Math.max(0, (s.leftOutUntold ?? 0) - leftOut);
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
