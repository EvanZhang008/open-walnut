/**
 * Walnut's own open sign-in letters, written again for what they ask now: the title and the steps at the
 * top (walnut-letters/sign-in-words.ts). Called when a machine joins or leaves one (store.ts) and on
 * every certificate check, so a title that names a coming expiry time says "ran out" once that time has passed.
 */
import { keepStoreWork } from '../../lib/kept-work.js';
import type { LetterRecord } from './types.js';
import { openLettersShared, rewriteOpenLetter } from './store.js';
import { signInMachines } from './sign-in-round.js';
import { kindOfLetter } from './walnut-letters/registry.js';
import { walnutLetterLanguage } from './walnut-letters/languages.js';
import { hintStep, signInSteps, signInTitle, STEPS_END, withSteps, type LetterClock, type SignInStep } from './walnut-letters/sign-in-words.js';
import { togetherReader } from './walnut-letters/sign-in-together.js';
import { isOwnMachineHost } from '../own-machine.js';
import { ownRowsOf } from '../hosts/this-machine-row.js';
import { mirrorLetterTitle } from '../notifications/letter-bridge.js';
import { log } from '../../logging/index.js';
import type { Config } from '../types.js';

function ownSignIn(letter: LetterRecord): boolean {
  const kind = kindOfLetter(letter);
  return !!kind && 'signIn' in kind.matter && !!letter.credentialAsk && letter.bodyFormat === 'markdown';
}

/** The step for this machine, from Settings (config `ssh_login_hint`). Another's is in its ask (CredentialPart.run). */
export function stepReader(config: Config): (host: string) => SignInStep | undefined {
  // A leader switch leaves this machine its own row in config.hosts: that name is this machine too.
  const ownRows = ownRowsOf(config);
  return (host) => (isOwnMachineHost(host) || ownRows.includes(host) ? hintStep(config.ssh_login_hint) : undefined);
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
    const machines = signInMachines(lang, ask, nameOf, stepReader(config), await togetherReader(config, lang));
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
