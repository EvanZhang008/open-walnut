/**
 * "Sync these tasks to <service>?": a task asks the user to send out tasks Walnut keeps local as
 * private (private-tasks/ask-to-send.ts). Sending is the person's own press, so Walnut writes the
 * whole letter: what is listed and what the button says are the tasks the press sends, never an
 * agent's wording of them. The action ids are the kept-local letter's (sync-gate.ts LETTER_ACTIONS).
 *
 * No longer needed: none of its tasks is kept local any more.
 */
import type { ByLang, LetterLang } from './languages.js';
import { letterKind } from './kind.js';
import { mdText } from './host-exec-ask.js';

export interface SendKeptTasksParams {
  service: string;
  tasks: Array<{ title: string; project: string; hasCopy: boolean }>;
  /** Subtasks kept only because one of these is: they are judged on their own once it goes. */
  followers: number;
}

export const SEND_KEPT_ACTIONS = { sync: 'sync', keep: 'keep-local' } as const;

interface Words {
  subject: (n: number, first: string, service: string) => string;
  intro: (n: number, service: string) => string;
  row: (title: string, project: string, hasCopy: boolean) => string;
  followers: (n: number, service: string) => string;
  changed: (n: number) => string;
  sync: (n: number, service: string) => string;
  syncWhat: (n: number, service: string) => string;
  keep: (n: number) => string;
  keepWhat: (n: number, service: string) => string;
  settled: string;
  notSent: (n: number, service: string) => string;
  why: Record<NotSentWhy, string>;
}

/** Why a listed task stayed local after the press. */
export type NotSentWhy = 'moved' | 'decided' | 'check' | 'waits' | 'refused';

const WORDS: ByLang<Words> = {
  en: {
    subject: (n, first, service) => n === 1 ? `Sync "${first}" to ${service}?` : `Sync ${n} tasks to ${service}?`,
    intro: (n, service) => `Walnut keeps ${n === 1 ? 'this task' : `these ${n} tasks`} out of ${service} as private. If you sync ${n === 1 ? 'it' : 'them'}, whoever can open the project in ${service} can read the title, description and notes, and that cannot be taken back.`,
    row: (title, project, hasCopy) => `- **${title}**${project ? ` in ${project}` : ''}${hasCopy ? ': updates its old copy' : ': a new item there'}`,
    followers: (n, service) => n === 1
      ? `One subtask is local only because its parent is in this list. It is checked on its own and goes to ${service} too if it passes.`
      : `${n} subtasks are local only because their parents are in this list. Each is checked on its own and goes to ${service} too if it passes.`,
    changed: (n) => `If ${n === 1 ? 'its' : 'a task\'s'} text changes before you press, the new text is checked before it goes.`,
    sync: (n, service) => n === 1 ? `Sync to ${service}` : `Sync all ${n} to ${service}`,
    syncWhat: (n, service) => `Send ${n === 1 ? 'it' : 'them'} to ${service} now`,
    keep: (n) => n === 1 ? 'Keep local' : 'Keep all local',
    keepWhat: (n, service) => `${n === 1 ? 'It stays' : 'They stay'} in Walnut only, never sent to ${service}`,
    settled: 'None of these tasks is kept local any more',
    notSent: (n, service) => `${n === 1 ? 'One task' : `${n} tasks`} did not go to ${service}:`,
    why: {
      moved: 'it is in another project now', decided: 'its mark was set again since this letter',
      check: 'its text changed since this letter, and the new text did not pass the check', refused: 'the service takes no such text',
      waits: 'its text changed since this letter and could not be checked yet; it goes once it passes the check',
    },
  },
  zh: {
    subject: (n, first, service) => n === 1 ? `把「${first}」同步到 ${service} 吗？` : `把 ${n} 个任务同步到 ${service} 吗？`,
    intro: (n, service) => `Walnut 把${n === 1 ? '这个任务' : `这 ${n} 个任务`}当成私人的，没有放进 ${service}。同步以后，能在 ${service} 打开这个项目的人都看得到标题、描述和笔记，收不回来。`,
    row: (title, project, hasCopy) => `- **${title}**${project ? `（${project}）` : ''}${hasCopy ? '：更新旧副本' : '：新建'}`,
    followers: (n, service) => `另有 ${n} 个子任务，只因为父任务在这个名单里才留在本地。每个都会单独检查，通过的也会同步到 ${service}。`,
    changed: () => '你按下之前，如果哪个任务的内容变了，新内容会先检查再发。',
    sync: (n, service) => n === 1 ? `同步到 ${service}` : `${n} 个都同步到 ${service}`,
    syncWhat: (_n, service) => `现在就发到 ${service}`,
    keep: (n) => n === 1 ? '留在本地' : '都留在本地',
    keepWhat: (_n, service) => `只留在 Walnut，不会发到 ${service}`,
    settled: '这些任务都不再是仅本地的了',
    notSent: (n, service) => `有 ${n} 个任务没有同步到 ${service}：`,
    why: {
      moved: '它现在在另一个项目里', decided: '发信之后，它的本地标记又被重新设过',
      check: '发信之后内容变了，新内容没有通过检查', refused: '那边不接受这样的文字',
      waits: '发信之后内容变了，暂时没能检查；通过检查后会自己同步过去',
    },
  },
};

/** One line, cut with an ellipsis where it is long. */
function shortTitle(s: string): string {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > 120 ? `${line.slice(0, 119).trimEnd()}…` : line;
}

/** The line in the letter's thread about the listed tasks its press did not send. */
export function notSentText(lang: LetterLang, service: string, rows: ReadonlyArray<{ title: string; why: NotSentWhy; detail?: string }>): string {
  const w = WORDS[lang];
  return [w.notSent(rows.length, service), ...rows.map((r) => `- ${shortTitle(r.title)}: ${w.why[r.why]}${r.detail ? ` (${r.detail})` : ''}`)].join('\n');
}

export const SEND_KEPT_TASKS = letterKind<SendKeptTasksParams>({
  id: 'send-kept-tasks',
  type: 'action_required',
  callers: ['src/core/private-tasks/ask-to-send.ts'],
  marked: true,
  personOnly: true,
  render: (lang: LetterLang, p) => {
    const w = WORDS[lang];
    const n = p.tasks.length;
    const one = (s: string) => shortTitle(s);
    const service = mdText(p.service);
    return {
      subject: w.subject(n, one(p.tasks[0]?.title ?? ''), p.service),
      markdown: [
        w.intro(n, service),
        '',
        ...p.tasks.map((t) => w.row(mdText(one(t.title)), mdText(one(t.project)), t.hasCopy)),
        '',
        ...(p.followers ? [w.followers(p.followers, service), ''] : []),
        w.changed(n),
      ].join('\n'),
      actions: [
        { id: SEND_KEPT_ACTIONS.sync, label: w.sync(n, p.service), description: w.syncWhat(n, p.service) },
        { id: SEND_KEPT_ACTIONS.keep, label: w.keep(n), description: w.keepWhat(n, p.service) },
      ],
    };
  },
  samples: [
    { service: 'Team Tracker', tasks: [{ title: 'Order the garden tiles', project: 'Garden', hasCopy: true }], followers: 0 },
    { service: 'Team Tracker', tasks: [{ title: 'Order the garden tiles', project: 'Garden', hasCopy: true }, { title: 'Paint the shed', project: 'Garden', hasCopy: false }], followers: 3 },
  ],
  matter: { none: 'a press sends exactly the tasks this letter lists, so it never joins another' },
  stillNeeded: {
    check: async (letter, ctx) => {
      for (const id of letter.taskRefs ?? []) {
        const task = await ctx.task(id);
        if (task?.source === 'local' && task.sync_hold?.asked_send?.letter === letter.id) return null;
      }
      return WORDS[ctx.lang].settled;
    },
  },
});
