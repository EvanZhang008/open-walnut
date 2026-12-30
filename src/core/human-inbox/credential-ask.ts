import type { Config } from '../types.js'
import type { LetterRecord, NewLetter } from './types.js'
import { inSignInRound } from './sign-in-round.js'
import { letterAcknowledged } from './open-decision.js'
import { CREDENTIAL_KINDS, type CredentialKind, type CredentialPart, type CredentialScope, type CredentialAsk } from './letter-types.js'
export { CREDENTIAL_KINDS, type CredentialKind, type CredentialScope, type CredentialAsk } from './letter-types.js'

const isKind = (k: unknown): k is CredentialKind => (CREDENTIAL_KINDS as readonly unknown[]).includes(k)
/** The most machines one send names besides its own (credential_ask.also; letter-check.ts says the same). */
export const ALSO_MAX = 8
/**
 * The most machines one letter holds besides its own, after folds: more than any one user's machines.
 * An ask past it is a letter of its own, and the full letter says so (credential-full.ts), never a
 * machine dropped without a word (Walnut VP, 12-22).
 */
export const LETTER_ALSO_MAX = 31

/** The longest `stops` (letter-check.ts says the same). */
export const STOPS_MAX = 120
/** The longest `run` (letter-check.ts says the same). */
export const RUN_MAX = 160

/** One credential as it is kept; an empty `stops` is kept too: it takes the words away (partAfterFold). */
function partOf(k: { kind: CredentialKind; expiresAt?: unknown; stops?: unknown; run?: unknown }): CredentialPart {
  const run = typeof k.run === 'string' ? k.run.replace(/[`\s]+/g, ' ').trim().slice(0, RUN_MAX) : ''
  return {
    kind: k.kind,
    ...(typeof k.expiresAt === 'number' && Number.isFinite(k.expiresAt) && k.expiresAt > 0 ? { expiresAt: k.expiresAt } : {}),
    ...(typeof k.stops === 'string' ? { stops: k.stops.replace(/\s+/g, ' ').trim().slice(0, STOPS_MAX) } : {}),
    ...(run ? { run } : {}),
  }
}

/** Every credential a scope asks, its own first. */
export const credentialParts = (s: CredentialScope): CredentialPart[] => [partOf(s), ...(s.folded ?? [])]

const scopeOf = (host: string, [own, ...folded]: readonly CredentialPart[]): CredentialScope => ({ host, ...own!, ...(folded.length ? { folded } : {}) })

function normalizeScope(raw: unknown): CredentialScope | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.host !== 'string' || !r.host.trim() || r.host.length > 200) return undefined
  if (!isKind(r.kind)) return undefined
  if (r.expiresAt !== undefined && (typeof r.expiresAt !== 'number' || !Number.isFinite(r.expiresAt) || r.expiresAt <= 0)) return undefined
  const folded: CredentialPart[] = []
  for (const f of Array.isArray(r.folded) ? r.folded.slice(0, 12) : []) {
    const k = (f as { kind?: unknown } | null)?.kind
    if (!isKind(k) || k === r.kind || folded.some((x) => x.kind === k)) continue
    folded.push(partOf({ ...(f as object), kind: k }))
  }
  return scopeOf(r.host.trim(), [partOf({ ...r, kind: r.kind }), ...folded])
}

/** One scope per machine: the first named keeps its place; another credential of a machine already named joins it there, the same one again drops. */
function withAlso(primary: CredentialScope, others: readonly CredentialScope[]): CredentialAsk {
  let first = primary
  const also: CredentialScope[] = []
  const taking = (into: CredentialScope, s: CredentialScope) => scopeOf(into.host, [...credentialParts(into), ...credentialParts(s).filter((k) => !credentialParts(into).some((h) => h.kind === k.kind))])
  for (const s of others) {
    const i = also.findIndex((a) => a.host === s.host)
    if (s.host === first.host) first = taking(first, s)
    else if (i >= 0) also[i] = taking(also[i]!, s)
    else if (also.length < LETTER_ALSO_MAX) also.push(s)
  }
  return { ...first, ...(also.length ? { also } : {}) }
}

export function normalizeCredentialAsk(raw: unknown): CredentialAsk | undefined {
  const primary = normalizeScope(raw)
  if (!primary) return undefined
  const also = (raw as { also?: unknown }).also
  return withAlso(primary, (Array.isArray(also) ? also : []).map(normalizeScope).filter((s): s is CredentialScope => !!s))
}

/** Every machine an ask names, its own first. */
export function credentialScopes(ask: CredentialAsk): CredentialScope[] {
  const { also, ...own } = ask
  return [own, ...(also ?? [])]
}

async function canonicalAsk(ask: CredentialAsk, canonical: (host: string) => Promise<string>): Promise<CredentialAsk> {
  const [own, ...others] = await Promise.all(credentialScopes(ask).map(async (s) => ({ ...s, host: await canonical(s.host) })))
  return withAlso(own!, others)
}

export interface CredentialAskContext {
  names: Array<{ host: string; names: string[] }>
  canonical: (host: string) => Promise<string>
}

/**
 * The machines and credential kinds a letter names in its `credential_ask` field, each host the
 * machine that holds the credential; undefined without the field. A letter's words are never read
 * for one (the owner, 2026-12-23): a wrong guess folded a decision away or closed it.
 */
export async function credentialAskOf(input: Pick<NewLetter, 'credentialAsk' | 'credential_ask'>, context: CredentialAskContext): Promise<CredentialAsk | undefined> {
  const explicit = input.credentialAsk ?? input.credential_ask
  if (explicit === undefined) return undefined
  const ask = normalizeCredentialAsk(explicit)
  const also = (explicit as { also?: unknown } | null)?.also
  if (!ask || (also !== undefined && (!Array.isArray(also) || also.length > ALSO_MAX || also.some((s) => !normalizeScope(s))))) {
    throw new Error(`credential_ask must name a host and credential kind, with an optional positive expiry timestamp; also: at most ${ALSO_MAX} more of the same shape`)
  }
  return canonicalAsk(ask, context.canonical)
}

/**
 * Active asks fold by the machine that holds the credential, independent of sender, words, target
 * host aliases or which part of its sign-in a sender names: the user signs one machine in once
 * (2026-11-27: one task asked for clouddev's login cookie, another for its SSH certificate, after
 * the same expired sign-in; two letters). Of one kind, a known different expiry is a new episode.
 */
export function sameCredentialAsk(a: CredentialScope, b: CredentialScope): boolean {
  if (a.host !== b.host) return false
  if (a.kind !== b.kind) return true
  return a.expiresAt === undefined || b.expiresAt === undefined || a.expiresAt === b.expiresAt
}

/**
 * Folding one machine's `asked` into that machine's scope of the open letter adds a turn: a credential
 * it does not ask yet, or a known newer expiry of one it does.
 */
function scopeFoldAddsTurn(asked: CredentialScope, first: CredentialScope): boolean {
  return credentialParts(asked).some((k) => {
    const told = credentialParts(first).find((f) => f.kind === k.kind)
    return !told || (k.expiresAt !== undefined && (told.expiresAt === undefined || k.expiresAt > told.expiresAt))
  })
}

/** The newest ask's time and words count; what it leaves out stays, and an empty `stops` takes the words away. */
function partAfterFold(asked: CredentialPart, held: CredentialPart | undefined): CredentialPart {
  // An older expiry is an old reading, sent beside something new: it moves no time back.
  if (held?.expiresAt !== undefined && asked.expiresAt !== undefined && asked.expiresAt < held.expiresAt) return held
  const stops = asked.stops ?? held?.stops
  const run = asked.run ?? held?.run
  const expiresAt = asked.expiresAt ?? held?.expiresAt
  return { kind: asked.kind, ...(expiresAt !== undefined ? { expiresAt } : {}), ...(stops ? { stops } : {}), ...(run ? { run } : {}) }
}

function scopeAfterFold(asked: CredentialScope, first: CredentialScope): CredentialScope {
  let parts = credentialParts(first)
  for (const k of credentialParts(asked)) {
    const i = parts.findIndex((h) => h.kind === k.kind)
    parts = i >= 0 ? parts.map((h, j) => (j === i ? partAfterFold(k, h) : h)) : [...parts, partAfterFold(k, undefined)]
  }
  return scopeOf(first.host, parts)
}

/**
 * `asked` says other words of what stops, or another command, for a credential the open letter asks already, of the same
 * expiry: the letter takes them with no turn and no news (2026-12-27: a card named the certificate that had
 * run out, and not the cookie due at 9:40 whose monitors would stop).
 */
export function credentialStopsChanged(asked: CredentialAsk, first: CredentialAsk): boolean {
  const held = credentialScopes(first)
  return credentialScopes(asked).some((s) => credentialParts(s).some((k) => {
    const h = held.filter((x) => x.host === s.host).flatMap(credentialParts).find((x) => x.kind === k.kind)
    return !!h && ((k.stops !== undefined && k.stops !== (h.stops ?? '')) || (!!k.run && k.run !== h.run)) && (k.expiresAt === undefined || k.expiresAt === h.expiresAt)
  }))
}

/**
 * Folding `asked` into the open letter of `first` adds its words as a turn (nothing it asks is
 * lost): a machine the letter does not name yet, another part of a machine's sign-in, or the
 * expiry the first letter did not know.
 */
export function credentialFoldAddsTurn(asked: CredentialAsk, first: CredentialAsk | undefined): boolean {
  if (!first) return false
  const held = credentialScopes(first)
  return credentialScopes(asked).some((s) => {
    const match = held.find((h) => h.host === s.host)
    // A letter already naming as many machines as it holds takes no more (the store makes the ask a
    // letter of its own): no turn either.
    if (!match) return held.length <= LETTER_ALSO_MAX
    return scopeFoldAddsTurn(s, match)
  })
}

/** The first letter's scope once `asked` folded into it as a turn: every machine of both. */
export function credentialAfterFold(asked: CredentialAsk, first: CredentialAsk): CredentialAsk {
  let [own, ...others] = credentialScopes(first)
  for (const s of credentialScopes(asked)) {
    if (s.host === own!.host) { own = scopeAfterFold(s, own!); continue }
    const i = others.findIndex((o) => o.host === s.host)
    if (i >= 0) others[i] = scopeAfterFold(s, others[i]!)
    else others = [...others, scopeOf(s.host, credentialParts(s))]
  }
  return withAlso(own!, others)
}

/**
 * Keep what the user was asked before a part leaves the letter's ask.
 * 2026-12-30: the user renewed one machine, its part left the letter, and the watch over early
 * reminders read that machine as never asked and had its task told to ask again.
 */
export function noteSignInsAsked(letter: LetterRecord): void {
  const asked = letter.credentialAsk
  if (asked) letter.credentialAsked = letter.credentialAsked ? credentialAfterFold(asked, letter.credentialAsked) : asked
}

/** Every sign-in a letter asked, renewed since or not. */
export const signInsEverAsked = (letter: Pick<LetterRecord, 'credentialAsk' | 'credentialAsked'>): CredentialScope[] =>
  [letter.credentialAsk, letter.credentialAsked].flatMap((a) => (a ? credentialScopes(a) : []))

/** Server context is shared by core, plugin, route and task sends. No credential reads. */
export async function credentialAskContext(given?: Config): Promise<CredentialAskContext> {
  const config = given ?? await (await import('../config-manager.js')).getConfig()
  const { credentialHost } = await import('../hosts/credential-host.js')
  return {
    names: [
      { host: '__local__', names: ['Mac', 'this Mac', 'this computer', 'local', '__local__'] },
      ...Object.entries(config.hosts ?? {}).map(([host, def]) => ({ host, names: [host, def.label].filter((n): n is string => !!n) })),
    ],
    canonical: async host => (await credentialHost(host, config)).host,
  }
}

export async function resolveCredentialAsk(input: Parameters<typeof credentialAskOf>[0]): Promise<CredentialAsk | undefined> {
  if (input.credentialAsk === undefined && input.credential_ask === undefined) return undefined
  return credentialAskOf(input, await credentialAskContext())
}

/** Legacy core records identify the credential owner even though their subject names targets. */
export async function storedCredentialAskOf(letter: LetterRecord, context: CredentialAskContext): Promise<CredentialAsk | undefined> {
  if (letter.credentialAsk) return canonicalAsk(letter.credentialAsk, context.canonical)
  const cert = /^ssh-cert-expiry:(\d+)/.exec(letter.createdByOp ?? '')
  if (cert) return { host: '__local__', kind: 'ssh-certificate', expiresAt: Number(cert[1]) }
  return undefined
}

/** A sign-in ask still before the user: words written back do not end one, his Acknowledge does, so the next ask is a letter of its own (open-decision.ts). */
export const signInAskOpen = (letter: Pick<LetterRecord, 'credentialAsk' | 'archived' | 'answered'> & Partial<Pick<LetterRecord, 'thread'>>): boolean =>
  !!letter.credentialAsk && !letter.archived && !letter.answered && !letterAcknowledged(letter)

/**
 * The open letter asks the sign-in of `host`, as it spells it, in the round that goes on
 * (sign-in-round.ts); `asked`: the one a new ask names. The one test for the inbox's own fold and for a
 * task that leaves its ask to the letter (sessions/letter-pointer.ts).
 */
export const signInAskedNow = (letter: LetterRecord, host: string, now: number, asked?: CredentialScope): boolean =>
  signInAskOpen(letter) && credentialScopes(letter.credentialAsk!).some((held) => held.host === host && inSignInRound(letter, held, now, asked))

/**
 * The letter an ask folds into, from any sender, Walnut's own certificate alert included. One still
 * before the user (not archived, not answered) takes every ask about any machine it names, whatever
 * the expiry: the user has not acted on it, so a later expiry is the same sign-in still to do
 * (2026-11-27: an 11-07 letter, told of the 11-26 expiry in a reply but still holding an older
 * expiry, let a task's ask of the 11-26 expiry make a second letter; 2026-12-20: a letter asking
 * for two machines' sign-in took no ask about its second machine), as long as it is of this round
 * (sign-in-round.ts: a letter left open for weeks takes none). One the user archived or
 * answered takes only an ask of its own machine alone, of its kind and the same known expiry (no
 * repeat after a restart): the other machines it named are not proven done when its own sender
 * closed it, so their asks make a new letter, as does any ask after its sender or a rule closed it.
 */
export function findCredentialLetter(ask: CredentialAsk, letters: readonly LetterRecord[], now = Date.now()): LetterRecord | undefined {
  // The newest first: an ask lands on the thread the user reads now.
  const ordered = [...letters].sort((x, y) => (Number(y.createdAt) || 0) - (Number(x.createdAt) || 0))
  const asked = credentialScopes(ask)
  return ordered.find((letter) => {
    const scope = letter.credentialAsk
    if (!scope) return false
    if (signInAskOpen(letter)) return asked.some((s) => signInAskedNow(letter, s.host, now, s))
    // Closed by its sender or a rule (settled, archived with a reason) is not the user having seen it.
    if (letter.settled || (letter.archived && letter.archivedReason)) return false
    // Every credential asked, of the same known expiry, is in it: the same ask again.
    const held = credentialScopes(scope)
    return asked.every((s) => credentialParts(s).every((k) => k.expiresAt !== undefined
      && held.some((h) => h.host === s.host && credentialParts(h).some((p) => p.kind === k.kind && p.expiresAt === k.expiresAt))))
  })
}

/** The ask names this Mac's own sign-in and not its login cookie, which no checker vouches for. */
export function asksMacSignIn(ask: CredentialAsk): boolean {
  const own = credentialScopes(ask).filter((scope) => scope.host === '__local__').flatMap(credentialParts)
  return own.length > 0 && !own.some((k) => k.kind === 'login-cookie')
}

/**
 * A sign-in seen renewed: the machine (absent: the letter's own), its kinds (absent: every kind), and
 * with `expiredBefore` only what runs out before that time. An expiry the letter does not know stays
 * asked then, unless `unknownToo`.
 */
export interface RenewedSignIn { host?: string; kinds?: readonly CredentialKind[]; expiredBefore?: number; unknownToo?: boolean }

/**
 * What a letter's ask still asks once `done` is renewed. Undefined: nothing
 * is left. 2026-12-21 review: a renewal of the Mac's certificate archived a round letter whose other
 * machine still waited, and a letter asking for the Mac's login cookie that the certificate warning
 * had joined.
 */
export function credentialAskLeft(ask: CredentialAsk, done: RenewedSignIn = {}): CredentialAsk | undefined {
  const host = done.host ?? ask.host
  const renewed = (k: { kind: CredentialKind; expiresAt?: number }) => (!done.kinds || done.kinds.includes(k.kind))
    && (done.expiredBefore === undefined || (k.expiresAt === undefined ? done.unknownToo === true : k.expiresAt < done.expiredBefore))
  const left: CredentialScope[] = []
  for (const s of credentialScopes(ask)) {
    if (s.host !== host) { left.push(s); continue }
    const parts = credentialParts(s).filter((k) => !renewed(k))
    if (parts.length) left.push(scopeOf(s.host, parts))
  }
  const [own, ...others] = left
  return own ? withAlso(own, others) : undefined
}
