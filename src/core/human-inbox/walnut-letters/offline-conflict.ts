/**
 * "N changes made while your Mac was away did not merge cleanly": the one letter of a host's
 * offline drain that has a conflict needing the user (offline-merge/letter.ts sends it). Built
 * from the conflict log, so a resend is the same letter. Values from the log (ids, field
 * values, reasons, paths, host keys) go in as given; raw field names stay as given too.
 *
 * The body is capped at LETTER_BODY_MAX bytes in every language (a Han character is 3 bytes):
 * items that do not fit are counted in a "more" line linking the full list.
 */
import path from 'node:path';
import { conflictDir, type ConflictEntry, type ConflictLogFile } from '../../offline-merge/conflict-log.js';
import {
  LETTER_BODY_MAX, conflictEntryLink, conflictNeedsUser, memoryDocName, noteLink, taskLink, toItsSessionAlone,
} from '../../offline-merge/letter-rules.js';
import type { ByLang, LetterLang } from './languages.js';
import { letterKind } from './kind.js';
import { clause } from '../../../utils/format.js';
import { CLOUD_BOX_HOST_ALIAS } from '../../hosts/cloud-box-host.js';

export interface ConflictLetter {
  subject: string;
  markdown: string;
  taskRefs: string[];
  /** Every link the body holds, for tests and the log line. */
  links: string[];
  /** Entries that need the user, the ones the body lists (the cap may cut it short), and those settled by their own rule (in the log only). */
  needed: number;
  listed: number;
  settled: number;
}

const VALUE_PREVIEW = 160;
const SESSION_REASON_MAX = 1000;

interface Words {
  subject: (n: number) => string;
  companion: string;
  host: (key: string) => string;
  head: (who: string) => string;
  /** A letter that only says what waits: nothing was changed or dropped. */
  waitingOnly: { subject: (n: number) => string; head: string };
  /** A letter that only says a start ran before every machine was read. */
  startedOnly: { subject: (n: number) => string; head: string };
  /** The companion's own machine, where a host key names it. */
  companionMachine: string;
  settledLine: (n: number, all: string) => string;
  moreLine: (n: number, all: string) => string;
  line: (target: string, item: string, entryLink: string) => string;
  target: {
    task: (id: string, link: string) => string;
    board: (id: string, link: string) => string;
    note: (path: string, link: string) => string;
    chat: string;
    letter: string;
    change: string;
  };
  none: string;
  empty: string;
  /** Walnut's words for a task field (others stay as given); `undefined` is any change. */
  fields: { 'project+group_id': string; human_note: string; change: string };
  /** A note change lettered after the host had freed its text (offline-handover.ts noteBodies). */
  lost: string;
  attached: string;
  /** A sentence ending: after a value inserted as given. */
  stop: string;
  /** Who made a change, when no person or session did: a plugin's job on the host (journal-actor.ts). */
  byJob: (plugin: string, job: string) => string;
  item: {
    taskField: (field: string, keptReplica: boolean, mac: string, away: string) => string;
    taskDeleted: (field: string, away: string) => string;
    refused: (reason: string) => string;
    givenUp: (reason: string) => string;
    waiting: (reason: string) => string;
    startedUnread: (machines: string, own: boolean) => string;
    secondSession: (task: string, link: string, host?: string) => string;
    actorDropped: (reason?: string) => string;
    parentRefused: (reason: string) => string;
    createCollision: (reason: string) => string;
    board: (reason: string) => string;
    memory: (conflict: boolean) => string;
    conversation: (keptReplica: boolean, mac: string, away: string) => string;
  };
  note: {
    copy: (path: string, link: string) => string;
    conflict: string;
    tooLarge: string;
    macDeleted: string;
    createExists: string;
    createBoth: string;
    deleteKept: string;
    restored: string;
    moveNotMade: (reason?: string) => string;
    attachmentKept: (copy?: { path: string; link: string }) => string;
    /** A change to a note locked on the Mac (offline-merge/notes.ts): the file its away text is in, null for a delete. */
    locked: (logFile: string | null) => string;
  };
}

const WORDS: ByLang<Words> = {
  en: {
    subject: (n) => `${n} change${n === 1 ? '' : 's'} made while your Mac was away did not merge cleanly`,
    companion: 'your cloud companion',
    host: (key) => `host ${key}`,
    head: (who) => `While your Mac was away, ${who} saved changes. When they were applied, these needed a choice. Each item says what was kept; the other side is kept in full in the linked entry.\n\n`,
    waitingOnly: {
      subject: (n) => `${n === 1 ? 'A session' : `${n} sessions`} started while your Mac was away ${n === 1 ? 'waits for its task' : 'wait for their tasks'}`,
      head: 'Nothing was ended or lost. Your Mac takes over what is listed here by itself once what it waits for arrives.\n\n',
    },
    startedOnly: {
      subject: (n) => `${n === 1 ? 'A task' : `${n} tasks`} started before every machine was read`,
      head: 'A start asked while your Mac was away waits until your Mac has read what ran on your other machines meanwhile, at most 30 minutes. That time ran out.\n\n',
    },
    companionMachine: 'the cloud companion\'s machine',
    settledLine: (n, all) => {
      const one = n === 1;
      return `\n${n} other change${one ? '' : 's'} to task settings (a phase, a priority, a date, a place, a link) ${one ? 'was' : 'were'} settled automatically: the newer change was kept (on a tie, the Mac's). ${one ? 'It needs' : 'They need'} nothing from you and ${one ? 'is' : 'are'} in [the full list](${all}).\n`;
    },
    moreLine: (n, all) => `\n${n} more are in [the full list](${all}).\n`,
    line: (target, item, entryLink) => `- ${target}: ${item} [Full entry](${entryLink})\n`,
    target: {
      task: (id, link) => `[task ${id}](${link})`,
      board: (id, link) => `[Board of ${id}](${link})`,
      note: (p, link) => `[note ${p}](${link})`,
      chat: 'a chat',
      letter: 'a letter to you',
      change: 'a change',
    },
    none: '(none)',
    empty: '(empty)',
    fields: { 'project+group_id': 'project and folder', human_note: 'the note of its session', change: 'change' },
    lost: ' Its text was no longer on the host, so it could not be attached.',
    attached: ' The change is attached.',
    stop: '.',
    byJob: (plugin, job) => ` It was made by the ${plugin} plugin's job ${job}.`,
    item: {
      taskField: (f, r, mac, away) => `${f}: kept ${r ? 'the change made while away' : 'the Mac\'s value'}. Mac: "${mac}"; while away: "${away}".`,
      taskDeleted: (f, away) => `the task was deleted on the Mac; a change made while away was dropped (${f}: "${away}").`,
      refused: (reason) => `the Mac refused a change made while away: ${clause(reason)}.`,
      givenUp: (reason) => `could not apply: ${clause(reason)}.`,
      waiting: (reason) => `waits, nothing of it is lost: ${clause(reason)}.`,
      startedUnread: (machines, own) => `your Mac started it, though what ran on ${machines} could not be read. If it was started there too, ${own ? 'both sessions are kept' : 'that second session is ended'} once it can be read, and a letter tells you so.`,
      secondSession: (task, link, host) => `it was started twice: on your Mac, and on ${host ?? 'the cloud companion\'s machine'} while your Mac was away. Both sessions are kept. The second one is on a task of its own, [${task}](${link}). Keep the one you want and complete the other.`,
      actorDropped: (reason) => `a change from a device that is no longer paired was not applied${reason ? ` (${reason})` : ''}.`,
      parentRefused: (reason) => `the parent link was not applied: ${clause(reason)}.`,
      createCollision: (reason) => `a task created while away got a new id (${reason}).`,
      board: (reason) => `a Board edit conflicted; the Mac's page was kept: ${clause(reason)}.`,
      memory: (c) => `${c ? 'both sides changed the same lines; the newer change is in the document' : 'it could not be merged line by line; the newer version is the document'}, the other version is in the full entry.`,
      conversation: (r, mac, away) => `both sides renamed it; kept ${r ? 'the name given while away' : 'the Mac\'s name'}. Mac: "${mac}"; while away: "${away}".`,
    },
    note: {
      copy: (p, link) => ` The other version is the note [${p}](${link}).`,
      conflict: 'both sides changed the same lines; the newer change is in the note.',
      tooLarge: 'the note was too large to merge line by line; the newer version is the note.',
      macDeleted: 'the note was deleted on the Mac, so the change made while away was kept as a copy.',
      createExists: 'a note made while away has the path of a note on the Mac; the Mac\'s note stays.',
      createBoth: 'two notes were made at this path while away; the newer one is the note.',
      deleteKept: 'the note was deleted while away but edited since; it was kept.',
      restored: 'the note was deleted while away and also edited; the edit won and the note is back.',
      moveNotMade: (reason) => `a move or rename made while away was not made: ${reason ?? 'the note stays where it is'}.`,
      attachmentKept: (c) => `a different picture or file is at this path on the Mac, so it stays; the one saved while away is${c ? ` [${c.path}](${c.link})` : ' beside it'}.`,
      locked: (f) => (f
        ? `the note is locked on the Mac, so the change made while away was not applied. The text typed on the other device is kept as plain text in this Mac's conflict log, \`${f}\` (the "replica" field of this item's entry). Press Show on the note and add what you want of it there.`
        : 'the note is locked on the Mac, so the delete made while away was not applied: only its owner deletes it, on the Mac.'),
    },
  },
  zh: {
    subject: (n) => `你的 Mac 离线期间所做的 ${n} 处改动未能顺利合并`,
    companion: '你的云端伴侣上',
    host: (key) => `主机 ${key} 上`,
    head: (where) => `你的 Mac 离线期间，有一些改动保存在${where}。应用这些改动时，下面几项需要取舍。每一项都写明了保留的是哪一边；另一边的内容完整保存在所链接的记录里。\n\n`,
    waitingOnly: {
      subject: (n) => `你的 Mac 离线期间启动的 ${n} 个会话正在等它的任务`,
      head: '没有任何会话被结束，也没有丢失任何内容。等的东西一到，你的 Mac 会自动接手下面列出的会话。\n\n',
    },
    startedOnly: {
      subject: (n) => `${n} 个任务在读完所有机器之前就启动了`,
      head: '你的 Mac 离线期间请求的启动，会先等 Mac 读完其他机器上这段时间运行过什么，最多等 30 分钟。这次等待已经到时。\n\n',
    },
    companionMachine: '云端伴侣所在的机器',
    settledLine: (n, all) => `\n另有 ${n} 处任务设置的改动（阶段、优先级、日期、位置、链接）已自动处理：保留了较新的改动（时间相同时保留 Mac 上的）。这些不需要你处理，都在[完整列表](${all})里。\n`,
    moreLine: (n, all) => `\n还有 ${n} 项在[完整列表](${all})里。\n`,
    line: (target, item, entryLink) => `- ${target}：${item} [完整记录](${entryLink})\n`,
    target: {
      task: (id, link) => `[任务 ${id}](${link})`,
      board: (id, link) => `[${id} 的 Board](${link})`,
      note: (p, link) => `[笔记 ${p}](${link})`,
      chat: '一个对话',
      letter: '一封给你的信',
      change: '一处改动',
    },
    none: '（无）',
    empty: '（空）',
    fields: { 'project+group_id': '项目和文件夹', human_note: '会话的笔记', change: '改动' },
    lost: '它的内容已不在该主机上，所以没能附上。',
    attached: '改动已附上。',
    stop: '。',
    byJob: (plugin, job) => `这处改动来自 ${plugin} 插件的后台作业 ${job}。`,
    item: {
      taskField: (f, r, mac, away) => `${f}：保留了${r ? '离线期间的改动' : ' Mac 上的值'}。Mac 上：“${mac}”；离线期间：“${away}”。`,
      taskDeleted: (f, away) => `这个任务已在 Mac 上删除，离线期间的一处改动被丢弃（${f}：“${away}”）。`,
      refused: (reason) => `Mac 拒绝了离线期间的一处改动：${reason}。`,
      givenUp: (reason) => `无法应用：${reason}。`,
      waiting: (reason) => `正在等待，内容都还在：${reason}。`,
      startedUnread: (machines, own) => `Mac 已经启动了它，但没能读到 ${machines} 上运行过什么。如果那边也启动过，等读到以后，${own ? '两个会话都会留着' : '那个多出来的会话会被结束'}，并会有一封信告诉你。`,
      secondSession: (task, link, host) => `它被启动了两次：一次在 Mac 上，一次是 Mac 不在时在${host ?? '云端那台机器'}上。两个会话都留着，第二个放在单独的任务里：[${task}](${link})。留下你要的那个，把另一个完成即可。`,
      actorDropped: (reason) => `一台已不再配对的设备所做的改动没有应用${reason ? `（${reason}）` : ''}。`,
      parentRefused: (reason) => `父任务链接没有应用：${reason}。`,
      createCollision: (reason) => `离线期间新建的一个任务换了新 id（${reason}）。`,
      board: (reason) => `一处 Board 编辑有冲突，保留了 Mac 上的页面：${reason}。`,
      memory: (c) => `${c ? '两边改了同样的几行，文档里是较新的改动' : '无法逐行合并，文档里是较新的版本'}；另一个版本在完整记录里。`,
      conversation: (r, mac, away) => `两边都给它改了名，保留了${r ? '离线期间起的名字' : ' Mac 上的名字'}。Mac 上：“${mac}”；离线期间：“${away}”。`,
    },
    note: {
      copy: (p, link) => `另一个版本是笔记 [${p}](${link})。`,
      conflict: '两边改了同样的几行，笔记里是较新的改动。',
      tooLarge: '这条笔记太大，无法逐行合并，笔记里是较新的版本。',
      macDeleted: '这条笔记已在 Mac 上删除，所以离线期间的改动另存为一份副本。',
      createExists: '离线期间新建的笔记和 Mac 上的一条笔记路径相同，Mac 上的笔记保留不动。',
      createBoth: '离线期间在这个路径新建了两条笔记，较新的那条就是现在的笔记。',
      deleteKept: '这条笔记在离线期间被删除，但之后又被编辑过，所以保留了下来。',
      restored: '这条笔记在离线期间被删除，同时又被编辑过；编辑优先，笔记已恢复。',
      moveNotMade: (reason) => `离线期间的一次移动或改名没有执行：${reason ?? '笔记留在原处'}。`,
      attachmentKept: (c) => `Mac 上这个路径已有另一张图片或另一个文件，所以保留它；离线期间保存的那份${c ? `是 [${c.path}](${c.link})` : '在它旁边'}。`,
      locked: (f) => (f
        ? `这条笔记在 Mac 上已上锁，所以离线期间的改动没有应用。在另一台设备上输入的文字以明文保存在这台 Mac 的冲突日志里：\`${f}\`（这一项完整记录中的 "replica" 字段）。请在这条笔记上按 Show，把需要的内容加进去。`
        : '这条笔记在 Mac 上已上锁，所以离线期间的删除没有执行：只有它的主人能在 Mac 上删除它。'),
    },
  },
};

function preview(w: Words, v: unknown, max = VALUE_PREVIEW): string {
  let s = typeof v === 'string' ? v : v === undefined ? w.none : JSON.stringify(v);
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) s = w.empty;
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

function fieldName(w: Words, f: string | undefined): string {
  return f === 'project+group_id' || f === 'human_note' ? w.fields[f] : f ?? w.fields.change;
}

/** Why an item is as it is: in full for a session's own record, whose words say where its process and its work are. */
function reasonOf(w: Words, e: ConflictEntry): string {
  return preview(w, e.reason, e.recordKind === 'session' ? SESSION_REASON_MAX : VALUE_PREVIEW);
}

function itemLine(w: Words, e: ConflictEntry, drainId: string): string {
  const p = (v: unknown): string => preview(w, v);
  const i = w.item;
  switch (e.kind) {
    case 'task-field': return i.taskField(fieldName(w, e.field), e.kept === 'replica', p(e.mac), p(e.replica));
    case 'task-deleted': return i.taskDeleted(fieldName(w, e.field), p(e.replica));
    case 'waiting': return i.waiting(reasonOf(w, e));
    case 'second-session': return i.secondSession(String(e.replica ?? ''), taskLink(String(e.replica ?? '')), typeof e.field === 'string' ? e.field : undefined);
    case 'started-unread': return i.startedUnread(String(e.field ?? '').replace(CLOUD_BOX_HOST_ALIAS, () => w.companionMachine), e.recordKind === 'start');
    case 'refused': return `${i.refused(reasonOf(w, e))}${e.bodiesLost ? w.lost : ''}`;
    case 'given-up': return `${i.givenUp(reasonOf(w, e))}${e.bodiesLost ? w.lost : w.attached}`;
    case 'actor-dropped': return i.actorDropped(e.reason ? p(e.reason) : undefined);
    case 'parent-refused': return i.parentRefused(p(e.reason));
    case 'create-collision': return i.createCollision(p(e.reason));
    case 'board': return i.board(p(e.reason));
    case 'note': return noteLine(w, e, drainId);
    case 'memory': return i.memory(e.why === 'conflict');
    case 'conversation': return i.conversation(e.kept === 'replica', p(e.mac), p(e.replica));
  }
}

/** The file a drain's entries are kept in on this Mac (conflict-log.ts writes `<drain>.ndjson` there). */
function logFileOf(drainId: string): string {
  return path.join(conflictDir(), `${drainId}.ndjson`);
}

function noteLine(w: Words, e: ConflictEntry, drainId: string): string {
  const n = w.note;
  const copy = e.copyPath ? n.copy(e.copyPath, noteLink(e.copyPath)) : '';
  switch (e.why) {
    case 'conflict': return `${n.conflict}${copy}`;
    case 'over-budget': case 'deadline': return `${n.tooLarge}${copy}`;
    case 'mac-deleted': return `${n.macDeleted}${copy}`;
    case 'create-exists': return `${n.createExists}${copy}`;
    case 'create-both': return `${n.createBoth}${copy}`;
    case 'delete-kept': return n.deleteKept;
    case 'restored': return n.restored;
    case 'move-kept': case 'move-taken': return n.moveNotMade(e.reason);
    case 'attachment-kept': return n.attachmentKept(e.copyPath ? { path: e.copyPath, link: noteLink(e.copyPath) } : undefined);
    case 'locked': return n.locked(typeof e.replica === 'string' ? logFileOf(drainId) : null);
    default: return `${preview(w, e.reason)}${w.stop}${copy}`;
  }
}

/** A plugin job that made the change, named after the item (a session's or a person's change names no one). */
function byLine(w: Words, e: ConflictEntry): string {
  const a = (e.actor ?? (e.record as { actor?: unknown } | undefined)?.actor) as { kind?: unknown; plugin?: unknown; job?: unknown } | undefined;
  if (a?.kind !== 'plugin-job' || typeof a.plugin !== 'string' || typeof a.job !== 'string') return '';
  return w.byJob(a.plugin, a.job);
}

function targetOf(w: Words, e: ConflictEntry): string {
  const t = w.target;
  if (e.taskId) return t.task(e.taskId, taskLink(e.taskId));
  if (e.boardTaskId) return t.board(e.boardTaskId, taskLink(e.boardTaskId));
  if (e.notePath) return t.note(e.notePath, noteLink(e.notePath));
  return memoryDocName(e) ?? (e.recordKind === 'conversation-edit' ? t.chat : e.recordKind === 'letter' ? t.letter : t.change);
}

/** The letter for a log in `lang`, or null when the log holds nothing that needs the user. */
export function conflictLetterIn(lang: LetterLang, file: ConflictLogFile): ConflictLetter | null {
  const w = WORDS[lang];
  // The index in the log, for the entry links: settled entries stay in the log, unlisted.
  const needed = file.entries.flatMap((e, i) => (conflictNeedsUser(e) ? [i] : []));
  if (needed.length === 0) return null;
  const n = needed.length;
  // What goes back to the session that made it (a refusal, a held close not checked) is neither the user's nor "settled".
  const settled = file.entries.filter((e) => !conflictNeedsUser(e) && !toItsSessionAlone(e)).length;
  const who = file.hostKey === 'companion' ? w.companion : w.host(file.hostKey);
  const all = `/api/v1/offline-conflicts/${encodeURIComponent(file.drainId)}`;
  const links: string[] = [];
  const taskRefs: string[] = [];
  const settledLine = settled > 0 ? w.settledLine(settled, all) : '';
  // Room for the tail: the settled line and the longest "more" line it may need.
  const budget = LETTER_BODY_MAX - Buffer.byteLength(settledLine) - Buffer.byteLength(w.moreLine(n, all));
  const every = (kind: ConflictEntry['kind']): boolean => needed.every((i) => file.entries[i].kind === kind);
  const only = every('waiting') ? w.waitingOnly : every('started-unread') ? w.startedOnly : null;
  let body = only ? only.head : w.head(who);
  let shown = 0;
  for (const i of needed) {
    const e = file.entries[i];
    const entryLink = conflictEntryLink(file.drainId, i);
    const line = w.line(targetOf(w, e), `${itemLine(w, e, file.drainId)}${byLine(w, e)}`, entryLink);
    if (Buffer.byteLength(body) + Buffer.byteLength(line) > budget) break;
    body += line;
    links.push(entryLink);
    if (e.taskId) { links.push(taskLink(e.taskId)); if (!taskRefs.includes(e.taskId)) taskRefs.push(e.taskId); }
    if (e.kind === 'second-session' && typeof e.replica === 'string' && !taskRefs.includes(e.replica)) taskRefs.push(e.replica);
    shown++;
  }
  if (shown < n) body += w.moreLine(n - shown, all);
  body += settledLine;
  if (shown < n || settled > 0) links.push(all);
  return { subject: only ? only.subject(n) : w.subject(n), markdown: body, taskRefs, links, needed: n, listed: shown, settled };
}

const SAMPLE_BASE = { v: 2 as const, home: '/tmp/walnut-sample', startedAt: '2026-11-02T00:00:00.000Z' };

export const OFFLINE_CONFLICT = letterKind<ConflictLogFile>({
  id: 'offline-conflict',
  type: 'review',
  callers: ['src/core/offline-merge/letter.ts'],
  marked: false,
  // A log with nothing that needs the user sends no letter; render then gives just the subject.
  render: (lang, file) => {
    const letter = conflictLetterIn(lang, file);
    return { subject: letter?.subject ?? WORDS[lang].subject(0), markdown: letter?.markdown ?? '' };
  },
  samples: [
    {
      ...SAMPLE_BASE, drainId: 'd-sample-1', hostKey: 'companion',
      entries: [
        { kind: 'task-field', seq: 1, recordKind: 'task-patch', taskId: 't-1', field: 'title', mac: 'Mac title', replica: 'Away title', kept: 'mac' },
        { kind: 'task-field', seq: 2, recordKind: 'task-patch', taskId: 't-1', field: 'priority', mac: 'high', replica: 'low', kept: 'replica' },
        { kind: 'note', seq: 3, recordKind: 'note', notePath: 'Acme/plan.md', why: 'conflict', copyPath: 'Acme/plan (conflict).md' },
        { kind: 'memory', seq: 4, recordKind: 'memory', field: 'MEMORY.md', why: 'conflict' },
      ],
    },
    {
      ...SAMPLE_BASE, drainId: 'd-sample-3', hostKey: 'companion',
      entries: [{ kind: 'started-unread', seq: 0, recordKind: 'start-asked', taskId: 't-5', field: '__cloudbox__' }, { kind: 'second-session', seq: 1, recordKind: 'session', taskId: 't-5', replica: 't-6' }],
    },
    {
      ...SAMPLE_BASE, drainId: 'd-sample-2', hostKey: 'dev-box',
      entries: [
        { kind: 'given-up', seq: 1, recordKind: 'op', taskId: 't-2', reason: 'write timed out' },
        { kind: 'board', seq: 2, recordKind: 'board', boardTaskId: 't-3', reason: 'edit did not match' },
        { kind: 'waiting', seq: 5, recordKind: 'session', taskId: 't-4', reason: 'its task has not reached the Mac' },
        { kind: 'conversation', seq: 3, recordKind: 'conversation-edit', kept: 'replica', mac: 'Old name', replica: 'New name' },
        { kind: 'note', seq: 4, recordKind: 'note', notePath: 'Garden/seed-list.md', why: 'locked', kept: 'mac', replica: 'A line typed away.' },
      ],
    },
  ],
  matter: { none: 'one report per drain of one host, built from its conflict log: a resend is the same letter by its op key' },
  stillNeeded: { none: 'a report of a merge that already happened: every item says what was kept, nothing waits on the user\'s answer' },
});
