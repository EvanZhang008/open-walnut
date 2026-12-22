/**
 * "Every session on this Mac that stopped, stopped on one error": several sessions of one machine
 * stand on the same error (sessions/machine-stop.ts), so no session may be able to write to the user
 * about it. One letter per fault, marked `machine-stopped:<open>`, archived once turns end cleanly again.
 */
import type { ByLang } from './languages.js';
import { heldByAlert } from './alert-held.js';
import { letterKind } from './kind.js';
import { pointInTime } from '../../time-words.js';
import { isOwnMachineHost, thisMachine } from '../../own-machine.js';

export interface MachineStoppedParams {
  /** The machine's host key (`__local__` for the server's own). */
  host: string;
  /** When the first of them stopped (epoch ms), shown in this server's local time. */
  since: number;
  sessions: number;
  cause: 'cli_outdated' | 'endpoint' | 'error';
  error: string;
  /** cli_outdated: the version the model needs, and the one that was refused. */
  needs?: string;
  has?: string;
  /** The task that works on it, and where it runs. */
  fix?: { taskId: string; host: string; model?: string };
  /** Requests between tasks that no working session could take. */
  requests?: number;
}

interface Words {
  machine: (host: string) => string;
  why: Record<MachineStoppedParams['cause'], string>;
  subject: (machine: string, n: number, why: string) => string;
  what: (machine: string, n: number, when: string) => string;
  update: (machine: string, needs: string, has?: string) => string;
  endpoint: (machine: string) => string;
  look: (machine: string) => string;
  fixed: (link: string, at: string, model?: string) => string;
  nobody: string;
  requests: (n: number) => string;
  error: string;
  over: string;
}

/** A machine inside a Chinese sentence: a space beside its Latin letters only. */
const spaced = (m: string): string => `${/^[\x20-\x7e]/.test(m) ? ' ' : ''}${m}${/[\x20-\x7e]$/.test(m) ? ' ' : ''}`;

const WORDS: ByLang<Words> = {
  en: {
    machine: (h) => isOwnMachineHost(h) ? thisMachine() : h,
    why: { cli_outdated: 'Claude Code is too old', endpoint: 'the model cannot be reached', error: 'the same error' },
    subject: (m, n, why) => `${n} ${n === 1 ? 'session' : 'sessions'} on ${m} stopped: ${why}`,
    what: (m, n, when) => `${n === 1 ? 'A session' : `At least ${n} sessions`} on **${m}** stopped on the same error. The first stopped at ${when}. None of them can answer until it is fixed.`,
    update: (m, needs, has) => `**What to do:** update Claude Code on ${m} with \`claude update\`. ${has ? `It is ${has}, and the` : 'The'} model these sessions run needs ${needs} or newer. Walnut then restarts each session and continues where it stopped; you do not have to write to them again.`,
    endpoint: (m) => `**What to do:** check the network or the model proxy on ${m}. Walnut keeps trying and continues each session by itself once the model answers.`,
    look: (m) => `**What to do:** open one of these sessions on ${m} and read its error, then Retry it once the cause is gone.`,
    fixed: (link, at, model) => `${link} is working on it, on ${at}${model ? ` with ${model}` : ''}, where turns still work.`,
    nobody: 'No task is working on it.',
    requests: (n) => `${n === 1 ? 'A request' : `${n} requests`} between your tasks found no session that could take ${n === 1 ? 'it' : 'them'}.`,
    error: 'The error:',
    over: 'This letter archives itself once these sessions work again.',
  },
  zh: {
    machine: (h) => isOwnMachineHost(h) ? (process.platform === 'darwin' ? '这台 Mac' : '这台电脑') : h,
    why: { cli_outdated: 'Claude Code 版本太旧', endpoint: '连不上模型', error: '报同一个错' },
    subject: (m, n, why) => `${m} 上有 ${n} 个会话停了：${why}`,
    what: (m, n, when) => `**${m}** 上${n === 1 ? '有 1 个会话' : `至少 ${n} 个会话`}因同一个错误停住了，最早一个停在 ${when}。修好之前，它们都没法回复你。`,
    update: (m, needs, has) => `**要做什么：**在${spaced(m)}上运行 \`claude update\`，升级 Claude Code。${has ? `现在是 ${has}，` : ''}这些会话用的模型需要 ${needs} 或更新的版本。升级后 Walnut 会自动重启每个会话，从停下的地方继续，你不用再逐个发消息。`,
    endpoint: (m) => `**要做什么：**检查${spaced(m)}的网络或模型代理。Walnut 会一直重试，模型能连上后自动继续每个会话。`,
    look: (m) => `**要做什么：**打开${spaced(m)}上的任意一个会话看它的报错，原因解决后点重试。`,
    fixed: (link, at, model) => `${link} 正在处理，运行在${spaced(at)}上${model ? `，用的模型是 ${model}` : ''}，那里的会话还能正常工作。`,
    nobody: '目前没有任务在处理它。',
    requests: (n) => `你的任务之间有 ${n} 条请求找不到能接手的会话。`,
    error: '报错原文：',
    over: '这些会话恢复后，这封信会自动归档。',
  },
};

/** Why its letter needs nobody any more: the sweep's words, and the watcher's when it settles it. */
export const MACHINE_STOPPED_DONE: ByLang<string> = {
  en: 'The sessions of that machine work again: nothing waits on this letter any more.',
  zh: '那台机器上的会话已经恢复，这封信不用再处理了。',
};

/** The watcher's one turn in another sender's letter its send joined, once the fault is over. */
export const MACHINE_STOPPED_JOINED_OVER: ByLang<string> = {
  en: "Walnut's warning in this letter about stopped sessions is over: they work again.",
  zh: 'Walnut 在这封信里关于会话停住的提醒已结束：它们已经恢复。',
};

export const MACHINE_STOPPED = letterKind<MachineStoppedParams>({
  id: 'machine-stopped',
  type: 'review',
  callers: ['src/core/sessions/machine-stop.ts'],
  marked: true,
  render: (lang, p) => {
    const w = WORDS[lang];
    const m = w.machine(p.host);
    const when = pointInTime(p.since, { dated: true }) || '?';
    const todo = p.cause === 'cli_outdated' && p.needs ? w.update(m, p.needs, p.has) : p.cause === 'endpoint' ? w.endpoint(m) : w.look(m);
    const quoted = p.error.replace(/`/g, "'").replace(/\s+/g, ' ').trim().slice(0, 300);
    return {
      subject: w.subject(m, p.sessions, w.why[p.cause]),
      markdown: [
        w.what(m, p.sessions, when), todo,
        p.fix ? w.fixed(`<task-ref id="${p.fix.taskId}"/>`, w.machine(p.fix.host), p.fix.model) : w.nobody,
        ...(p.requests ? [w.requests(p.requests)] : []),
        `${w.error} \`${quoted}\``, w.over,
      ].join('\n\n'),
    };
  },
  samples: [
    { host: '__local__', since: Date.UTC(2026, 11, 22, 7, 49), sessions: 3, cause: 'cli_outdated', needs: '2.1.323', has: '2.1.322', error: 'API Error: 400 Claude Code 2.1.322 does not support this model; version 2.1.323 or newer is required.', fix: { taskId: 'abcd1234-ef56', host: '__local__', model: 'fable' } },
    { host: 'devbox', since: Date.UTC(2026, 11, 22, 7, 49), sessions: 4, cause: 'endpoint', error: 'API Error: Connection refused (ECONNREFUSED)' },
    { host: 'devbox', since: Date.UTC(2026, 11, 22, 7, 49), sessions: 1, cause: 'error', error: 'API Error: 403 access denied', requests: 1 },
  ],
  matter: { none: 'an open letter another sender wrote about one session or one machine rarely says how many stopped or what lifts it, and with every session of a machine down this one must reach the user by itself' },
  stillNeeded: heldByAlert('machineStop', [], MACHINE_STOPPED_DONE),
});
