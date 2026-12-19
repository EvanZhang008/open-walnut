/**
 * "Your Mac's battery is at 14%: plug it in": the Mac runs on battery and is near the charge where
 * macOS puts it to sleep (battery-alert.ts). Walnut on it stops there, so the user hears it before.
 * One letter per episode, marked `mac-battery-low:<episode>`; its phone notification and the second
 * one near empty are sent by the alert itself (they go out through quiet: push/quiet-hold.ts).
 */
import type { ByLang, LetterLang } from './languages.js';
import { heldByAlert } from './alert-held.js';
import { letterKind } from './kind.js';

export type BatteryLevel = 'low' | 'critical';

export interface MacBatteryLowParams {
  pct: number;
  /** macOS's estimate of the minutes left; absent when it has none. */
  remainingMin?: number;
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
  },
};

/** The phone notification for a level, in the user's language. */
export function batteryPushWords(lang: LetterLang, level: BatteryLevel, p: MacBatteryLowParams, opts: { repeat?: boolean } = {}): { title: string; body: string } {
  const w = WORDS[lang];
  if (opts.repeat) return { title: w.pushRepeat(p.pct), body: w.pushRepeatBody };
  if (level === 'critical') return { title: w.pushCritical(p.pct), body: w.pushCriticalBody };
  return { title: w.pushLow(p.pct), body: w.pushBody(p.remainingMin ? w.left(minutes(lang, p.remainingMin)) : '') };
}

export const MAC_BATTERY_LOW = letterKind<MacBatteryLowParams>({
  id: 'mac-battery-low',
  type: 'review',
  callers: ['src/core/battery-alert.ts'],
  marked: true,
  render: (lang, p) => {
    const w = WORDS[lang];
    const left = p.remainingMin ? w.left(minutes(lang, p.remainingMin)) : w.noEstimate;
    return { subject: w.subject(p.pct), markdown: [w.stops, left, w.archives].join('\n\n') };
  },
  samples: [{ pct: 14, remainingMin: 31 }, { pct: 15 }, { pct: 9, remainingMin: 75 }],
  // battery-alert.ts archives it once the Mac is on power; one open again after that is settled here.
  stillNeeded: heldByAlert('battery', [], {
    en: 'The Mac is on power again: nothing waits on this letter any more.',
    zh: 'Mac 已经接上电源，这封信不用再处理了。',
  }),
});
