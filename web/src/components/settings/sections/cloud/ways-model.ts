/**
 * Settings › Phones & Cloud, top of the pane: how the phone reaches Walnut right
 * now, and the four ways a device can reach it: three from away (cloud companion,
 * Tailscale, a tunnel that gives it an HTTPS address) and this Mac's own address on the
 * same Wi-Fi, each with what it is, when to use it, whether it is on, and how to turn it on. Pure, so every state is
 * unit-tested (tests/web/devices-ways-model.test.ts) apart from the React pane.
 *
 * The server knows which credential a phone last used (this Mac's own, or the
 * cloud companion's) and when, not which network it came over: a use of this
 * Mac's credential is "directly" (Wi-Fi, or Tailscale while it runs).
 */
import { timeAgo } from '@/utils/time';
import type { ExposeStatus } from './browser-access-status';
import type { PairTargetKind } from './usePairDevice';
import { TUNNEL_TITLE, tunnelSubtitle, type TunnelName } from './tunnel-name';
import { localHostLabel, localHostWords } from '@/utils/host-display-label';

export type WayId = 'cloud' | 'tailscale' | 'browser' | 'wifi';
export type WayDot = 'on' | 'off' | 'warn';

/** One credential of a phone: this Mac's (`lan`) or the companion's (`cloud`). */
export interface PhoneUse {
  name: string;
  via: 'lan' | 'cloud';
  lastUsedAt?: string;
}

export interface WaysInput {
  listState: 'loading' | 'ready' | 'failed';
  /** Every phone credential, both halves; simulators, Macs and browsers left out. */
  phoneUses: readonly PhoneUse[];
  targets: readonly { kind: PairTargetKind; origin: string }[];
  cloudError: string | null;
  cloudUnpaired: boolean;
  /** A companion exists, but this caller is not this Mac, so its half is not shown here. */
  cloudWithheld?: boolean;
  /** GET /api/devices `tailscale`; absent from an older server. */
  tailscale?: { installed: boolean; running: boolean };
  /** Set when `tailscale` is an earlier probe's answer: when it was probed (ISO). */
  tailscaleAsOf?: string | null;
  /** GET /api/expose `status`; null while it loads, 'failed' when it could not be read. */
  expose: ExposeStatus | null | 'failed';
  /** What the tunnel way is called: a plugin's tunnel names it after itself; null while not known (tunnel-name.ts). */
  linkName?: TunnelName | null;
  now?: number;
}

export interface NowLine {
  tone: 'ok' | 'warn' | 'none';
  title: string;
  /** "iphone → Cloud companion → This Mac", when a phone has connected. */
  hops?: string[];
  detail: string;
}

export interface Way {
  id: WayId;
  title: string;
  what: string;
  dot: WayDot;
  /** Short state word on the card's corner. */
  tag: string;
  status: string;
  inUse: boolean;
  /** The card's button: open this way's settings below, or set it up. */
  action: { label: string; primary: boolean };
}

const host = (origin: string) => origin.replace(/^https?:\/\//, '').replace(/\/+$/, '');

/** The phone credential used most recently, if any was ever used. */
export function latestUse(uses: readonly PhoneUse[]): PhoneUse | null {
  let best: PhoneUse | null = null;
  for (const u of uses) {
    if (!u.lastUsedAt) continue;
    if (!best || u.lastUsedAt > best.lastUsedAt!) best = u;
  }
  return best;
}

function cloudWay(i: WaysInput, inUse: boolean): Way {
  const target = i.targets.find((t) => t.kind === 'cloud');
  const base = {
    id: 'cloud' as const,
    title: 'Cloud companion',
    what: `A small server of yours in the cloud. Your phone talks to it, and it talks to ${localHostWords()}.`,
    inUse,
  };
  if (i.cloudError) {
    return { ...base, dot: 'warn', tag: 'Not answering', status: "Set up, but it isn't answering right now.", action: { label: 'Settings', primary: false } };
  }
  if (i.cloudWithheld) {
    return { ...base, dot: 'on', tag: 'On', status: 'Set up; its details show only on the Mac itself.', action: { label: 'Settings', primary: false } };
  }
  if (target) {
    return { ...base, dot: 'on', tag: inUse ? 'In use' : 'On', status: `On at ${host(target.origin)}`, action: { label: 'Settings', primary: false } };
  }
  if (i.cloudUnpaired) {
    return { ...base, dot: 'off', tag: 'Off', status: `${localHostLabel()} is no longer paired with it.`, action: { label: 'Settings', primary: false } };
  }
  return { ...base, dot: 'off', tag: 'Off', status: 'Not set up.', action: { label: 'Set up', primary: true } };
}

function tailscaleWay(i: WaysInput): Way {
  const way = tailscaleWayNow(i);
  // An earlier probe's answer, shown until a fresh one lands: say how old it is.
  if (!i.tailscale || !i.tailscaleAsOf) return way;
  const ago = timeAgo(i.tailscaleAsOf, { long: true, now: i.now });
  return ago ? { ...way, status: `${way.status} (as of ${ago})` } : way;
}

function tailscaleWayNow(i: WaysInput): Way {
  const here = localHostWords();
  const base = {
    id: 'tailscale' as const,
    title: 'Tailscale',
    what: `A private network between ${here} and your phone. The phone talks to ${here} directly.`,
    inUse: false,
  };
  const ts = i.tailscale;
  // The server leaves the field out until its first probe answers (and an older one always).
  if (!ts) return { ...base, dot: 'off', tag: '', status: 'Checking...', action: { label: 'Settings', primary: false } };
  if (ts.running) {
    // Running without a tailnet address: the phone cannot come in over it yet.
    if (!i.targets.some((t) => t.kind === 'tailnet')) {
      return { ...base, dot: 'warn', tag: 'Not ready', status: `Running, but ${here} has no tailnet address yet.`, action: { label: 'Settings', primary: false } };
    }
    return { ...base, dot: 'on', tag: 'On', status: `On; ${here} is on your tailnet.`, action: { label: 'Settings', primary: false } };
  }
  if (ts.installed) {
    return { ...base, dot: 'warn', tag: 'Off', status: `Installed on ${here}, not running.`, action: { label: 'Set up Tailscale', primary: true } };
  }
  return { ...base, dot: 'off', tag: 'Off', status: `Not installed on ${here}.`, action: { label: 'Set up Tailscale', primary: true } };
}

function browserWay(i: WaysInput): Way {
  const base = {
    id: 'browser' as const,
    // Not known yet (null): no name rather than one that changes a moment later (tunnel-name.ts).
    title: i.linkName === null ? '' : i.linkName?.title ?? TUNNEL_TITLE,
    what: i.linkName === null
      ? 'An HTTPS address that opens this Walnut in any browser, from anywhere, after you sign in.'
      : tunnelSubtitle(i.linkName ?? { title: TUNNEL_TITLE, plugin: null }),
    inUse: false,
  };
  const s = i.expose;
  const settings = { label: 'Settings', primary: false };
  if (s === null) return { ...base, dot: 'off', tag: '', status: 'Checking...', action: settings };
  if (s === 'failed') return { ...base, dot: 'warn', tag: '', status: "Couldn't read the tunnel's state.", action: settings };
  const through = s.providerTitle ? ` through ${s.providerTitle}` : '';
  const where = s.runsOn ? `, runs on ${s.runsOn.label}` : '';
  switch (s.state) {
    case 'connected':
      return { ...base, dot: 'on', tag: 'On', status: `Connected${through}${where}.`, action: settings };
    case 'starting':
    case 'retrying':
      return { ...base, dot: 'warn', tag: 'Connecting', status: `Connecting${through}...`, action: settings };
    case 'needs-sign-in':
      return { ...base, dot: 'warn', tag: 'Needs you', status: `Waiting for you to sign in${through}.`, action: settings };
    case 'missing':
    case 'unavailable':
      return { ...base, dot: 'warn', tag: 'Off', status: 'Its tunnel tool is missing on this machine.', action: settings };
    case 'off':
    default:
      return { ...base, dot: 'off', tag: 'Off', status: s.enabled ? 'Off.' : 'Not turned on.', action: { label: 'Set up', primary: true } };
  }
}

/**
 * This Mac on the same Wi-Fi: its own address on the network, nothing to set up. A phone
 * paired here, or a browser signed in with a code, opens Walnut straight from this Mac
 * (plain http, so only on a network the user trusts).
 */
function wifiWay(i: WaysInput): Way {
  const lan = i.targets.find((t) => t.kind === 'lan');
  const base = {
    id: 'wifi' as const,
    title: 'Same Wi-Fi',
    what: `${localHostLabel()}'s own address on your home network. A phone or computer on the same Wi-Fi opens Walnut straight from ${localHostWords()}.`,
    inUse: false,
    action: { label: 'Settings', primary: false },
  };
  if (i.listState === 'loading') return { ...base, dot: 'off', tag: '', status: 'Checking...' };
  if (lan) return { ...base, dot: 'on', tag: 'On', status: `${localHostLabel()} is at ${host(lan.origin)} on this network.` };
  return { ...base, dot: 'warn', tag: 'No address', status: `${localHostLabel()}'s address on the network can't be detected right now.` };
}

function nowLine(i: WaysInput, cloud: Way, tailscale: Way): NowLine {
  if (i.listState === 'loading') return { tone: 'none', title: 'Checking how your phone reaches Walnut...', detail: '' };
  if (i.listState === 'failed') return { tone: 'warn', title: "Couldn't load your phones", detail: 'The list of paired phones did not load; reopen this page to try again.' };
  if (i.phoneUses.length === 0) {
    // Pairing lives in each way's tab (device-scope.ts): the companion's when there is one, else Wi-Fi's.
    const awayTab = i.targets.some((t) => t.kind === 'cloud');
    return {
      tone: 'none', title: 'No phone is paired yet',
      detail: awayTab ? 'Pair one on the Cloud companion tab: scan its QR code with the Walnut app.' : 'Pair one on the Same Wi-Fi tab: scan its QR code with the Walnut app.',
    };
  }
  // The companion's half of the list is missing (it did not answer, or it is shown
  // only on the Mac itself): whatever this Mac saw last may not be the newest use.
  if (i.cloudError) {
    return {
      tone: 'warn',
      title: "Can't tell how your phone reaches Walnut right now",
      detail: `The cloud companion isn't answering, so the phones it knows are missing here. At home on the same Wi-Fi the app still reaches ${localHostWords()} directly.`,
    };
  }
  const last = latestUse(i.phoneUses);
  if (!last) {
    if (i.cloudWithheld) return { tone: 'none', title: 'Your phones are listed on the Mac itself', detail: 'Open these settings on the Mac to see how each phone connects.' };
    return { tone: 'none', title: "Your phone hasn't connected yet", detail: 'Open the Walnut app on it once after pairing.' };
  }
  const seen = timeAgo(last.lastUsedAt!, { long: true, now: i.now });
  const here = localHostWords();
  const hereLabel = localHostLabel();
  if (last.via === 'cloud') {
    return {
      tone: 'ok',
      title: `${last.name} reaches Walnut through the cloud companion`,
      hops: [last.name, 'Cloud companion', hereLabel],
      detail: `Last seen ${seen}. Works anywhere, even while ${here} sleeps.`,
    };
  }
  const how = tailscale.dot === 'on' ? 'on the same Wi-Fi or over Tailscale' : 'on the same Wi-Fi';
  const away = cloud.dot === 'on' || tailscale.dot === 'on';
  // The companion's phones are not shown here, so a newer use through it may exist.
  if (i.cloudWithheld) {
    return { tone: 'ok', title: `${last.name} reached ${here} directly`, hops: [last.name, hereLabel], detail: `Last seen here ${seen}. Uses through the cloud companion show only on the Mac itself.` };
  }
  return {
    tone: away ? 'ok' : 'warn',
    title: `${last.name} reaches ${here} directly`,
    hops: [last.name, hereLabel],
    detail: away
      ? `Last seen ${seen}, ${how}.`
      : `Last seen ${seen}, ${how}. Away from home it can't reach Walnut until the cloud companion or Tailscale is on.`,
  };
}

export function deriveWays(i: WaysInput): { now: NowLine; ways: Way[] } {
  const last = latestUse(i.phoneUses);
  const cloud = cloudWay(i, last?.via === 'cloud' && !i.cloudError);
  const tailscale = tailscaleWay(i);
  return { now: nowLine(i, cloud, tailscale), ways: [cloud, tailscale, browserWay(i), wifiWay(i)] };
}

/** The Devices tab's own line, in the shape of a way's (what it is; when to use each tab is its hint, PhonesCloudTabs TAB_HINT). */
export const DEVICES_INTRO = {
  what: 'Every phone, browser and Walnut extension that can open Walnut. Remove a phone or sign a browser out here.',
} as const;

/**
 * Which tab Phones & Cloud opens on: the way the phone last came in through, else
 * a way for the phone that is on, else a companion that is set up but not answering
 * (its tab says so), else Devices (nothing set up for away: the phone reaches this
 * Mac on Wi-Fi, or none is paired yet; its list links each way's pairing). Null while the list loads. The tunnel
 * is for browsers, not the phone, so it is never the landing; nor is Same Wi-Fi, which is
 * on whenever this Mac has an address and says nothing about how the phone gets in from away.
 */
export function landingWay(i: Pick<WaysInput, 'listState' | 'cloudError'>, ways: readonly Way[]): WayId | 'devices' | null {
  if (i.listState === 'loading') return null;
  if (i.listState === 'failed') return 'devices';
  const phoneWays = ways.filter((w) => w.id !== 'browser' && w.id !== 'wifi');
  const pick = phoneWays.find((w) => w.inUse) ?? phoneWays.find((w) => w.dot === 'on');
  if (pick) return pick.id;
  return i.cloudError ? 'cloud' : 'devices';
}

/**
 * Whether Phones & Cloud may still move the address to its landing tab: only while the
 * address names Phones & Cloud itself. A tab picked while the list was loading wins over
 * the landing that the list's answer brings (the landing's replace ran after the pick).
 */
export function landingMayReplace(currentHash: string, paneId: string): boolean {
  return currentHash === '' || currentHash === '#' || currentHash === `#${paneId}`;
}

/**
 * Whether the landing may move the address now: no press on Phones & Cloud's bar is down, and the
 * address still names Phones & Cloud itself (landingMayReplace). Both as they are when the move
 * runs: the effect that moves can be one a render scheduled before the press, run by React only as
 * the press goes down, and that render's own state still says no press (2026-12-14: the move then
 * swapped the pane under the press, and the tab pressed never opened).
 */
export function landingMayMove(currentHash: string, paneId: string, pressing: boolean): boolean {
  return !pressing && landingMayReplace(currentHash, paneId);
}

/**
 * At a press on Phones & Cloud's own bar: the address to take the landing's move back to, or null
 * to leave it. A router navigation renders in a transition, so for a moment after the landing
 * moved, the address names the landed tab while this bar is still the one on screen. A press then
 * has the pane swapped under it before its release: the landed tab's bar is drawn lower (the
 * "Your Walnut runs on" line sits above it), the release comes up off the tab it went down on, no
 * tab opens, and the landing wins over the person's pick (2026-12-14, browser-access-tunnel.spec.ts:
 * Tunnel pressed, All devices opened). Taken back, the address names Phones & Cloud again, this
 * bar stays under the press, and its click opens its tab; with no click, the landing moves again
 * once the press ends. `movedTo`: the tab the landing moved to, null when it has not moved.
 * Guard: tests/web/phones-cloud-landing-press.test.ts (every order of answer, press and render).
 */
export function landingTakeBackAtPress(currentHash: string, movedTo: string | null, paneId: string): string | null {
  return movedTo !== null && currentHash === `#${movedTo}` ? `#${paneId}` : null;
}
