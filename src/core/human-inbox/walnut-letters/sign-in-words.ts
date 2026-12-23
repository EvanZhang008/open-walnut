/**
 * The words of Walnut's own sign-in letters: the title and the steps at the top of the document, both
 * written from what the letter asks NOW. They say the time on the user's clock ("tonight at 2:25 AM"),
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
import type { ByLang, LetterLang } from './languages.js';

/** What to do on a machine: the command to run there, or the user's own words for it. */
export type SignInStep = { command: string } | { words: string };

export interface SignInMachine {
  /** The name the user sees (machineLabel). */
  name: string;
  runsOut: Array<{ kind: CredentialKind; at?: number }>;
  step?: SignInStep;
  /** The machine Walnut runs on: with no step known, its SSH sign-in is what to renew. */
  own?: boolean;
}

/** The clock a letter is written by. */
export interface LetterClock { now: number; timeZone?: string }

/** The last time a Date holds: an expiry past it (a caller's nanoseconds) is named nowhere. */
const MAX_DATE_MS = 8.64e15;
const DAY = 86_400_000;
/** The most machines a title names; the rest are counted. */
const NAMED_MAX = 3;

interface Local { day: number; month: number; date: number; year: number; hour: number; minute: string }

function local(ms: number, timeZone?: string): Local {
  const p: Record<string, string> = {};
  for (const { type, value } of new Intl.DateTimeFormat('en-US', { ...(timeZone ? { timeZone } : {}), hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }).formatToParts(ms)) p[type] = value;
  const [year, month, date] = [Number(p.year), Number(p.month), Number(p.day)];
  return { year, month, date, day: Date.UTC(year, month - 1, date) / DAY, hour: Number(p.hour), minute: p.minute! };
}

/** A time that stays right however late it is read: "2026-12-23 02:25 PST". */
export function fixedTimeWords(ms: number, timeZone?: string): string {
  const t = local(ms, timeZone);
  const zone = new Intl.DateTimeFormat('en-US', { ...(timeZone ? { timeZone } : {}), timeZoneName: 'short' }).formatToParts(ms).find((x) => x.type === 'timeZoneName')?.value ?? '';
  const two = (n: number) => String(n).padStart(2, '0');
  return `${t.year}-${two(t.month)}-${two(t.date)} ${two(t.hour)}:${t.minute} ${zone}`.trim();
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The time as the user would say it now. The small hours of the coming night are "tonight". */
export function whenWords(lang: LetterLang, at: number, { now, timeZone }: LetterClock): string {
  const [t, n] = [local(at, timeZone), local(now, timeZone)];
  const days = t.day - n.day;
  const tonight = (days === 0 && t.hour >= 18) || (days === 1 && t.hour < 6 && n.hour >= 12);
  if (lang === 'zh') {
    const clock = `${t.hour}:${t.minute}`;
    if (tonight) return `今晚 ${clock}`;
    if (days === 0) return `${t.hour < 6 ? '今天凌晨' : '今天'} ${clock}`;
    if (days === 1) return `${t.hour < 6 ? '明天凌晨' : t.hour < 12 ? '明早' : '明天'} ${clock}`;
    if (days === -1) return `${t.hour < 6 ? '昨天凌晨' : '昨天'} ${clock}`;
    return `${t.month} 月 ${t.date} 日 ${clock}`;
  }
  const clock = `${t.hour % 12 || 12}:${t.minute} ${t.hour < 12 ? 'AM' : 'PM'}`;
  const day = tonight ? 'tonight' : days === 0 ? 'today' : days === 1 ? 'tomorrow' : days === -1 ? 'yesterday' : `on ${MONTHS[t.month - 1]} ${t.date}`;
  return `${day} at ${clock}`;
}

/** It runs out while the user sleeps, and they are still up: the step is one for before bed. */
function beforeBed(at: number, { now, timeZone }: LetterClock): boolean {
  const [t, n] = [local(at, timeZone), local(now, timeZone)];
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
  if (lang === 'zh') return more > 0 ? `${shown.join('、')} 等 ${names.length} 台机器` : shown.length > 1 ? `${shown.slice(0, -1).join('、')} 和 ${shown.at(-1)}` : shown[0]!;
  if (more > 0) return `${shown.join(', ')} and ${more} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : shown[0]!;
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

/** The letter's title. */
export function signInTitle(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock): string {
  const { out, first, oneTime } = standing(machines, clock);
  const where = list(lang, machines.map((m) => m.name));
  const many = machines.length > 1;
  const bed = first !== undefined && !out.length && beforeBed(first, clock);
  let title: string;
  if (lang === 'zh') {
    const act = `请在${gap(where)}上${many ? '各登录一次' : '重新登录一次'}`;
    title = out.length ? `${out.length < machines.length ? `${list(lang, out.map((m) => m.name))} 的` : ''}登录已过期，${act}`
      : first !== undefined ? `${oneTime ? '' : '最早'}${whenWords(lang, first, clock)} 登录过期，${bed ? '睡前' : ''}${act}` : act;
  } else {
    const act = `sign in again on ${where}`;
    title = out.length ? `Sign-in ran out${out.length < machines.length ? ` on ${list(lang, out.map((m) => m.name))}` : ''}: ${act}`
      : first !== undefined ? `Sign-in runs out ${oneTime ? '' : 'as early as '}${whenWords(lang, first, clock)}: ${act}${bed ? ' before bed' : ''}` : `S${act.slice(1)}`;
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

/** The top of the letter's document: where it stands, one step per machine, and how the letter ends. */
export function signInSteps(lang: LetterLang, machines: readonly SignInMachine[], clock: LetterClock): string {
  const { out, first } = standing(machines, clock);
  const many = machines.length > 1;
  const bed = first !== undefined && !out.length && beforeBed(first, clock);
  const rows = machines.map((m, i) => {
    const step = m.step;
    const what = lang === 'zh'
      ? step ? ('command' in step ? `在这台机器上运行 \`${step.command}\`` : step.words) : m.own ? '续期这台机器的 SSH 登录凭据' : '在这台机器上重新登录，做法见下面的消息'
      : step ? ('command' in step ? `run \`${step.command}\` there` : step.words) : m.own ? 'renew its SSH login credentials' : 'sign in again there, as the message below says';
    return `${many ? `${i + 1}. ` : ''}**${m.name}**${lang === 'zh' ? '：' : ': '}${what}${lang === 'zh' ? `（${runsOutWords(lang, m, clock)}）` : ` (${runsOutWords(lang, m, clock)})`}`;
  }).join('\n');
  if (lang === 'zh') {
    return [
      out.length ? `登录已过期，新的连接会登录不上。请${many ? '在每台机器上各登录一次' : '重新登录一次'}：`
        : first !== undefined ? `${bed ? '睡前' : '过期前'}请${many ? '在每台机器上各登录一次' : '重新登录一次'}，否则新的连接会登录不上：` : `请${many ? '在每台机器上各登录一次' : '重新登录一次'}：`,
      rows,
      `${many ? '登录一台不会更新另一台。' : ''}Walnut 不能替你登录。${many ? '全部登录后' : '登录后'}，这封信会自己关掉。`,
    ].join('\n\n');
  }
  return [
    out.length ? `The sign-in ran out, so new connections fail. Sign in again${many ? ' on each machine' : ''}:`
      : first !== undefined ? `Sign in again${many ? ' on each machine' : ''} ${bed ? 'before bed' : 'before it runs out'}, or new connections fail:` : `Sign in again${many ? ' on each machine' : ''}:`,
    rows,
    `${many ? 'Signing in on one machine does not update another. ' : ''}Walnut cannot sign in for you. This letter closes itself once ${many ? 'every machine is' : 'you are'} signed in again.`,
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
