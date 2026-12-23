import type { LetterRecord, NewLetter } from './types.js'
import { loginCommandWords, notAStepNow, renewalStepLineOf, signInLineOf, subjectAsksSignIn } from '../sign-in-ask.js'
import { inSignInRound } from './sign-in-round.js'

/** One machine's part of a sign-in ask: the machine holding the credential, not the remote machine it signs in to. */
export interface CredentialScope {
  host: string
  kind: CredentialKind
  expiresAt?: number
  /** Other parts of this machine's sign-in later asks folded into this letter as turns (credentialFoldAddsTurn). */
  folded?: Array<{ kind: CredentialKind; expiresAt?: number }>
}

/**
 * A sign-in ask: its own machine (the scope itself) and the other machines the same letter asks
 * the user to renew in one sign-in round (`also`). 2026-12-20: one letter asked for clouddev's
 * sign-in and, in its next line, for the Mac's certificate, while the Mac certificate letter came
 * beside it; every night the user read two letters for one sign-in. An open letter takes every
 * later ask about any machine it names (findCredentialLetter).
 */
export interface CredentialAsk extends CredentialScope {
  also?: CredentialScope[]
}

export const CREDENTIAL_KINDS = ['ssh-certificate', 'login-cookie', 'login'] as const
export type CredentialKind = typeof CREDENTIAL_KINDS[number]
const isKind = (k: unknown): k is CredentialKind => (CREDENTIAL_KINDS as readonly unknown[]).includes(k)
/** The most machines one send names besides its own (credential_ask.also; letter-check.ts says the same). */
export const ALSO_MAX = 8
/**
 * The most machines one letter holds besides its own, after folds: more than any one user's machines.
 * An ask past it is a letter of its own, and the full letter says so (credential-full.ts), never a
 * machine dropped without a word (Walnut VP, 12-22).
 */
export const LETTER_ALSO_MAX = 31

function normalizeScope(raw: unknown): CredentialScope | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const r = raw as Record<string, unknown>
  if (typeof r.host !== 'string' || !r.host.trim() || r.host.length > 200) return undefined
  if (!isKind(r.kind)) return undefined
  if (r.expiresAt !== undefined && (typeof r.expiresAt !== 'number' || !Number.isFinite(r.expiresAt) || r.expiresAt <= 0)) return undefined
  const folded: Array<{ kind: CredentialKind; expiresAt?: number }> = []
  for (const f of Array.isArray(r.folded) ? r.folded.slice(0, 12) : []) {
    const k = (f as { kind?: unknown } | null)?.kind
    const at = (f as { expiresAt?: unknown } | null)?.expiresAt
    if (!isKind(k) || k === r.kind || folded.some((x) => x.kind === k)) continue
    folded.push({ kind: k, ...(typeof at === 'number' && Number.isFinite(at) && at > 0 ? { expiresAt: at } : {}) })
  }
  return { host: r.host.trim(), kind: r.kind, ...(r.expiresAt ? { expiresAt: r.expiresAt as number } : {}), ...(folded.length ? { folded } : {}) }
}

/** One scope per machine: the first named keeps its place, later ones for a machine already named drop. */
function withAlso(primary: CredentialScope, others: readonly CredentialScope[]): CredentialAsk {
  const also: CredentialScope[] = []
  for (const s of others) {
    if (s.host === primary.host || also.some((a) => a.host === s.host)) continue
    if (also.length < LETTER_ALSO_MAX) also.push(s)
  }
  return { ...primary, ...(also.length ? { also } : {}) }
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
  hint?: string
  names: Array<{ host: string; names: string[] }>
  canonical: (host: string) => Promise<string>
}

/** The kind a line names: a cookie, a certificate, or neither. */
function kindIn(text: string): CredentialKind | undefined {
  return /\bcookie\b/i.test(text) ? 'login-cookie' : /\b(?:ssh\s+)?(?:certificate|cert)\b|\u8bc1\u4e66/iu.test(text) ? 'ssh-certificate' : undefined
}

/**
 * Older callers still work: only an explicit execution location in the renewal sentence counts.
 * A letter that hands each of several machines its own step names every one of them (`also`).
 */
export async function credentialAskOf(input: Pick<NewLetter, 'subject' | 'markdown' | 'html' | 'text' | 'credentialAsk' | 'credential_ask' | 'actions'>,
  context: CredentialAskContext): Promise<CredentialAsk | undefined> {
  const explicit = input.credentialAsk ?? input.credential_ask
  if (explicit !== undefined) {
    const ask = normalizeCredentialAsk(explicit)
    const also = (explicit as { also?: unknown } | null)?.also
    if (!ask || (also !== undefined && (!Array.isArray(also) || also.length > ALSO_MAX || also.some((s) => !normalizeScope(s))))) {
      throw new Error(`credential_ask must name a host and credential kind, with an optional positive expiry timestamp; also: at most ${ALSO_MAX} more of the same shape`)
    }
    return canonicalAsk(ask, context.canonical)
  }
  const body = String(input.markdown ?? input.html ?? input.text ?? '')
  const command = loginCommandWords(context.hint)
  // Insertion order is the order the letter names them in: its subject first.
  // A bare step ("- <box>: run <command>", no "please") is this letter's ask only when its title is
  // about signing in: a deploy decision that lists one as an option's first step is no sign-in letter
  // (2026-12-22: a rolled-back deploy's letter read as its dev box's sign-in).
  const about = !input.subject || subjectAsksSignIn(input.subject, command)
  // A decision about something else is never folded away with its buttons, whatever step it names.
  if (!about && input.actions?.length) return undefined
  const locations = new Map<string, CredentialKind | undefined>()
  const owners = new Map<string, CredentialKind | undefined>()
  const note = (into: Map<string, CredentialKind | undefined>, host: string, kind: CredentialKind | undefined) => {
    if (!into.has(host) || (into.get(host) === undefined && kind)) into.set(host, kind)
  }
  for (const sentence of [input.subject, ...body.split(/\n|(?<=[.!?])\s+/u)]) {
    const line = signInLineOf(null, sentence, command)
      // Its label cut ("- <box>: run ..."), unless what is cut makes it a condition or a plan.
      ?? (about && typeof sentence === 'string' && !notAStepNow(sentence.replace(/[,;:]\s*run\s[\s\S]*$/i, '')) ? signInLineOf(null, sentence.replace(/^.*?[,;:]\s*(?=run\s)/i, ''), command) : null)
      ?? (about ? renewalStepLineOf(null, sentence, command) : null)
    if (!line) continue
    const clean = line.replace(/[`*_]/g, '').toLowerCase()
    // A sentence gives one step, on the machine it names first: "run <login> on this Mac so tasks in
    // <box> can reach the repo" asks for the Mac alone (2026-12-21 review).
    let first: { at: number; host: string } | undefined
    for (const entry of context.names) {
      for (const name of entry.names) {
        const escaped = name.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        // Targets in "SSH to box" never count. A renewal sentence must name its execution location.
        const at = clean.search(new RegExp(`(?:\\bon\\s+(?:(?:this|the|your)\\s+)?|\\bin\\s+|\\u5728\\s*)${escaped}(?![a-z0-9_-]|\\.[a-z0-9])`, 'iu'))
        if (at >= 0 && (!first || at < first.at)) first = { at, host: entry.host }
        // Weaker, used only when no sentence names where to run it: Chinese "<box>'s certificate,
        // login, session" (2026-11-27: "<box> \u7684 SSH \u8bc1\u4e66\u8fc7\u671f\u4e86\uff0c\u8bf7\u8dd1\u4e00\u6b21 <command>").
        if (new RegExp(`(?<![a-z0-9_.-])${escaped}\\s*(?:\\u4e0a)?\\u7684\\s*(?:[a-z]+\\s*){0,2}(?:\\u8bc1\\u4e66|\\u767b\\u5f55|\\u4f1a\\u8bdd|\\u51ed\\u636e|\\u51ed\\u8bc1|cookie|session|certificate)`, 'iu').test(clean)) {
          note(owners, await context.canonical(entry.host), kindIn(line))
        }
      }
    }
    if (first) note(locations, await context.canonical(first.host), kindIn(line))
  }
  // Owners alone are a guess: only one of them names the machine.
  const where = locations.size ? locations : owners.size === 1 ? owners : new Map()
  if (!where.size) return undefined
  const whole = kindIn(`${input.subject}\n${body}`) ?? 'login'
  const [own, ...others] = [...where].map(([host, kind]) => ({ host, kind: kind ?? whole }))
  return withAlso(own!, others)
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

/** Folding one machine's `asked` into that machine's scope of the open letter adds a turn. */
function scopeFoldAddsTurn(asked: CredentialScope, first: CredentialScope): boolean {
  const newer = (known: number | undefined) => asked.expiresAt !== undefined && (known === undefined || asked.expiresAt > known)
  if (asked.kind === first.kind) return newer(first.expiresAt)
  // Of another kind: once per episode of that kind (a known newer expiry is told again).
  const told = first.folded?.find((f) => f.kind === asked.kind)
  return !told || newer(told.expiresAt)
}

function scopeAfterFold(asked: CredentialScope, first: CredentialScope): CredentialScope {
  if (asked.kind === first.kind) return { ...first, ...(asked.expiresAt !== undefined ? { expiresAt: asked.expiresAt } : {}) }
  const entry = { kind: asked.kind, ...(asked.expiresAt !== undefined ? { expiresAt: asked.expiresAt } : {}) }
  return { ...first, folded: [...(first.folded ?? []).filter((f) => f.kind !== asked.kind), entry] }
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
    else others = [...others, { host: s.host, kind: s.kind, ...(s.expiresAt !== undefined ? { expiresAt: s.expiresAt } : {}) }]
  }
  return withAlso(own!, others)
}

/** Server context is shared by core, plugin, route and task sends. No credential reads. */
export async function credentialAskContext(): Promise<CredentialAskContext> {
  const { getConfig } = await import('../config-manager.js')
  const config = await getConfig()
  const { credentialHost } = await import('../hosts/credential-host.js')
  return {
    hint: config.ssh_login_hint,
    names: [
      { host: '__local__', names: ['Mac', 'this Mac', 'this computer', 'local', '__local__'] },
      ...Object.entries(config.hosts ?? {}).map(([host, def]) => ({ host, names: [host, def.label].filter((n): n is string => !!n) })),
    ],
    canonical: async host => (await credentialHost(host, config)).host,
  }
}

export async function resolveCredentialAsk(input: Parameters<typeof credentialAskOf>[0]): Promise<CredentialAsk | undefined> {
  if (input.credentialAsk === undefined && input.credential_ask === undefined) {
    const { getConfig } = await import('../config-manager.js')
    const words = loginCommandWords((await getConfig()).ssh_login_hint)
    const body = String(input.markdown ?? input.html ?? input.text ?? '')
    if (!signInLineOf(input.subject, body, words) && !renewalStepLineOf(input.subject, body, words)) return undefined
  }
  return credentialAskOf(input, await credentialAskContext())
}

/** Legacy core records identify the credential owner even though their subject names targets. */
export async function storedCredentialAskOf(letter: LetterRecord, body: string, context: CredentialAskContext): Promise<CredentialAsk | undefined> {
  if (letter.credentialAsk) return canonicalAsk(letter.credentialAsk, context.canonical)
  const cert = /^ssh-cert-expiry:(\d+)/.exec(letter.createdByOp ?? '')
  if (cert) return { host: '__local__', kind: 'ssh-certificate', expiresAt: Number(cert[1]) }
  return credentialAskOf({ subject: letter.subject, markdown: body, actions: letter.actions }, context)
}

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
    if (!letter.archived && !letter.answered) {
      const held = credentialScopes(scope)
      return asked.some((s) => held.some((h) => h.host === s.host && inSignInRound(letter, h, now, s)))
    }
    // Closed by its sender or a rule (settled, archived with a reason) is not the user having seen it.
    if (letter.settled || (letter.archived && letter.archivedReason)) return false
    // Every machine asked, of the same kind and known expiry, is in it: the same ask again.
    const held = credentialScopes(scope)
    return asked.every((s) => s.expiresAt !== undefined && held.some((h) => h.host === s.host && h.kind === s.kind && h.expiresAt === s.expiresAt))
  })
}

/** The ask names this Mac's own sign-in (not only its login cookie), on any of its machines. */
export function asksMacSignIn(ask: CredentialAsk): boolean {
  return credentialScopes(ask).some((part) => part.host === '__local__' && part.kind !== 'login-cookie')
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
    const kinds = [{ kind: s.kind, ...(s.expiresAt !== undefined ? { expiresAt: s.expiresAt } : {}) }, ...(s.folded ?? [])]
      .filter((k) => !renewed(k))
    if (!kinds.length) continue
    const [first, ...rest] = kinds
    left.push({ host: s.host, kind: first!.kind, ...(first!.expiresAt !== undefined ? { expiresAt: first!.expiresAt } : {}), ...(rest.length ? { folded: rest } : {}) })
  }
  const [own, ...others] = left
  return own ? withAlso(own, others) : undefined
}
