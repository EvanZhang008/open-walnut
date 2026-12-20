/**
 * Which app a person's message came from and how they entered it (2026-12-20, a reflection task for
 * the user: an agent handed the user's three voice-mode questions to the web's voice work, read the
 * server log to learn he had used the iPhone app, and the web shipped first while the phone he used
 * waited). Every message a person sends carries the `sent-from` hint (hints/hint-registry.ts), so the
 * session reading it knows at first hand, and task_history names it on the row (`sentFrom`).
 *
 * The app, decided per request or per socket, by what each app says of itself:
 *   - the web app says `x-walnut-client: web | mac` on its `/api/` calls and `?client=` on its socket
 *     (web/src/api/send-client.ts): `mac` inside the Mac app's web view (web/src/utils/mac-app.ts);
 *   - the iPhone app is the `Walnut/<version> ... CFNetwork/` user agent iOS gives every app request
 *     (the same test ui-prefs.ts reads), or `x-walnut-client: iphone`. The Mac app's own native calls
 *     (Siri, shortcuts, dictation) carry the same agent string, but only to their own Mac's loopback,
 *     which no phone reaches (local-person-proof.ts): there it is the Mac app;
 *   - the companion forwards what it decided to the Mac in `x-walnut-client` (v1-forward/policy.ts), and
 *     a send it relays names it in the relay frame (`sentFrom`, cloud-session-send.ts), never in the words.
 * A request no app named (a script, the CLI, an older page until it reloads) carries no block: the
 * hint says only what an app said.
 *
 * How it was entered: `voice` (voice mode: the person talks and hears the answer), `dictated` (spoken
 * into the composer, then sent as text), `typed`. Absent when the app does not say (an older phone build).
 *
 * Dependency-free at import but for the hint format (send paths of every kind import it).
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { renderHintBlock } from '../hints/hint-format.js';
import { SEND_CLIENT_HEADER, SEND_CLIENT_PARAM } from '../../lib/send-client-wire.js';

export const SEND_CLIENTS = ['iphone', 'web', 'mac'] as const;
export type SendClient = (typeof SEND_CLIENTS)[number];
export const SEND_INPUTS = ['voice', 'dictated', 'typed'] as const;
export type SendInput = (typeof SEND_INPUTS)[number];

export interface SentFrom { client: SendClient; input?: SendInput }

/** The hint kind (hints/hint-registry.ts). */
export const SENT_FROM_KIND = 'sent-from';
export { SEND_CLIENT_HEADER, SEND_CLIENT_PARAM };

type HeaderBag = Record<string, string | string[] | undefined>;

const first = (v: string | string[] | null | undefined): string => ((Array.isArray(v) ? v[0] : v) ?? '').trim().toLowerCase();
const isClient = (v: string): v is SendClient => (SEND_CLIENTS as readonly string[]).includes(v);
export const isSendInput = (v: unknown): v is SendInput => typeof v === 'string' && (SEND_INPUTS as readonly string[]).includes(v);

/** The iPhone app's requests: iOS names every app request `<app>/<build> CFNetwork/<v> Darwin/<v>`. */
const IPHONE_UA = /^Walnut\/[^ ]+ .*CFNetwork\//;

/**
 * Pure: the app a request (its headers, and for a socket its URL) comes from, undefined when it does
 * not say. `loopback`: the request came to this leader from its own machine (the Mac app's native calls).
 */
export function sendClientOf(headers: HeaderBag | undefined, url?: string, opts: { loopback?: boolean } = {}): SendClient | undefined {
  const said = first(headers?.[SEND_CLIENT_HEADER]);
  if (isClient(said)) return said;
  if (url) {
    try {
      const param = first(new URL(url, 'http://ws.local').searchParams.get(SEND_CLIENT_PARAM));
      if (isClient(param)) return param;
    } catch { /* an unreadable URL says nothing */ }
  }
  const ua = (Array.isArray(headers?.['user-agent']) ? headers?.['user-agent'][0] : headers?.['user-agent']) ?? '';
  if (!IPHONE_UA.test(ua)) return undefined;
  return opts.loopback ? 'mac' : 'iphone';
}

const ambient = new AsyncLocalStorage<{ client: SendClient; live: () => boolean }>();

/**
 * Run `fn` as a request from `client` (no scope when it is undefined). `live` says whether the request
 * is still open: a timer it leaves armed runs later work that is not its own (as automated-client.ts).
 */
export function withSendClient<T>(client: SendClient | undefined, fn: () => T, live: () => boolean = () => true): T {
  return client ? ambient.run({ client, live }, fn) : fn();
}

/** The app the current request or socket call comes from, while it is open, when it said. */
export function ambientSendClient(): SendClient | undefined {
  const s = ambient.getStore();
  return s && s.live() ? s.client : undefined;
}

/** The current request's app and how the words were entered, when known; null when no app said. */
export function requestSentFrom(input?: SendInput): SentFrom | null {
  const client = ambientSendClient();
  return client ? { client, ...(input ? { input } : {}) } : null;
}

/** The hint's argument: `iphone.voice`, `web.typed`, `iphone` (input not said). */
export function sentFromArg(from: SentFrom): string {
  return from.input ? `${from.client}.${from.input}` : from.client;
}

/** The argument back to what it says; undefined for anything else. */
export function sentFromOfArg(arg: string | undefined): SentFrom | undefined {
  const m = /^([a-z]+)(?:\.([a-z]+))?$/.exec(arg ?? '');
  if (!m || !(SEND_CLIENTS as readonly string[]).includes(m[1])) return undefined;
  if (m[2] !== undefined && !isSendInput(m[2])) return undefined;
  return { client: m[1] as SendClient, ...(m[2] ? { input: m[2] as SendInput } : {}) };
}

const CLIENT_WORDS: Record<SendClient, string> = {
  iphone: 'the iPhone app',
  web: 'the web console in a browser',
  mac: 'the Mac app',
};

const INPUT_WORDS: Record<SendInput, string> = {
  voice: 'in voice mode',
  dictated: 'dictated by voice (a speech transcript)',
  // The system's own dictation (the OS keyboard's) types into the box: Walnut cannot tell it from typing.
  typed: 'typed (not through Walnut\'s voice input)',
};

/** The hint's text. */
export function sentFromText(from: SentFrom): string {
  return `the user sent this from ${CLIENT_WORDS[from.client]}${from.input ? `, ${INPUT_WORDS[from.input]}` : ''}.`;
}

/** The block a send carries (the registry renders the same one: hint-registry.ts `sent-from`). */
export function sentFromBlock(from: SentFrom): string {
  return renderHintBlock(SENT_FROM_KIND, sentFromText(from), sentFromArg(from));
}

/** Every block a sender upstream may compose (the companion's relay): the receiver keeps exactly these. */
export function allSentFromBlocks(): string[] {
  return SEND_CLIENTS.flatMap((client) => [undefined, ...SEND_INPUTS].map((input) => sentFromBlock({ client, ...(input ? { input } : {}) })));
}

const BLOCK_ARG_RE = /<system-reminder>\nWalnut \(sent-from ([a-z]+(?:\.[a-z]+)?)\):/;

/** What a delivered message's text (as the model received it) says it was sent from; undefined when it carries no block. */
export function sentFromOfText(raw: string | undefined): SentFrom | undefined {
  const m = raw ? BLOCK_ARG_RE.exec(raw) : null;
  return m ? sentFromOfArg(m[1]) : undefined;
}

/** What the hints a history row carries (hints/hint-format.ts parseHinted) say it was sent from. */
export function sentFromOfHints(hints: ReadonlyArray<{ kind: string; arg?: string }> | undefined): SentFrom | undefined {
  const h = hints?.find((x) => x.kind === SENT_FROM_KIND);
  return h ? sentFromOfArg(h.arg) : undefined;
}

/**
 * How a send's words were entered, from what its app said: voice mode is `voice`; the app's own
 * `input` ('typed' | 'dictated'); else `dictated` when the words are a take this server transcribed
 * lately (stt/learn-from-sends.ts). Otherwise undefined: a take transcribed on another server (the
 * companion while the send went to the Mac) leaves nothing here to compare, so nothing is claimed.
 */
export async function sendInputOf(o: { voice: boolean; input: unknown; text: string }): Promise<SendInput | undefined> {
  if (o.voice) return 'voice';
  if (o.input === 'typed' || o.input === 'dictated') return o.input;
  const { recentlyDictated } = await import('../stt/learn-from-sends.js');
  return recentlyDictated(o.text) ? 'dictated' : undefined;
}
