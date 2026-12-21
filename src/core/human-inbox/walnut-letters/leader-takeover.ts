/**
 * "<machine> took over the lead of Walnut from <machine>": the leader switch's automatic takeover
 * (docs/reference/leader-switch.md, "Automatic takeover") made this machine the leader with its standby
 * copy, so what the old leader wrote after that copy's moment is not here. The person hears it at once,
 * on the phone as every letter (push/letter-push.ts): which machine took over, and from which moment
 * the copy is. Sent once per takeover by the new leader once it leads (leader/switch/takeover-settle.ts),
 * marked `leader-takeover:<takeover id>`. Walnut Health lists the old leader's tail once it is back.
 */
import type { ByLang } from './languages.js';
import { letterKind } from './kind.js';

export interface LeaderTakeoverParams {
  /** The machine that leads now, and the one it took over from (leader_switch.machines ids). */
  to: string;
  from: string;
  /** The copy's moment, as the old leader's clock stamped it (ISO), or '' when unknown. */
  takenAt: string;
  /** How far behind the copy may be, as the takeover proved it (ms); absent: not known. */
  behindAtMostMs?: number
  /** A person took over past the proof (walnut leader takeover --accept-behind). */
  byHand?: boolean;
  /** How long the old permission had run out when the takeover began (ms). */
  goneForMs: number;
}

interface Words {
  subject: (to: string, from: string) => string;
  what: (to: string, from: string, gone: string) => string;
  copy: (at: string) => string;
  copyUnknown: string;
  proven: (s: number) => string;
  byHand: string;
  behindUnknown: string;
  after: (from: string) => string;
}

const moment = (iso: string) => (Number.isFinite(Date.parse(iso)) ? `${new Date(iso).toISOString().slice(0, 19).replace('T', ' ')} UTC` : '')
const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000))

const WORDS: ByLang<Words> = {
  en: {
    subject: (to, from) => `${to} took over the lead of Walnut from ${from}`,
    what: (to, from, gone) => `${from} stopped answering (its write permission had run out for ${gone} min), so **${to}** now leads with its standby copy.`,
    copy: (at) => `The copy stops at **${at}** (by the old leader's clock): what was written after that is not here.`,
    copyUnknown: 'The moment the copy stops at is not known: what was written after it is not here.',
    proven: (s) => `It was proven at most ${s} s behind when the takeover began.`,
    byHand: 'It was taken over by hand, past the proof of how far behind the copy is.',
    behindUnknown: 'How far behind the copy was is not known.',
    after: (from) => `What ${from} wrote after the copy stays on ${from}, saved apart and never merged here; Walnut Health lists it once ${from} is back. A send it may have begun is never sent again.`,
  },
  zh: {
    subject: (to, from) => `${to} 接手了 Walnut 的 leader（原来是 ${from}）`,
    what: (to, from, gone) => `${from} 不再响应（它的写权限已过期 ${gone} 分钟），所以 **${to}** 用它的候补副本接着当 leader。`,
    copy: (at) => `副本停在 **${at}**（按旧 leader 的时钟）：这之后写的内容不在这里。`,
    copyUnknown: '不知道副本停在哪一刻：那之后写的内容不在这里。',
    proven: (s) => `接管开始时已证明副本最多落后 ${s} 秒。`,
    byHand: '这次是有人手动接管的，越过了"副本落后多少"的证明。',
    behindUnknown: '不知道副本当时落后多少。',
    after: (from) => `${from} 在副本之后写的内容留在 ${from} 上，另存一份，不会合并到这里；${from} 回来后，Walnut Health 会列出来。它可能已开始的发送永远不会再发一次。`,
  },
}

export const LEADER_TAKEOVER = letterKind<LeaderTakeoverParams>({
  id: 'leader-takeover',
  type: 'review',
  callers: ['src/core/leader/switch/takeover-settle.ts'],
  marked: true,
  render: (lang, p) => {
    const w = WORDS[lang]
    const at = moment(p.takenAt)
    return {
      subject: w.subject(p.to, p.from),
      markdown: [
        w.what(p.to, p.from, String(minutes(p.goneForMs))),
        at ? w.copy(at) : w.copyUnknown,
        p.byHand ? w.byHand : p.behindAtMostMs !== undefined ? w.proven(Math.round(p.behindAtMostMs / 1000)) : w.behindUnknown,
        w.after(p.from),
      ].join('\n\n'),
    }
  },
  samples: [
    { to: 'machine-b', from: 'machine-a', takenAt: '2026-11-29T10:01:55.686Z', behindAtMostMs: 65_000, goneForMs: 600_000 },
    { to: 'machine-b', from: 'machine-a', takenAt: '', goneForMs: 30_000, byHand: true },
    { to: 'machine-b', from: 'machine-a', takenAt: '2026-11-29T10:01:55.686Z', goneForMs: 30_000 },
  ],
  matter: { none: 'one report per takeover, by its op key; only the new leader knows of the takeover' },
  stillNeeded: { none: 'a report of a takeover that happened: nothing to settle; the old leader\'s tail is listed in Walnut Health' },
})
