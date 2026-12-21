/**
 * "macOS is blocking Walnut from your local network": macOS refuses every connection Walnut makes
 * to a local-network address (hosts/local-network-alert.ts). Only the user can lift that, in System
 * Settings. One letter per episode, marked `local-network-blocked:<episode>`.
 */
import type { ByLang } from './languages.js';
import { heldByAlert } from './alert-held.js';
import { letterKind } from './kind.js';
import { pointInTime } from '../../time-words.js';

export interface LocalNetworkBlockedParams {
  /** When Walnut first saw the block (epoch ms), shown in this server's local time. */
  firstSeenAt: number;
  /**
   * The entry macOS lists for the blocked program in Local Network: "Walnut" when the server runs
   * under Walnut.app (the app started it, or the deploy ran it through the session host), else the
   * file's own name (`walnut-darwin-arm64`), which is its own row there. Absent = "Walnut".
   */
  program?: string;
}

interface Words {
  subject: string;
  cannot: string;
  fix: (program: string) => string;
  cause: string;
  causeOwn: (program: string) => string;
  seen: (when: string) => string;
}

const WORDS: ByLang<Words> = {
  en: {
    subject: 'macOS is blocking Walnut from your local network',
    cannot: 'Walnut cannot reach machines on this Mac\'s local network. SSH hosts at local addresses fail with "No route to host", and machines joined to Walnut fall back to the slower relay.',
    fix: (p) => p === 'Walnut'
      ? 'To fix it, open **System Settings > Privacy & Security > Local Network** and turn on Walnut. If two Walnut entries are listed, turn on both.'
      : `To fix it, open **System Settings > Privacy & Security > Local Network** and turn on **${p}**: Walnut's server runs as that program here, not under Walnut.app.`,
    cause: 'The usual cause: a copy of Walnut.app was opened or registered under another name and shares Walnut\'s program, or a Local Network prompt was answered "Don\'t Allow".',
    causeOwn: (p) => `The usual cause: macOS asked whether **${p}** may find devices on local networks and the answer was "Don't Allow".`,
    seen: (when) => `Walnut first saw this at ${when}. This letter archives itself once Walnut reaches the local network again, or after a day with no sign of the block.`,
  },
  zh: {
    subject: 'macOS 阻止了 Walnut 访问你的局域网',
    cannot: 'Walnut 连不上这台 Mac 所在局域网里的机器：本地地址上的 SSH 主机会报 "No route to host"，加入 Walnut 的机器会改走较慢的中转。',
    fix: (p) => p === 'Walnut'
      ? '解决办法：打开**系统设置 > 隐私与安全性 > 本地网络**，把 Walnut 打开。如果列出了两个 Walnut，两个都打开。'
      : `解决办法：打开**系统设置 > 隐私与安全性 > 本地网络**，把 **${p}** 打开：这台 Mac 上 Walnut 的服务器是以这个程序运行的，不在 Walnut.app 名下。`,
    cause: '常见原因：有一份 Walnut.app 的副本以别的名字打开或注册过，和 Walnut 共用同一个程序；或者某次本地网络提示被点了"不允许"。',
    causeOwn: (p) => `常见原因：macOS 问过是否允许 **${p}** 查找本地网络上的设备，当时选了"不允许"。`,
    seen: (when) => `Walnut 在 ${when} 第一次发现这个问题。Walnut 重新连上局域网后，或者一天内都没再发现这个问题时，这封信会自动归档。`,
  },
};

/** "Nov 27, 2:05 PM" in this server's local time (the Mac's, so the user's own clock); a letter is kept, so never "today". */
export function letterTime(ms: number): string {
  return pointInTime(ms, { dated: true }) || '?';
}

/** Why its letter needs nobody any more: the sweep's words, and the alert's when it settles it (store.ts archiveAlertLetter). */
export const LOCAL_NETWORK_DONE: ByLang<string> = {
  en: 'Walnut reaches the local network again (or saw no block for a day): nothing waits on this letter any more.',
  zh: 'Walnut 已重新连上局域网（或一天内没再被拦），这封信不用再处理了。',
};

/** The alert's one turn in another sender's letter its send joined, once its episode ends (store.ts archiveAlertLetter). */
export const LOCAL_NETWORK_JOINED_OVER: ByLang<string> = {
  en: "Walnut's local network warning in this letter is over: Walnut reaches the local network again, or saw no block for a day.",
  zh: 'Walnut \u5728\u8fd9\u5c01\u4fe1\u91cc\u7684\u5c40\u57df\u7f51\u63d0\u9192\u5df2\u7ed3\u675f\uff1a\u5df2\u91cd\u65b0\u8fde\u4e0a\u5c40\u57df\u7f51\uff0c\u6216\u4e00\u5929\u5185\u6ca1\u518d\u88ab\u62e6\u3002',
};

export const LOCAL_NETWORK_BLOCKED = letterKind<LocalNetworkBlockedParams>({
  id: 'local-network-blocked',
  type: 'review',
  callers: ['src/core/hosts/local-network-alert.ts'],
  marked: true,
  render: (lang, { firstSeenAt, program }) => {
    const w = WORDS[lang];
    const p = program?.trim() || 'Walnut';
    return { subject: w.subject, markdown: [w.cannot, w.fix(p), p === 'Walnut' ? w.cause : w.causeOwn(p), w.seen(letterTime(firstSeenAt))].join('\n\n') };
  },
  samples: [{ firstSeenAt: Date.UTC(2026, 10, 3, 9, 30) }, { firstSeenAt: Date.UTC(2026, 10, 3, 9, 30), program: 'walnut-darwin-arm64' }],
  // local-network-alert.ts archives it once Walnut reaches the local network again, or after a day
  // with no blocked check; a letter open again after that (an agent's turn on it) is settled here.
  // Another letter about macOS blocking this Mac's local network takes the alert's words as a turn.
  matter: {
    // macOS keeping Walnut off the local network, not any letter that names it.
    same: (l) => {
      const t = `${l.subject}\n${l.textPreview}`;
      return /local[ -]network|\u672c\u5730\u7f51\u7edc|\u5c40\u57df\u7f51/iu.test(t)
        && /\b(?:block(?:s|ed|ing)?|denied|cannot|can't|no route)\b|\u963b\u6b62|\u4e0d\u8ba9|\u62e6|\u4e0d\u5141\u8bb8|\u8fde\u4e0d\u4e0a|\u8bbf\u95ee\u4e0d\u4e86/iu.test(t);
    },
    samples: ['macOS \u4e0d\u8ba9 Walnut \u8fde\u672c\u5730\u7f51\u7edc\uff0c\u8bf7\u5728\u7cfb\u7edf\u8bbe\u7f6e\u91cc\u6253\u5f00', 'macOS blocks Walnut from the local network: turn it on in System Settings'],
  },
  stillNeeded: heldByAlert('localNetwork', [], LOCAL_NETWORK_DONE),
});
