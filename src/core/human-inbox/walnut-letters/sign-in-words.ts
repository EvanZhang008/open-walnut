/**
 * The words of Walnut's own sign-in letters: the title and the steps at the top of the document, both
 * written from what the letter asks NOW. They say the time on the user's clock ("tonight at 9:33 PM"),
 * one step per machine, and that a sign-in ran out once it has.
 *
 * 2026-12-23: a letter about two machines was titled "(first runs out 2026-12-23 10:25 UTC)"; the
 * user's clock said 2:25 at night, the title still read as ahead after that, the second machine's
 * step was only in a later message, and the step was the config's English inside a Chinese sentence.
 * Nobody signed in, and four tasks could not push the next morning.
 *
 * Relative words go stale, so sign-in-refresh.ts writes both again: when a machine joins or
 * leaves the letter, and on every certificate check (hosts/ssh-cert-expiry-alert.ts).
 */
import type { CredentialKind } from '../letter-types.js';
import { MAC_WORDS, OTHER_WORDS } from '../../own-machine.js';
import { loginCommandWords } from '../../sign-in-ask.js';
import { clock24, clockTime, dayDate, pointInTime } from '../../time-words.js';
import { cutToWidth, LATEST_MAX, widthUnits } from '../../../lib/thread-latest.js';
import type { ByLang, LetterLang } from './languages.js';

/** What to do on a machine: the command to run there, or the user's own words for it. */
export type SignInStep = { command: string } | { words: string };

/** One command that renews several machines at once (sign-in-together.ts, config `sign_in_together`). */
export interface SignInTogether {
  /** The command, no backticks. */
  run: string;
  /** Where to run it, and every machine it renews: the names the user sees. */
  on: string;
  names: string[];
  /** What to do while it runs, in the user's own words. */
  steps: string[];
  note?: string;
}

export interface SignInMachine {
  /** The name the user sees (machineLabel). */
  name: string;
  /** `signed`: when the sign-in that made it happened, for a certificate Walnut can read itself. `stops`: what stops then, in its sender's words. */
  runsOut: Array<{ kind: CredentialKind; at?: number; signed?: number; stops?: string }>;
  step?: SignInStep;
  /** The machine Walnut runs on: with no step known, its SSH sign-in is what to renew. */
  own?: boolean;
  /** The one command that renews it with others: asked first, its own step is then the backup. */
  together?: SignInTogether;
}

/** When a letter is written; its times are in the server's zone, which is the user's (time-words.ts). */
export interface LetterClock { now: number }

/** The last time a Date holds: an expiry past it (a caller's nanoseconds) is named nowhere. */
const MAX_DATE_MS = 8.64e15;
const DAY = 86_400_000;
/** The most machines a title names; the rest are counted. */
const NAMED_MAX = 3;

/** A calendar day as a number, and the hour in it. */
function local(ms: number): { day: number; hour: number } {
  const d = new Date(ms);
  return { day: Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY, hour: d.getHours() };
}

const monthDayZh = (ms: number, clock: string) => `${new Date(ms).getMonth() + 1} 月 ${new Date(ms).getDate()} 日 ${clock}`;

/** A time that stays right however late it is read: "Dec 23, 2:25 AM". */
export function fixedTimeWords(lang: LetterLang, ms: number): string {
  return lang === 'zh' ? monthDayZh(ms, clock24(ms)) : pointInTime(ms, { dated: true });
}

/**
 * The time as the user would say it now. The small hours are the next day's, never "tonight": a card
 * written at 18:33 said "tonight 5:33" for the next morning, and read as run out already (2026-12-25).
 */
export function whenWords(lang: LetterLang, at: number, { now }: LetterClock): string {
  const [t, n] = [local(at), local(now)];
  const days = t.day - n.day;
  const tonight = days === 0 && t.hour >= 18;
  if (lang === 'zh') {
    const clock = clock24(at);
    if (tonight) return `今晚 ${clock}`;
    if (days === 0) return `${t.hour < 6 ? '今天凌晨' : '今天'} ${clock}`;
    if (days === 1) return `${t.hour < 6 ? '明天凌晨' : t.hour < 12 ? '明早' : '明天'} ${clock}`;
    if (days === -1) return `${t.hour < 6 ? '昨天凌晨' : '昨天'} ${clock}`;
    return monthDayZh(at, clock);
  }
  const day = tonight ? 'tonight' : dayDate(at, { now });
  return `${/\d/.test(day) ? 'on ' : ''}${day} at ${clockTime(at)}`;
}

/** It runs out while the user sleeps, and they are still up: the step is one for before bed. */
function beforeBed(at: number, { now }: LetterClock): boolean {
  const [t, n] = [local(at), local(now)];
  return t.hour < 8 && (t.day - n.day === 1 ? n.hour >= 12 : t.day === n.day && n.hour < 5);
}

const OWN_ZH: Readonly<Record<string, string>> = { 'your Mac': '你的 Mac', [MAC_WORDS]: '你的 Mac', [OTHER_WORDS]: '本机' };
/** A machine's name in the letter's language (own-machine.ts words, or the label in Settings). */
export function machineLabel(lang: LetterLang, name: string): string {
  return lang === 'zh' ? OWN_ZH[name] ?? name : name;
}

/**
 * The step in config `ssh_login_hint`: the command when the hint is no more than "run <command> on this
 * Mac", so the letter says the rest in its own language; else the user's words as written. Without
 * backticks only flags may follow the command ("run <command> and touch your key" is no command), and a
 * place that is not this machine stays in the words.
 */
export function hintStep(hint: string | undefined): SignInStep | undefined {
  const words = (hint ?? '').trim().replace(/[.。\s]+$/, '');
  if (!words) return undefined;
  const m = /^(?:please\s+)?run\s+(?:`([^`]+)`|(\S+(?:\s+-\S+)*))(?:\s+on\s+(?:the|this|your|my)\s+(?:mac|computer|machine|laptop))?$/i.exec(words);
  const command = (m?.[1] ?? m?.[2])?.trim();
  return command && loginCommandWords(hint).includes(firstWord(command)) ? { command } : { words };
}

const firstWord = (command: string) => command.trim().split(/\s+/)[0]!.toLowerCase();

/**
 * The login command a sender's message gives for a machine, or nothing when a line leaves any doubt. The
 * line is the step and no other sentence about a command ("`x` failed on cloudbox" is none): it starts
 * "<name>: run `x`", "on <name> run `x`" or "run `x` on <name>", what follows is a new clause, and it
 * names no other machine (`others`) and no other login command. A wrong command is worse than none:
 * with none, the letter points at the message.
 */
export function stepIn(text: string, names: readonly string[], others: readonly string[], loginWords: readonly string[]): SignInStep | undefined {
  const esc = (n: string) => n.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const name = `(?:\\*\\*)?(?:${names.map(esc).join('|')})(?:\\*\\*)?`;
  const on = `(?:(?:on|在)\\s*(?:the\\s+)?${name}\\s*上?[,，]?\\s*)`;
  const run = '(?:please\\s+|请\\s*)?(?:run|sign in again with|跑|运行|执行)\\s*(?:一次|一下)?\\s*`([^`]{2,160})`';
  const rest = '(?=\\s*(?:once|again|一次|一下)?\\s*(?:$|[.。,，;；(（]))';
  const forms = [`(?:${name}\\s*[:：]\\s*${on}?|${on})${run}(?:\\s+on\\s+(?:the\\s+)?${name})?${rest}`, `${run}\\s*on\\s+(?:the\\s+)?${name}${rest}`]
    .map((f) => new RegExp(`^[\\s>*-]*(?:\\d+[.)]\\s*)?${f}`, 'iu'));
  const elsewhere = new RegExp(`(?<![a-z0-9_.-])(?:${[...others, 'laptop', 'computer', 'locally'].map(esc).join('|')})(?![a-z0-9_-])|本机|本地|电脑`, 'iu');
  for (const line of text.split('\n')) {
    const command = forms.map((f) => f.exec(line)?.[1]?.trim()).find((c) => c && loginWords.includes(firstWord(c)));
    const all = new Set([...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim()).filter((c) => c && loginWords.includes(firstWord(c))));
    if (command && all.size === 1 && !elsewhere.test(line)) return { command };
  }
  return undefined;
}

/** A step as a clause of its own sentence, `code` on: "run `x` on your Mac". */
export function stepClause(lang: LetterLang, step: SignInStep, machine: string, code = true): string {
  if ('words' in step) return step.words;
  const command = code ? `\`${step.command}\`` : step.command;
  return lang === 'zh' ? `在${gap(machine)}上运行 ${command}` : `run ${command} on ${machine}`;
}

/** A Latin name inside a Chinese sentence keeps a space on each side it starts or ends with. */
export function gap(name: string): string {
  return `${/^[\x21-\x7e]/.test(name) ? ' ' : ''}${name}${/[\x21-\x7e]$/.test(name) ? ' ' : ''}`;
}

function list(lang: LetterLang, names: readonly string[]): string {
  const shown = names.slice(0, NAMED_MAX);
  const more = names.length - shown.length;
  if (lang === 'zh') return more > 0 ? `${shown.join('、')} 等 ${names.length} 台机器` : shown.length > 1 ? `${gap(shown.slice(0, -1).join('、')).trimStart()}和${gap(shown.at(-1)!).trimEnd()}` : shown[0]!;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0]!;
}

/** What the user does: one command per group that is asked, the machines no command covers, and how many sign-ins that is. */
function tasks(machines: readonly SignInMachine[]): { groups: Array<{ one: SignInTogether; asked: SignInMachine[] }>; rest: SignInMachine[]; times: number } {
  const groups = [...new Set(machines.flatMap((m) => (m.together ? [m.together] : [])))]
    .map((one) => ({ one, asked: machines.filter((m) => m.together === one) }));
  const rest = machines.filter((m) => !m.together);
  return { groups, rest, times: groups.length + rest.length };
}

/** Where the letter stands: what ran out, and when the first of the rest does. */
function standing(machines: readonly SignInMachine[], clock: LetterClock): { out: SignInMachine[]; first?: number; oneTime: boolean } {
  const times = machines.flatMap((m) => m.runsOut).flatMap((k) => (k.at !== undefined && k.at < MAX_DATE_MS ? [k.at] : []));
  const ahead = times.filter((at) => at > clock.now);
  return {
    out: machines.filter((m) => m.runsOut.some((k) => k.at !== undefined && k.at <= clock.now)),
    ...(ahead.length ? { first: Math.min(...ahead) } : {}),
    oneTime: new Set(ahead.map((at) => Math.floor(at / 60_000))).size <= 1,
  };
}

/**
 * Only SSH certificates are asked. One often lasts shorter than the sign-in that made it, so the user is
 * asked again the next morning and may think last night's sign-in failed (2026-12-24: signed in at
 * 22:11, asked again at 7:11 for the 12 hour certificate).
 */
const certOnly = (machines: readonly SignInMachine[]): boolean => machines.every((m) => m.runsOut.length > 0 && m.runsOut.every((k) => k.kind === 'ssh-certificate'));

/**
 * Why it is asked again: the certificate, and when it was signed. Only what Walnut read: it never reads
 * how long the login itself is good for, so it says nothing of that.
 */
function certNote(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock): string[] {
  if (!certOnly(machines)) return [];
  const zh = lang === 'zh';
  const ahead = machines.every((m) => m.runsOut.every((k) => k.at !== undefined && k.at < MAX_DATE_MS && k.at > clock.now));
  const said = machines.flatMap((m) => m.runsOut.flatMap(({ at, signed }) => {
    if (at === undefined || signed === undefined || signed >= at || signed > clock.now) return [];
    const exact = (at - signed) / 3_600_000;
    const days = exact >= 48;
    const n = Math.round(days ? exact / 24 : exact);
    if (n < 1) return [];
    const about = Math.abs((days ? exact / 24 : exact) - n) > 0.05;
    return [zh ? `${gap(m.name).trimStart()}上的证书是${whenWords(lang, signed, clock)} 签好的，${about ? '大约' : ''}只管 ${n} ${days ? '天' : '小时'}，那次登录是成功的。`
      : `The certificate on ${m.name} was signed ${whenWords(lang, signed, clock)} and lasts ${about ? 'about ' : ''}${n} ${days ? 'day' : 'hour'}${n === 1 ? '' : 's'}, so the sign-in then did work.`];
  }));
  const many = machines.length > 1;
  const what = ahead ? [zh ? '这次提醒的只是 SSH 证书到期。' : `This is only about the SSH certificate${many ? 's' : ''} running out.`] : [];
  const all = [...what, ...said];
  return all.length ? [all.join(zh ? '' : ' ')] : [];
}

/** What stops, and when, in the senders' words: the next to stop first, then what stopped already. */
function stopsList(machines: readonly SignInMachine[], { now }: LetterClock): Array<{ stops: string; at?: number }> {
  const all = machines.flatMap((m) => m.runsOut).flatMap(({ stops, at }) => {
    const what = stops?.replace(/[.\u3002\s]+$/u, '');
    return what ? [{ stops: what, ...(at !== undefined && at < MAX_DATE_MS ? { at } : {}) }] : [];
  });
  const rank = ({ at }: { at?: number }) => (at === undefined ? 1 : at > now ? 0 : 2);
  return all.sort((a, b) => rank(a) - rank(b) || (rank(a) === 2 ? b.at! - a.at! : (a.at ?? 0) - (b.at ?? 0)));
}

/** One of them as a sentence with no full stop; `when` words its time. */
function stopsClause(lang: LetterLang, { stops, at }: { stops: string; at?: number }, { now }: LetterClock, when: (at: number) => string): string {
  if (lang === 'zh') return at === undefined ? `不续的话，${stops}会停` : at > now ? `${when(at)} 前不续，${stops}会停` : `${when(at)} 已过期，${stops}停着`;
  return at === undefined ? `Stops unless you renew: ${stops}` : at > now ? `Stops ${when(at)} unless you renew: ${stops}` : `Stopped ${when(at)}: ${stops}`;
}

/** The first lines of the letter and the card, or none. */
function stopsLines(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock): string[] {
  const all = stopsList(machines, clock).map((s) => `**${stopsClause(lang, s, clock, (at) => whenWords(lang, at, clock))}${lang === 'zh' ? '。' : '.'}**`);
  return all.length ? [all.join('\n\n')] : [];
}

/**
 * The line under the card's title: the next thing to stop, its words cut so the time always shows. None when
 * something with no such words runs out before it: the usual line says that time.
 */
function stopsTldr(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock): string | undefined {
  const next = stopsList(machines, clock)[0];
  if (!next) return undefined;
  const { first } = standing(machines, clock);
  if (first !== undefined && next.at !== first) return undefined;
  const say = (stops: string) => stopsClause(lang, { ...next, stops }, clock, (at) => fixedTimeWords(lang, at));
  return say(cutToWidth(next.stops, LATEST_MAX - widthUnits(say(''))));
}

/** The letter's title. */
export function signInTitle(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock): string {
  const { out, first, oneTime } = standing(machines, clock);
  const where = list(lang, machines.map((m) => m.name));
  const many = machines.length > 1;
  const bed = first !== undefined && !out.length && beforeBed(first, clock);
  const cert = certOnly(machines);
  const { groups, rest } = tasks(machines);
  let title: string;
  if (lang === 'zh') {
    const act = groups.length ? `请${[
      ...groups.map(({ one, asked }) => `在${gap(one.on)}上运行一次 ${one.run}${asked.length > 1 ? `，${gap(list(lang, asked.map((m) => m.name))).trimStart()}一起续` : ''}`),
      ...(rest.length ? [`在${gap(list(lang, rest.map((m) => m.name)))}上${rest.length > 1 ? '各' : ''}登录一次`] : []),
    ].join('，再')}` : `请在${gap(where)}上${many ? '各登录一次' : '重新登录一次'}`;
    title = out.length ? `${out.length < machines.length ? `${list(lang, out.map((m) => m.name))} 的${cert ? ' ' : ''}` : ''}${cert ? 'SSH 证书' : '登录'}已过期，${act}`
      : first !== undefined ? `${oneTime ? '' : '最早'}${whenWords(lang, first, clock)} ${cert ? 'SSH 证书' : '登录'}过期，${bed ? '睡前' : ''}${act}` : act;
  } else {
    const act = groups.length ? [
      ...groups.map(({ one, asked }) => `run ${one.run} once on ${one.on}${asked.length > 1 ? ` to renew ${list(lang, asked.map((m) => m.name))}` : ''}`),
      ...(rest.length ? [`sign in again on ${list(lang, rest.map((m) => m.name))}`] : []),
    ].join(', then ') : `sign in again on ${where}`;
    const what = cert ? 'SSH certificate' : 'Sign-in';
    title = out.length ? `${what} ran out${out.length < machines.length ? ` on ${list(lang, out.map((m) => m.name))}` : ''}: ${act}`
      : first !== undefined ? `${what} runs out ${oneTime ? '' : 'as early as '}${whenWords(lang, first, clock)}: ${act}${bed ? ' before bed' : ''}` : capital(act);
  }
  return title.length > 200 ? `${title.slice(0, 199)}…` : title;
}

const KIND: ByLang<Record<CredentialKind, string>> = {
  en: { 'ssh-certificate': 'SSH certificate', 'login-cookie': 'login cookie', login: 'sign-in' },
  zh: { 'ssh-certificate': 'SSH 证书', 'login-cookie': '登录 cookie', login: '登录' },
};

function runsOutWords(lang: LetterLang, m: SignInMachine, clock: LetterClock): string {
  return m.runsOut.map(({ kind, at }) => {
    const name = KIND[lang][kind];
    if (at === undefined || at >= MAX_DATE_MS) return name;
    const past = at <= clock.now;
    const when = whenWords(lang, at, clock);
    return lang === 'zh' ? (past ? `${gap(name).trimStart()}已在${when} 过期` : `${gap(name).trimStart()}${when} 过期`) : `${name} ${past ? 'ran out' : 'runs out'} ${when}`;
  }).join(lang === 'zh' ? '，' : ', ');
}

/** One line per machine: its name, what to do there, and when its sign-in runs out. `below`: where a step Walnut could not read is said. */
function machineRows(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock, below: string, mark?: string): string {
  const many = machines.length > 1;
  return machines.map((m, i) => {
    const step = m.step;
    const what = lang === 'zh'
      ? step ? ('command' in step ? `在这台机器上运行 \`${step.command}\`` : step.words) : m.own ? '续期这台机器的 SSH 登录凭据' : `在这台机器上重新登录，做法见${below}`
      : step ? ('command' in step ? `run \`${step.command}\` there` : step.words) : m.own ? 'renew its SSH login credentials' : `sign in again there, as ${below} says`;
    return `${mark ?? (many ? `${i + 1}. ` : '')}**${m.name}**${lang === 'zh' ? '：' : ': '}${what}${lang === 'zh' ? `（${runsOutWords(lang, m, clock)}）` : ` (${runsOutWords(lang, m, clock)})`}`;
  }).join('\n');
}

/**
 * What to do, for the letter and the card: the one command that renews several machines and what it asks
 * while it runs, then the machines it does not cover, then each machine's own step as the backup.
 * With no such command, one line per machine.
 */
function whatToDo(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock, below: string): string {
  const { groups, rest } = tasks(machines);
  if (!groups.length) return machineRows(lang, machines, clock, below);
  const zh = lang === 'zh';
  const parts = groups.flatMap(({ one }) => [
    [`**${capital(togetherClause(lang, one))}**${zh ? '：' : ':'}`, ...one.steps.map((s, i) => `${i + 1}. ${s}`)].join('\n'),
    ...(one.note ? [one.note] : []),
  ]);
  if (rest.length) parts.push(`${zh ? '另外还要单独登录：' : 'Sign in on its own as well:'}\n${machineRows(lang, rest, clock, below, '- ')}`);
  // A machine whose own step is that very command has no other one.
  const backup = groups.flatMap(({ one, asked }) => asked.filter((m) => !(m.step && 'command' in m.step && m.step.command === one.run)));
  if (backup.length) parts.push(`${zh ? '备用（上面没续上的，单独续那一台）：' : 'Backup, for a machine that did not get renewed:'}\n${machineRows(lang, backup, clock, below, '- ')}`);
  return parts.join('\n\n');
}

/** "run `x` on your Mac to renew A and B together", as a clause. */
export function togetherClause(lang: LetterLang, one: SignInTogether, code = true): string {
  const run = stepClause(lang, { command: one.run }, one.on, code);
  const all = one.names.length > 1 ? list(lang, one.names) : '';
  if (lang === 'zh') return `${run}${all ? `，${gap(all).trimStart()}一起续` : ''}`;
  return `${run}${all ? ` to renew ${all} together` : ''}`;
}

const capital = (s: string): string => `${s[0]!.toUpperCase()}${s.slice(1)}`;

/** A card's title, its one post, the line under its title (at most LATEST_MAX wide), and what the card is about. */
export interface CardWords { title: string; reply: string; tldr: string; description?: string }

/** The line under a card's title and its description. The line's time is a date: it stays right however late it is read. */
export function signInCardLabel(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock): Required<Pick<CardWords, 'tldr' | 'description'>> {
  const { out, first, oneTime } = standing(machines, clock);
  const n = machines.length;
  const cert = certOnly(machines);
  const where = list(lang, machines.map((m) => m.name));
  const { groups, times } = tasks(machines);
  const stops = stopsTldr(lang, machines, clock);
  if (lang === 'zh') {
    const act = !groups.length ? (n > 1 ? `等你登录 ${n} 台机器` : '等你重新登录一次') : times > 1 ? `等你登录 ${times} 次，续 ${n} 台` : `等你登录一次${n > 1 ? `，${n} 台一起续` : ''}`;
    const when = out.length ? (out.length < n ? `，其中 ${out.length} 台已过期` : n > 1 ? '，都已过期' : '，已经过期')
      : first !== undefined ? `，${oneTime ? '' : '最早 '}${fixedTimeWords(lang, first)} 过期` : '';
    return {
      tldr: stops ?? `${act}${when}`,
      description: `${gap(where).trimStart()}上的${cert ? ' SSH 证书' : '登录'}每次只管一段时间，要你亲手续，Walnut 和 agent 都不能替你登录。不续的话，要用它的新会话、测试和自动任务会停。\n做好的样子：${n > 1 ? '每台机器都' : '这台机器'}重新登录过，这张卡自己消失。`,
    };
  }
  const act = !groups.length ? `Sign in ${n > 1 ? `on ${n} machines` : 'once'}` : `${times > 1 ? `${times} sign-ins` : 'One sign-in'}${n > 1 ? `, ${n} machines` : ''}`;
  const when = out.length ? (out.length < n ? `; ${out.length} ran out already` : n > 1 ? '; all ran out' : '; it ran out')
    : first !== undefined ? `; ${oneTime ? '' : 'first '}runs out ${fixedTimeWords(lang, first)}` : '';
  return {
    tldr: stops ?? `${act}${when}`,
    description: `The ${cert ? `SSH certificate${n > 1 ? 's' : ''}` : `sign-in${n > 1 ? 's' : ''}`} on ${where} last${n > 1 ? '' : 's'} a limited time and need${n > 1 ? '' : 's'} your own hand to renew: neither Walnut nor an agent can sign in for you. Without it, new sessions, tests and scheduled work that use it stop.\nDone when: ${n > 1 ? 'every machine is' : 'you are'} signed in again; this card then goes by itself.`,
  };
}

/**
 * The card on the main agent's Threads for the sign-ins owed now (sign-in-card.ts): what stops
 * without it (first: a list shows a card's first line), one line per machine, and that it goes by
 * itself. Its title is the letter's (signInTitle).
 */
export function signInCardWords(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock): string {
  const { out } = standing(machines, clock);
  const all = out.length === machines.length;
  const many = machines.length > 1;
  const cert = certOnly(machines);
  const note = certNote(lang, machines, clock);
  const stops = stopsLines(lang, machines, clock);
  return lang === 'zh' ? [
    ...stops,
    `${all ? '现在停着的' : out.length ? '过期的机器上已经停着、没过期的不续也会停的' : '不续会停的'}：${cert ? '新的 SSH 连接、走 SSH 的 git，和靠它们的新会话、测试、自动任务' : '要用这些登录的新会话、测试和自动任务'}，直到你续好。`,
    ...note,
    whatToDo(lang, machines, clock, '收件箱里的信'),
    `Walnut 不能替你登录。${many ? '都续好' : '续好'}后，这张卡会自己消失，不用点。`,
  ].join('\n\n') : [
    ...stops,
    `${all ? 'Stopped now' : out.length ? 'Stopped where it ran out, and next on the others' : 'What stops without it'}: ${cert ? 'new SSH connections, git over SSH, and the new sessions, tests and scheduled work that need them' : `new sessions, tests and scheduled work that use ${many ? 'these sign-ins' : 'this sign-in'}`}, until you sign in again.`,
    ...note,
    whatToDo(lang, machines, clock, 'the letter in your inbox'),
    `Walnut cannot sign in for you. This card goes by itself once ${many ? 'every machine is' : 'you are'} signed in again.`,
  ].join('\n\n');
}

/** What the card says once nothing is owed any more. */
export const SIGN_IN_CARD_DONE: ByLang<CardWords> = {
  en: { title: 'Nothing left to sign in to', reply: 'Every machine is signed in again, or its letter was closed.', tldr: 'All signed in again, or the letter was closed' },
  zh: { title: '没有要登录的了', reply: '机器都已重新登录，或者那封信已经关掉。', tldr: '都已重新登录，或那封信已关掉' },
};

/** What it says when its experiment is switched off while a sign-in is owed. */
export const SIGN_IN_CARD_OFF: ByLang<CardWords> = {
  en: { title: 'Sign-ins are asked in the inbox', reply: 'Sign-in cards are switched off; the letter in your inbox still asks.', tldr: 'Cards are off; the letter in your inbox still asks' },
  zh: { title: '登录提醒只在收件箱里', reply: '登录卡片已关掉，收件箱里的信还在提醒。', tldr: '卡片已关掉，收件箱里的信还在提醒' },
};

/** The top of the letter's document: where it stands, one step per machine, and how the letter ends. */
export function signInSteps(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock): string {
  const { out, first } = standing(machines, clock);
  const many = machines.length > 1;
  const bed = first !== undefined && !out.length && beforeBed(first, clock);
  const rows = whatToDo(lang, machines, clock, lang === 'zh' ? '下面的消息' : 'the message below');
  const { groups, times } = tasks(machines);
  const note = certNote(lang, machines, clock);
  const stops = stopsLines(lang, machines, clock);
  if (lang === 'zh') {
    const act = groups.length ? (times > 1 ? `登录 ${times} 次` : '登录一次') : many ? '在每台机器上各登录一次' : '重新登录一次';
    return [
      ...stops,
      out.length ? `${certOnly(machines) ? 'SSH 证书' : '登录'}已过期，新的连接会登录不上。请${act}：`
        : first !== undefined ? `${bed ? '睡前' : '过期前'}请${act}，否则新的连接会登录不上：` : `请${act}：`,
      rows,
      ...note,
      `${many && !groups.length ? '登录一台不会更新另一台。' : ''}Walnut 不能替你登录。${many ? '全部登录后' : '登录后'}，这封信会自己关掉。`,
    ].join('\n\n');
  }
  const each = groups.length ? (times > 1 ? ` ${times} times` : ' once') : many ? ' on each machine' : '';
  return [
    ...stops,
    out.length ? `The ${certOnly(machines) ? 'SSH certificate' : 'sign-in'} ran out, so new connections fail. Sign in again${each}:`
      : first !== undefined ? `Sign in again${each} ${bed ? 'before bed' : 'before it runs out'}, or new connections fail:` : `Sign in again${each}:`,
    rows,
    ...note,
    `${many && !groups.length ? 'Signing in on one machine does not update another. ' : ''}Walnut cannot sign in for you. This letter closes itself once ${many ? 'every machine is' : 'you are'} signed in again.`,
  ].join('\n\n');
}

/**
 * Ends the steps, which are written again as things change; what follows stays as the letter was
 * first sent. Walnut's own sign-in letters hold no other rule of their own.
 */
export const STEPS_END = '\n\n---\n\n';

/** `body` with its steps written again; a letter sent without them gets them on top. */
export function withSteps(body: string, steps: string): string {
  const at = body.indexOf(STEPS_END);
  return `${steps}${STEPS_END}${at >= 0 ? body.slice(at + STEPS_END.length) : body}`;
}
