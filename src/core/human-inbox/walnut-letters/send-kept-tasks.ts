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
  what: (n: number, service: string) => string;
  sync: (n: number, service: string) => string;
  syncWhat: (n: number, service: string) => string;
  keep: (n: number) => string;
  keepWhat: (n: number, service: string) => string;
  settled: string;
}

const WORDS: ByLang<Words> = {
  en: {
    subject: (n, first, service) => n === 1 ? `Sync "${first}" to ${service}?` : `Sync ${n} tasks to ${service}?`,
    intro: (n, service) => `Walnut keeps ${n === 1 ? 'this task' : `these ${n} tasks`} out of ${service} as private. Only you can send ${n === 1 ? 'it' : 'them'} there:`,
    row: (title, project, hasCopy) => `- **${title}**${project ? ` in ${project}` : ''}${hasCopy ? ', whose older copy there is updated' : ', new there'}`,
    followers: (n, service) => `${n === 1 ? 'One subtask is' : `${n} subtasks are`} local only because of ${n === 1 ? 'its parent' : 'their parents'} above. Each is checked on its own and goes to ${service} too when it passes.`,
    what: (n, service) => `Sync sends the title, description and notes ${n === 1 ? 'it has' : 'they have'} when you press. Whoever can open the project in ${service} can read them, and that cannot be taken back.`,
    sync: (n, service) => n === 1 ? `Sync to ${service}` : `Sync all ${n} to ${service}`,
    syncWhat: (n, service) => `Send ${n === 1 ? 'it' : 'them'} to ${service} now`,
    keep: (n) => n === 1 ? 'Keep local' : 'Keep all local',
    keepWhat: (n, service) => `${n === 1 ? 'It stays' : 'They stay'} in Walnut only, never sent to ${service}`,
    settled: 'None of these tasks is kept local any more',
  },
  zh: {
    subject: (n, first, service) => n === 1 ? `把「${first}」同步到 ${service} 吗？` : `把 ${n} 个任务同步到 ${service} 吗？`,
    intro: (n, service) => `Walnut 把${n === 1 ? '这个任务' : `这 ${n} 个任务`}当成私人的，没有放进 ${service}。只有你本人能把${n === 1 ? '它' : '它们'}发过去：`,
    row: (title, project, hasCopy) => `- **${title}**${project ? `（${project}）` : ''}${hasCopy ? '：更新那边的旧副本' : '：在那边新建'}`,
    followers: (n, service) => `另有 ${n} 个子任务只是跟着上面的任务留在本地。它们会各自再检查一遍，通过的也会同步到 ${service}。`,
    what: (_n, service) => `同步会发出你按下时它们的标题、描述和笔记。能在 ${service} 打开这个项目的人都看得到，发出后收不回来。`,
    sync: (n, service) => n === 1 ? `同步到 ${service}` : `${n} 个都同步到 ${service}`,
    syncWhat: (_n, service) => `现在就发到 ${service}`,
    keep: (n) => n === 1 ? '留在本地' : '都留在本地',
    keepWhat: (_n, service) => `只留在 Walnut，不会发到 ${service}`,
    settled: '这些任务都不再是仅本地的了',
  },
};

export const SEND_KEPT_TASKS = letterKind<SendKeptTasksParams>({
  id: 'send-kept-tasks',
  type: 'action_required',
  callers: ['src/core/private-tasks/ask-to-send.ts'],
  marked: true,
  render: (lang: LetterLang, p) => {
    const w = WORDS[lang];
    const n = p.tasks.length;
    const one = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 120);
    const service = mdText(p.service);
    return {
      subject: w.subject(n, one(p.tasks[0]?.title ?? ''), p.service),
      markdown: [
        w.intro(n, service),
        '',
        ...p.tasks.map((t) => w.row(mdText(one(t.title)), mdText(one(t.project)), t.hasCopy)),
        '',
        ...(p.followers ? [w.followers(p.followers, service), ''] : []),
        w.what(n, service),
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
        if (task?.source === 'local' && task.sync_hold?.letter_id === letter.id) return null;
      }
      return WORDS[ctx.lang].settled;
    },
  },
});
