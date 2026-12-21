/**
 * "Your Mac's battery is at 14%: plug it in": the Mac runs on battery and is near the charge where
 * macOS puts it to sleep (battery-alert.ts). Walnut on it stops there, so the user hears it before.
 * One letter per episode, marked `mac-battery-low:<episode>`; its phone notification and the second
 * one near empty are sent by the alert itself (they go out through quiet: push/quiet-hold.ts).
 * On power that does not keep up (a charger too weak for the load) the words say so: a stronger
 * charger, not "plug it in".
 */
import type { ByLang, LetterLang } from './languages.js';
import { heldByAlert } from './alert-held.js';
import { letterKind } from './kind.js';

export type BatteryLevel = 'low' | 'critical';

export interface MacBatteryLowParams {
  pct: number;
  /** macOS's estimate of the minutes left; absent when it has none. */
  remainingMin?: number;
  /** Plugged in, and the charge still falls or does not rise: the power does not keep up. */
  weakPower?: boolean;
}

interface Words {
  subject: (pct: number) => string;
  stops: string;
  left: (min: string) => string;
  noEstimate: string;
  archives: string;
  pushLow: (pct: number) => string;
  pushCritical: (pct: number) => string;
  pushBody: (left: string) => string;
  pushCriticalBody: string;
  pushRepeat: (pct: number) => string;
  pushRepeatBody: string;
  weakSubject: (pct: number) => string;
  weakStops: string;
  weakArchives: string;
  pushWeak: (pct: number) => string;
  pushWeakBody: string;
}

function minutes(lang: LetterLang, min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (lang === 'zh') return h > 0 ? `${h} 小时 ${m} 分钟` : `${m} 分钟`;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

const WORDS: ByLang<Words> = {
  en: {
    subject: (pct) => `Your Mac's battery is at ${pct}%: plug it in`,
    stops: 'The Mac runs on battery, and macOS puts it to sleep at about 1%. Walnut on it stops then: its scheduled jobs, alerts and sessions wait until the Mac is plugged in and back.',
    left: (min) => `macOS estimates about ${min} left.`,
    noEstimate: 'macOS has no estimate of the time left yet.',
    archives: 'This letter archives itself once the Mac is on power.',
    pushLow: (pct) => `Mac battery at ${pct}%: plug it in`,
    pushCritical: (pct) => `Mac battery at ${pct}%: it stops in minutes`,
    pushBody: (left) => `At about 1% it goes to sleep and Walnut on it stops.${left ? ` ${left}` : ''}`,
    pushCriticalBody: 'Plug it in now, or Walnut on it stops when it goes to sleep.',
    pushRepeat: (pct) => `Mac battery at ${pct}%: still not plugged in`,
    pushRepeatBody: 'At about 1% it goes to sleep and Walnut on it stops.',
    weakSubject: (pct) => `Your Mac is plugged in but its battery is not charging (${pct}%)`,
    weakStops: 'The power it is plugged into does not keep up with it: the charge is not rising. macOS still puts it to sleep at about 1% while plugged in, and Walnut on it stops then. Plug it into a stronger charger (the one that came with it), or let it do less until it charges.',
    weakArchives: 'This letter archives itself once the Mac charges.',
    pushWeak: (pct) => `Mac at ${pct}%: plugged in but not charging`,
    pushWeakBody: 'The charger is too weak for it: use a stronger one. At about 1% it goes to sleep and Walnut on it stops.',
  },
  zh: {
    subject: (pct) => `Mac 电量只剩 ${pct}%，请接上电源`,
    stops: '这台 Mac 正在用电池，电量到 1% 左右 macOS 会让它睡眠，Mac 上的 Walnut 也随之停下：定时任务、告警和会话都要等它接上电源醒来后才继续。',
    left: (min) => `macOS 估计还能用 ${min} 左右。`,
    noEstimate: 'macOS 暂时还没估出剩余时间。',
    archives: '接上电源后这封信会自动归档。',
    pushLow: (pct) => `Mac 电量 ${pct}%，请接上电源`,
    pushCritical: (pct) => `Mac 电量 ${pct}%，几分钟内就会停`,
    pushBody: (left) => `到 1% 左右会睡眠，Mac 上的 Walnut 随之停下。${left}`,
    pushCriticalBody: '现在接上电源，不然它睡眠后 Mac 上的 Walnut 会停下。',
    pushRepeat: (pct) => `Mac 电量 ${pct}%，还没接上电源`,
    pushRepeatBody: '到 1% 左右会睡眠，Mac 上的 Walnut 随之停下。',
    weakSubject: (pct) => `Mac 插着电源，电量却没在涨（${pct}%）`,
    weakStops: '它插着的电源功率不够：电量没有往上涨。插着电时电量到 1% 左右，macOS 照样会让它睡眠，Mac 上的 Walnut 也随之停下。请换一个功率更大的充电器（比如它原配的那个），或者先让它少干点活，等电量涨起来。',
    weakArchives: 'Mac 开始充进电后，这封信会自动归档。',
    pushWeak: (pct) => `Mac 电量 ${pct}%：插着电但没在充`,
    pushWeakBody: '充电器功率不够，请换一个功率更大的。到 1% 左右它会睡眠，Mac 上的 Walnut 随之停下。',
  },
};

/** The phone notification for a level, in the user's language. */
export function batteryPushWords(lang: LetterLang, level: BatteryLevel, p: MacBatteryLowParams, opts: { repeat?: boolean; weak?: boolean } = {}): { title: string; body: string } {
  const w = WORDS[lang];
  if (opts.weak) return { title: w.pushWeak(p.pct), body: w.pushWeakBody };
  if (opts.repeat) return { title: w.pushRepeat(p.pct), body: w.pushRepeatBody };
  if (level === 'critical') return { title: w.pushCritical(p.pct), body: w.pushCriticalBody };
  return { title: w.pushLow(p.pct), body: w.pushBody(p.remainingMin ? w.left(minutes(lang, p.remainingMin)) : '') };
}

/** Why its letter needs nobody any more: the sweep's words, and the alert's when it settles it (store.ts archiveAlertLetter). */
export const MAC_BATTERY_DONE: ByLang<string> = {
  en: 'The Mac is on power again: nothing waits on this letter any more.',
  zh: 'Mac 已经接上电源，这封信不用再处理了。',
};

/** The alert's one turn in another sender's letter its send joined, once its episode ends (store.ts archiveAlertLetter). */
export const MAC_BATTERY_JOINED_OVER: ByLang<string> = {
  en: "Walnut's low battery warning in this letter is over: the Mac is on power or charged again.",
  zh: 'Walnut \u5728\u8fd9\u5c01\u4fe1\u91cc\u7684\u4f4e\u7535\u91cf\u63d0\u9192\u5df2\u7ed3\u675f\uff1aMac \u5df2\u63a5\u4e0a\u7535\u6e90\u6216\u7535\u91cf\u56de\u5347\u3002',
};

export const MAC_BATTERY_LOW = letterKind<MacBatteryLowParams>({
  id: 'mac-battery-low',
  type: 'review',
  callers: ['src/core/battery-alert.ts'],
  marked: true,
  render: (lang, p) => {
    const w = WORDS[lang];
    if (p.weakPower) return { subject: w.weakSubject(p.pct), markdown: [w.weakStops, w.weakArchives].join('\n\n') };
    const left = p.remainingMin ? w.left(minutes(lang, p.remainingMin)) : w.noEstimate;
    return { subject: w.subject(p.pct), markdown: [w.stops, left, w.archives].join('\n\n') };
  },
  samples: [{ pct: 14, remainingMin: 31 }, { pct: 15 }, { pct: 9, remainingMin: 75 }, { pct: 4, weakPower: true }],
  // battery-alert.ts archives it once the Mac is on power; one open again after that is settled here.
  // An agent's letter about the Mac's battery (2026-12-21: "the Mac's battery is at 5%, change the charger") takes the alert's words as a turn.
  matter: {
    // The Mac's battery, and its state now: a level, low, a charger, plugging in (not "battery health").
    same: (l) => {
      const t = `${l.subject}\n${l.textPreview}`;
      return /\bbattery\b|\u7535\u91cf|\u7535\u6c60/iu.test(t) && /\bmac\b|\u672c\u673a|\u8fd9\u53f0/iu.test(t)
        && /(?<![\d.])(?:[0-9]|1[0-9]|20)\s*%|\b(?:low|empty|dying|plug|charger|charging)\b|\u5145\u7535|\u63a5\u4e0a\u7535\u6e90|\u6ca1\u7535|\u5feb\u6ca1/iu.test(t);
    },
    samples: ['Mac \u7535\u91cf\u53ea\u5269 5%\uff0c\u63d2\u7740\u7684\u662f 18 W \u5c0f\u5145\u7535\u5668\uff0c\u9700\u8981\u4f60\u6362\u4e00\u4e2a', 'The Mac\'s battery is at 5% and its charger is too weak: please change it'],
  },
  stillNeeded: heldByAlert('battery', [], MAC_BATTERY_DONE),
});
