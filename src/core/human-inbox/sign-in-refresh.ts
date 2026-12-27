/**
 * Walnut's own open sign-in letters, written again for what they ask now: the title and the steps at the
 * top (walnut-letters/sign-in-words.ts). Called when a machine joins or leaves one (store.ts) and on
 * every certificate check, so "tonight at 9:33 PM" becomes "ran out" once it has (2026-12-23).
 */
import { keepStoreWork } from '../../lib/kept-work.js';
import type { LetterRecord } from './types.js';
import { credentialScopes } from './credential-ask.js';
import { openLettersShared, rewriteOpenLetter } from './store.js';
import { signInMachines } from './sign-in-round.js';
import { kindOfLetter } from './walnut-letters/registry.js';
import { walnutLetterLanguage } from './walnut-letters/languages.js';
import { hintStep, signInSteps, signInTitle, stepIn, STEPS_END, withSteps, type LetterClock, type SignInStep } from './walnut-letters/sign-in-words.js';
import { togetherReader } from './walnut-letters/sign-in-together.js';
import { loginCommandWords } from '../sign-in-ask.js';
import { isOwnMachineHost } from '../own-machine.js';
import { ownRowsOf } from '../hosts/this-machine-row.js';
import { mirrorLetterTitle } from '../notifications/letter-bridge.js';
import { log } from '../../logging/index.js';
import type { Config } from '../types.js';

function ownSignIn(letter: LetterRecord): boolean {
  const kind = kindOfLetter(letter);
  return !!kind && 'signIn' in kind.matter && !!letter.credentialAsk && letter.bodyFormat === 'markdown';
}

/**
 * The step for a machine: this one's own from Settings (config `ssh_login_hint`), another's as `said`
 * (the senders' words, the newest first) names it. `asked`: every machine the ask names.
 */
export function stepReader(config: Config, said: readonly string[], asked: readonly string[]): (host: string) => SignInStep | undefined {
  const hosts = config.hosts ?? {};
  const nameOf = (host: string) => hosts[host]?.label || host;
  const words = loginCommandWords(config.ssh_login_hint);
  // A leader switch leaves this machine its own row in config.hosts: that name is this machine too.
  const ownRows = ownRowsOf(config);
  const isOwn = (h: string) => isOwnMachineHost(h) || ownRows.includes(h);
  const own = ['Mac', 'MacBook', 'this computer', 'this machine', ...ownRows.flatMap((h) => [h, nameOf(h)])];
  const known = [...new Set([...Object.keys(hosts), ...asked])].filter((h) => !isOwn(h));
  return (host) => {
    if (isOwn(host)) return hintStep(config.ssh_login_hint);
    const names = [host, nameOf(host)];
    const others = [...own, ...known.filter((h) => h !== host).flatMap((h) => [h, nameOf(h)])].filter((n) => !names.includes(n));
    for (const text of said) { const step = stepIn(text, names, others, words); if (step) return step; }
    return undefined;
  };
}

/** The letter's title now, or null when it is not one of Walnut's own open sign-in letters. */
export async function refreshSignInLetter(id: string, clock: LetterClock = { now: Date.now() }): Promise<string | null> {
  const { getConfig } = await import('../config-manager.js');
  const [lang, config] = await Promise.all([walnutLetterLanguage().catch(() => 'en' as const), getConfig()]);
  const hosts = config.hosts ?? {};
  const nameOf = (host: string) => hosts[host]?.label || host;
  let title: string | null = null;
  const changed = await rewriteOpenLetter(id, async (letter, read) => {
    if (!ownSignIn(letter)) return null;
    const ask = letter.credentialAsk!;
    const body = await read();
    // A failed sign-in's letter names the host that refused it; with no other machine in it and no time to
    // tell, its own words say more than these.
    if (!body.includes(STEPS_END) && !ask.also?.length && !ask.folded?.length && ask.expiresAt === undefined) return null;
    // A sender's own step for its machine is in the message it joined with, the newest first.
    const said = await Promise.all(letter.thread.filter((t) => t.from === 'agent').reverse()
      .map(async (t) => (t.bodyFile ? await read(t.bodyFile).catch(() => '') : '') || t.text));
    const stepOf = stepReader(config, said, credentialScopes(ask).map((x) => x.host));
    const machines = signInMachines(lang, ask, nameOf, stepOf, await togetherReader(config, lang));
    title = signInTitle(lang, machines, clock);
    return { subject: title, body: withSteps(body, signInSteps(lang, machines, clock)) };
  });
  if (changed && title) void keepStoreWork(mirrorTitle(id, title));
  return title;
}

async function mirrorTitle(id: string, subject: string): Promise<void> {
  const origin = (await openLettersShared()).find((l) => l.id === id)?.origin;
  await mirrorLetterTitle({ letterId: id, subject, ...(origin ? { originKind: origin.kind, originName: origin.name } : {}) });
}

/** Every open one, so its words about time stay true. */
export async function refreshSignInLetters(clock?: LetterClock): Promise<void> {
  for (const l of await openLettersShared()) {
    if (!ownSignIn(l)) continue;
    // One that cannot be read never keeps the others from being written.
    await refreshSignInLetter(l.id, clock).catch((err) => {
      log.notif.warn('human-inbox: a sign-in letter was not written again for what holds now', { letterId: l.id, error: err instanceof Error ? err.message : String(err) });
    });
  }
  // The card on the main agent's Threads says the same (its time words, a machine that left).
  await (await import('./sign-in-card.js')).syncSignInCard(clock);
}
