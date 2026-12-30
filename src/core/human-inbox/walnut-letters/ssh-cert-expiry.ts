/**
 * "SSH certificate runs out tonight at 9:33 PM: sign in again on your Mac": this machine's SSH certificate for
 * remote hosts runs out soon (hosts/ssh-cert-expiry-alert.ts). Renewing it needs the user's own hand, so
 * the letter goes out ahead (cert-warning-time.ts); when it has run out and a fresh sign-in fails, the same
 * letter gets one more turn (sshCertExpiredTurn), so the whole story stays in one thread; a letter
 * first written past the expiry (`expired`) says it ran out from the start. The title
 * and the steps are the shared ones of every sign-in letter (sign-in-words.ts), kept current by the
 * store; the step is from config `ssh_login_hint`, or `sign_in_together` when one command renews several machines.
 */
import type { ByLang, LetterLang } from './languages.js';
import { heldByAlert } from './alert-held.js';
import { letterKind } from './kind.js';
import { fixedTimeWords, gap, hintStep, machineLabel, signInSteps, signInTitle, stepClause, STEPS_END, togetherClause, type LetterClock, type SignInMachine, type SignInTogether } from './sign-in-words.js';
import { yourMachine } from '../../own-machine.js';
import { certSignedAt } from '../../../providers/ssh-credential-evidence.js';

export interface SshCertExpiryParams {
  hosts: string[];
  /** When the certificate stops being valid (epoch ms). */
  expiresAt: number;
  /** When the letter is written (epoch ms). */
  now: number;
  /** config `ssh_login_hint`, as the user wrote it. */
  hint?: string;
  /** The one command that renews this machine with others (sign-in-together.ts). */
  together?: SignInTogether;
  /** The credential is stored and renewed here, not on hosts. */
  owner?: string;
  /**
   * First written past the expiry, after a fresh sign-in was refused (no warning went out ahead:
   * another reminder held it, or the server was down): the letter says it ran out.
   */
  expired?: boolean;
  /** With `expired`: what SSH said. */
  error?: string;
}

interface Words {
  someHost: string;
  /** What the certificate is for: under the steps, which are written again, so it names no time and stays true. */
  what: (owner: string, hosts: string) => string;
  exact: (at: string) => string;
  expired: (owner: string, hosts: string) => string;
  /** `asWritten`: the user's own words, set apart from the sentence. */
  step: (clause: string, asWritten: boolean) => string;
  renew: (owner: string) => string;
  /** The machine's own step, when one command renews several. */
  backup: (clause: string) => string;
  closes: string;
  sshSaid: string;
}

const WORDS: ByLang<Words> = {
  en: {
    someHost: 'your remote hosts',
    what: (owner, hosts) => `The SSH certificate on ${owner} signs in to ${hosts}. Once it runs out, new sessions and tests there cannot sign in; connections opened before may work for a while.`,
    exact: (at) => `Exact time: ${at}.`,
    expired: (owner, hosts) => `The SSH certificate on ${owner} ran out, and a new SSH sign-in to ${hosts} was just refused.`,
    step: (clause) => `Please ${clause}.`,
    backup: (clause) => `Backup, for this one only: ${clause}.`,
    renew: (owner) => `Renew the SSH login credentials on ${owner}.`,
    closes: 'This letter closes itself once you are signed in again.',
    sshSaid: 'What SSH said:',
  },
  zh: {
    someHost: '你的远程主机',
    what: (owner, hosts) => `${gap(owner).trimStart()}上的 SSH 证书用来登录 ${hosts}。过期后，那里新开的会话和测试都登录不上；之前已经连上的，可能还能用一阵。`,
    exact: (at) => `准确的到期时间：${at}。`,
    expired: (owner, hosts) => `${gap(owner).trimStart()}上的 SSH 证书已过期，刚才新建 SSH 连接登录 ${hosts} 被拒绝了。`,
    step: (clause, asWritten) => (asWritten ? `请续期，做法：${clause}。` : `请${clause}。`),
    backup: (clause) => `备用，只续这一台：${clause}。`,
    renew: (owner) => `请续期${gap(owner)}上的 SSH 登录凭据。`,
    closes: '重新登录后，这封信会自己关掉。',
    sshSaid: 'SSH 的原话：',
  },
};

function namedHosts(lang: LetterLang, hosts: readonly string[], bold: boolean): string {
  if (!hosts.length) return WORDS[lang].someHost;
  return hosts.map((h) => (bold ? `**${h}**` : h)).join(lang === 'zh' ? '、' : ', ');
}

/** The turn the letter gets when the certificate has run out and a fresh sign-in fails: plain text (a thread turn reads as written). */
export function sshCertExpiredTurn(lang: LetterLang, p: { hosts: string[]; expiresAt: number; hint?: string; together?: SignInTogether; error?: string; owner?: string }): string {
  const w = WORDS[lang];
  const owner = machineLabel(lang, p.owner ?? yourMachine());
  const step = hintStep(p.hint);
  const one = p.together;
  const todo = one ? w.step(togetherClause(lang, one, false), false) : step ? w.step(stepClause(lang, step, owner, false), 'words' in step) : w.renew(owner);
  const lines = [
    `${w.expired(owner, namedHosts(lang, p.hosts, false))}${lang === 'zh' ? '' : ' '}${todo}`,
    ...(one?.steps.length ? [one.steps.map((s, i) => `${i + 1}. ${s.replace(/`/g, '')}`).join('\n')] : []),
    ...(one?.note ? [one.note.replace(/`/g, '')] : []),
    ...(one && step ? [w.backup(stepClause(lang, step, owner, false))] : []),
    w.exact(fixedTimeWords(lang, p.expiresAt)),
  ];
  if (p.error) lines.push(`${w.sshSaid} ${p.error.replace(/\s+/g, ' ').slice(0, 300)}`);
  lines.push(w.closes);
  return lines.join('\n\n');
}

/** Why its letter needs nobody any more: the sweep's words, and the alert's when it settles it (store.ts archiveAlertLetter). */
export const SSH_CERT_DONE: ByLang<string> = {
  en: 'The certificate is renewed (or its hosts left Settings): nothing waits on this letter any more.',
  zh: '证书已续期（或相关主机已从设置里移除），这封信不用再处理了。',
};

export const SSH_CERT_EXPIRY = letterKind<SshCertExpiryParams>({
  id: 'ssh-cert-expiry',
  type: 'review',
  callers: ['src/core/hosts/ssh-cert-expiry-alert.ts'],
  marked: true,
  render: (lang, { hosts, expiresAt, now, hint, together, expired, error, owner }) => {
    const w = WORDS[lang];
    const step = hintStep(hint);
    const signed = certSignedAt(expiresAt);
    const machine: SignInMachine = { name: machineLabel(lang, owner ?? yourMachine()), own: true, runsOut: [{ kind: 'ssh-certificate', at: expiresAt, ...(signed !== undefined ? { signed } : {}) }], ...(step ? { step } : {}), ...(together ? { together } : {}) };
    const clock: LetterClock = { now: expired ? Math.max(now, expiresAt) : now };
    const details = [w.what(machine.name, namedHosts(lang, hosts, true))];
    if (expired && error) details.push(`${w.sshSaid} ${error.replace(/\s+/g, ' ').slice(0, 300)}`);
    return { subject: signInTitle(lang, [machine], clock), markdown: `${signInSteps(lang, [machine], clock)}${STEPS_END}${details.join('\n\n')}` };
  },
  samples: [
    { hosts: ['Dev box'], expiresAt: Date.UTC(2026, 10, 4, 15, 52), now: Date.UTC(2026, 10, 4, 12, 50), hint: 'run your login command' },
    { hosts: ['Dev box', 'Build host', 'GPU box'], expiresAt: Date.UTC(2026, 10, 4, 15, 52), now: Date.UTC(2026, 10, 4, 15, 20) },
    { hosts: ['Dev box', 'Build host'], expiresAt: Date.UTC(2026, 10, 10, 16, 4), now: Date.UTC(2026, 10, 10, 16, 5), expired: true, error: 'Permission denied (publickey).' },
    { hosts: ['Dev box'], expiresAt: Date.UTC(2026, 10, 4, 15, 52), now: Date.UTC(2026, 10, 4, 12, 50), hint: 'run your login command', together: { run: 'login-all', on: 'your Mac', names: ['your Mac', 'Dev box'], steps: ['Touch your key.'] } },
  ],
  // ssh-cert-expiry-alert.ts archives it once a renewed certificate is in place, or its hosts left
  // Settings; a letter open again after that (an agent's turn on it) is settled here.
  matter: { signIn: 'the Mac certificate warning carries credentialAsk (this machine, ssh-certificate, its expiry): an open letter about this machine\'s sign-in, from any sender, takes it' },
  stillNeeded: heldByAlert('cert', ['hostAuth'], SSH_CERT_DONE, { host: '__local__', kinds: ['ssh-certificate'] }),
});
