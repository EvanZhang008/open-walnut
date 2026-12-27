/**
 * "SSH sign-in to <hosts> failed": SSH refuses this machine's sign-in (hosts/host-auth-alert.ts).
 * The next step is from config `sign_in_together` (one command for several machines) or `ssh_login_hint` (sign-in-words.ts hintStep); the
 * generic step stands in when config names none.
 */
import type { ByLang, LetterLang } from './languages.js';
import { heldByAlert } from './alert-held.js';
import { letterKind } from './kind.js';
import { hintStep, machineLabel, stepClause, togetherClause, type SignInTogether } from './sign-in-words.js';
import { yourMachine } from '../../own-machine.js';

export interface HostSignInParams {
  hosts: Array<{ label: string; error?: string }>;
  /** config `ssh_login_hint`, as the user wrote it. */
  hint?: string;
  /** The one command that renews this machine with others (sign-in-together.ts). */
  together?: SignInTogether;
  /** Walnut re-dials these on its own (a login failure); a key refusal waits for a Retry. */
  retries?: boolean;
  /**
   * A key refusal (the host's own problem, not this machine's login): the step is about the key,
   * never the login hint. `keyFile`: the key the host's SSH settings name that is not there.
   */
  key?: { keyFile?: string };
}

interface Words {
  someHost: string;
  genericStep: string;
  names: (labels: string[]) => string;
  list: (bold: string[]) => string;
  subject: (names: string, step: string) => string;
  cannot: (named: string, step: string) => string;
  retrying: string;
  retryYourself: string;
  sshSaid: string;
  /** This machine's own step, when one command renews several. */
  backup: (clause: string) => string;
  keyStep: string;
  keyFileStep: (file: string) => string;
}

const WORDS: ByLang<Words> = {
  en: {
    someHost: 'a remote host',
    genericStep: 'refresh your login credentials',
    names: (l) => (l.length === 2 ? `${l[0]} and ${l[1]}` : `${l[0]} and ${l.length - 1} more hosts`),
    list: (b) => `${b.slice(0, -1).join(', ')} and ${b[b.length - 1]}`,
    subject: (names, step) => `SSH sign-in to ${names} failed: ${step}`,
    cannot: (named, step) => `Walnut cannot sign in to ${named} over SSH, so sessions and tests there are stuck. To fix it, ${step}.`,
    retrying: 'Walnut keeps retrying and archives this letter by itself once the host connects again.',
    retryYourself: 'Then use Retry on the host (or start work there); this letter archives itself once the host connects.',
    sshSaid: 'What SSH said:',
    backup: (clause) => `Backup, for this machine only: ${clause}.`,
    keyStep: 'check that the key your SSH settings use for it is on this computer and that the host accepts it',
    keyFileStep: (file) => `put the key file ${file} that your SSH settings name for it on this computer, or point IdentityFile at a key you have`,
  },
  zh: {
    someHost: '一台远程主机',
    genericStep: '请重新登录以刷新凭据',
    names: (l) => (l.length === 2 ? `${l[0]} 和 ${l[1]}` : `${l[0]} 等 ${l.length} 台主机`),
    list: (b) => `${b.slice(0, -1).join('、')} 和 ${b[b.length - 1]}`,
    subject: (names, step) => `SSH 登录 ${names} 失败：${step}`,
    cannot: (named, step) => `Walnut 无法通过 SSH 登录 ${named}，那里的会话和测试都卡住了。解决办法：${step}。`,
    retrying: 'Walnut 会自动重试；主机重新连上后，这封信会自动归档。',
    retryYourself: '然后在该主机上点"重试"（或在那里开始工作）；主机连上后，这封信会自动归档。',
    sshSaid: 'SSH 的原话：',
    backup: (clause) => `备用，只续这一台：${clause}。`,
    keyStep: '确认 SSH 设置为它使用的密钥在这台电脑上，并且该主机接受这把密钥',
    keyFileStep: (file) => `把 SSH 设置为它指定的密钥文件 ${file} 放到这台电脑上，或把 IdentityFile 改成你已有的密钥`,
  },
};

/** The step a letter names when config gives none. */
export function genericSignInStep(lang: LetterLang): string {
  return WORDS[lang].genericStep;
}

/** The step as a clause, on this machine: its login is what a refused sign-in needs. `code` marks the command. */
function stepOf(lang: LetterLang, hint: string | undefined, code: boolean): string {
  const step = hintStep(hint);
  return step ? stepClause(lang, step, machineLabel(lang, yourMachine()), code) : WORDS[lang].genericStep;
}

/** Why its letter needs nobody any more: the sweep's words, and the alert's when it settles it (store.ts archiveAlertLetter). */
export const HOST_SIGN_IN_DONE: ByLang<string> = {
  en: 'The host connects again (or left Settings): nothing waits on this letter any more.',
  zh: '主机已重新连上（或已从设置里移除），这封信不用再处理了。',
};

export const HOST_SIGN_IN = letterKind<HostSignInParams>({
  id: 'host-sign-in',
  type: 'review',
  callers: ['src/core/hosts/host-auth-alert.ts'],
  marked: true,
  render: (lang, { hosts, hint, together, retries, key }) => {
    const w = WORDS[lang];
    const labels = hosts.map((h) => h.label);
    const step = (code: boolean) => (key ? (key.keyFile ? w.keyFileStep(key.keyFile) : w.keyStep) : together ? (code ? togetherClause(lang, together) : stepClause(lang, { command: together.run }, together.on, false)) : stepOf(lang, hint, code));
    const names = labels.length <= 1 ? (labels[0] ?? w.someHost) : w.names(labels);
    const subject = w.subject(names, step(false));
    const bold = labels.map((l) => `**${l}**`);
    const named = bold.length > 1 ? w.list(bold) : (bold[0] ?? w.someHost);
    const how = together && !key ? [...(together.steps.length ? [together.steps.map((s, i) => `${i + 1}. ${s}`).join('\n')] : []), ...(together.note ? [together.note] : []), ...(hintStep(hint) ? [w.backup(stepOf(lang, hint, true))] : [])] : [];
    const lines = [w.cannot(named, step(true)), ...how, retries ? w.retrying : w.retryYourself];
    const said = hosts.filter((h) => h.error).map((h) => `${h.label}: ${h.error!.replace(/\s+/g, ' ').slice(0, 300)}`);
    if (said.length) lines.push(`${w.sshSaid}\n\n~~~\n${said.join('\n').replace(/~~~/g, '~ ~ ~')}\n~~~`);
    return { subject: subject.length > 200 ? `${subject.slice(0, 199)}…` : subject, markdown: lines.join('\n\n') };
  },
  samples: [
    { hosts: [{ label: 'Dev box', error: 'Permission denied (publickey)' }], retries: true },
    { hosts: [{ label: 'Dev box' }, { label: 'Build host' }, { label: 'GPU box' }], hint: 'run your login command' },
    { hosts: [{ label: 'Dev box', error: 'Permission denied (publickey)' }], key: {} },
    { hosts: [{ label: 'Dev box' }], key: { keyFile: '~/.ssh/id_devbox' } },
  ],
  // host-auth-alert.ts archives it once a host of its episode connects again, or every host of it
  // left Settings; a letter open again after that (an agent's turn on it) is settled here.
  matter: { signIn: 'a refused SSH sign-in asks the user to renew this machine\'s sign-in: its renewal step names this machine, so the sign-in fold takes it into an open letter about it' },
  stillNeeded: heldByAlert('hostAuth', ['cert'], HOST_SIGN_IN_DONE, { host: '__local__', kinds: ['login'] }),
});
