/**
 * ONE inbox letter when SSH refuses this machine's sign-in to remote hosts,
 * archived by itself once they connect again. 2026-10-27: the Mac's SSH login
 * expired, every dial to a dev box was refused for hours, and the work and
 * tests there sat stuck with nobody told: the banner only shows while someone
 * has Walnut open.
 *
 * A sign-in failure is something only the user can fix, which is what the
 * inbox is for. Network trouble or a host that is down is not: Walnut retries
 * those on its own, so they never open a letter.
 *
 * Input: every `host:status` frame (the frames every banner reads), so every
 * detection point (the warmup, the reconnect loop, a session start, the folder
 * picker) is already folded into one per-host verdict by the real classifier,
 * credential evidence included.
 *
 * Episodes, each with at most one letter:
 *   - `login`: an expired certificate, a missing agent, an SSH proxy whose own
 *     login expired. That credential is this machine's, so ONE episode holds
 *     every host it fails, each at its own next dial. It closes once no host
 *     fails that way any more and a host of the episode connected again (that
 *     dial proves the login works; a host that only went unreachable proves
 *     nothing), or every host of it left Settings.
 *   - `host:<alias>`: a plain key refusal ("Permission denied (publickey)"
 *     with no expired credential behind it) is that host's own problem, so it
 *     has its own episode, closed when that host connects or leaves Settings.
 *     A host found only in ~/.ssh/config never opens one.
 * A failure stands for GRACE_MS before its letter goes out, so one fixed at
 * once sends nothing. The episodes live in WALNUT_HOME/local (never synced),
 * written BEFORE the letter is sent with the op key the store dedupes on, so a
 * restart at any point neither sends a letter twice nor forgets to close one.
 *
 * The wording is generic; the user's own next step (their login command) comes
 * from config `ssh_login_hint`, or `sign_in_together` when one command renews this machine with others.
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import { readJsonFile, writeJsonFile } from '../../utils/fs.js'
import { CLOUD_BOX_HOST_ALIAS } from './cloud-box-host.js'
import { classifyHostConnectError, missingKeyOf } from '../sessions/host-connect-hint.js'
import type { SignInTogether } from '../human-inbox/walnut-letters/sign-in-words.js'
import { HOST_SIGN_IN, HOST_SIGN_IN_DONE, genericSignInStep } from '../human-inbox/walnut-letters/host-sign-in.js'
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js'

/** Failure kinds (host-connect-hint.ts) that mean this machine's own login is not usable. */
export const LOGIN_FAILURE_KINDS: ReadonlySet<string> = new Set(['cert_expired', 'agent_missing', 'proxy_login'])

/**
 * True when an error says this machine's own login is not usable (LOGIN_FAILURE_KINDS):
 * the one sign-in letter speaks for it, so a message that failed for it has no card of
 * its own (web/server.ts session:error). 2026-11-05: one expired certificate made 21
 * "Message couldn't be delivered" cards, one per session, beside the sign-in letter.
 */
export function isLoginFailure(error: string | undefined): boolean {
  return !!error && LOGIN_FAILURE_KINDS.has(classifyHostConnectError(error, '').kind)
}

/** How long a sign-in failure stands before the letter goes out. */
export const DEFAULT_GRACE_MS = 60_000

/** While an outside reminder owns sign-in, how often a held login failure looks again whether it still does. */
export const OWNER_RECHECK_MS = 5 * 60_000

/** The next step when config names none (English; each letter language has its own). */
export const GENERIC_LOGIN_HINT = genericSignInStep('en')

/** The fields of a host:status frame this module reads (removed = the host left Settings). */
export interface AlertFrame {
  host: string
  label?: string
  connected?: boolean
  phase?: string
  kind?: string
  error?: string
  lastKind?: string
  lastError?: string
  discovered?: boolean
  removed?: true
}

export type FrameVerdict = 'login' | 'key' | 'other-failure' | 'ok' | 'gone' | 'neutral'

/** What one frame says about the host's sign-in. In-flight phases and a cleared failure say nothing. */
export function frameVerdict(frame: AlertFrame): FrameVerdict {
  if (frame.removed) return 'gone'
  if (frame.connected) return 'ok'
  const kind = frame.phase === 'failed' ? frame.kind : frame.phase === 'reconnecting' ? frame.lastKind : undefined
  if (!kind) return 'neutral'
  if (LOGIN_FAILURE_KINDS.has(kind)) return 'login'
  if (kind === 'auth') return frame.discovered ? 'neutral' : 'key'
  return 'other-failure'
}

interface FailingHost { cls: 'login' | 'key'; label: string; since: number; error?: string }

interface Episode {
  /** `login`, or `host:<alias>` for one host's key refusal. */
  key: string
  opKey: string
  /** Absent while the send is pending (written before it, so a crash re-sends under the same op key). */
  letterId?: string
  openedAt: number
  hosts: string[]
  /** A host of the episode connected again since it opened. */
  recovered?: boolean
  /** Its letter is the certificate letter (joinLetter): ssh-cert-expiry-alert.ts archives it, on a renewal. */
  joined?: true
}

interface EpisodeFile { version: 1; episodes: Episode[] }

/**
 * The letter for the hosts failing now. `retries`: Walnut re-dials these on its
 * own (a login failure); a key refusal waits for the next use or a Retry. Pure;
 * the words live in the letter registry (human-inbox/walnut-letters/host-sign-in.ts).
 */
export function signInLetter(
  hosts: Array<{ label: string; error?: string }>,
  hint?: string,
  opts: { retries?: boolean; lang?: LetterLang; key?: true; together?: SignInTogether } = {},
): { subject: string; markdown: string } {
  // A key refusal is the host's own problem: its step is about the key (the one named missing, when one is), never the login hint.
  const keyFile = opts.key ? hosts.map((h) => missingKeyOf(h.error)).find(Boolean) : undefined
  const { subject, markdown } = HOST_SIGN_IN.render(opts.lang ?? 'en', {
    hosts, ...(hint !== undefined ? { hint } : {}), ...(opts.together ? { together: opts.together } : {}), ...(opts.retries ? { retries: true } : {}),
    ...(opts.key ? { key: keyFile ? { keyFile } : {} } : {}),
  })
  return { subject, markdown }
}

export interface HostAuthAlertDeps {
  /** Send the letter, idempotent by `opKey`; resolves with its id. */
  send: (letter: { subject: string; markdown: string; opKey: string }) => Promise<string>
  /** Archive the episode's letter: by id, or (a send cut short by a crash) by its op key. */
  /** Close the letter (store.ts archiveAlertLetter); false: it stays open for its other asks. */
  archive: (ref: { letterId?: string; opKey: string }) => Promise<boolean | void>
  /** The user's own next step (config ssh_login_hint). */
  loginHint: () => Promise<string | undefined>
  /** The one command that renews this machine with others (config sign_in_together). */
  together?: (lang: LetterLang) => Promise<SignInTogether | undefined>
  /** The language the letter is written in (the user's letter language); English when absent. */
  language?: () => Promise<LetterLang>
  /** Enabled hosts in Settings right now (a host gone from it cannot keep an episode open). */
  knownHosts: () => Set<string>
  /** Connected right now (read once at start, for a login fixed while the server was down). */
  isConnected?: (host: string) => boolean
  /**
   * A letter already open about this login running out (ssh-cert-expiry-alert.ts joinLetter): a
   * login episode joins it (its id) instead of sending a second letter, so one expiry is one thread.
   * A plain key refusal joins it only once the certificate is past its expiry (`pastExpiry`): a
   * refusal read without the certificate's reason (2026-11-26) is still that expiry, while one
   * before it is some other key's trouble and keeps its own letter.
   */
  joinLetter?: (hosts: string[], error?: string, opts?: { pastExpiry?: boolean }) => Promise<string | null>
  /** It archived its own letter (ssh-cert-expiry-alert.ts letterGone): never awaited, it runs on that alert's queue. */
  letterArchived?: (letterId: string) => Promise<void>
  /**
   * An outside reminder that owns sign-in and has its OWN open letter asking the user to sign in
   * now (sign-in-ask.ts readSignInOwnerLetter): a login failure sends no letter while that letter is
   * before the user, and does once it is not (archived, the owner stale or removed). Owning the
   * reminder alone holds nothing back here: a failing sign-in is always in the inbox, once. A host
   * key or account failure is not a sign-in and always gets its letter.
   */
  signInOwner?: () => Promise<{ by: string } | null>
  statePath?: string
  graceMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void }
  clearTimer?: (t: unknown) => void
}

export interface HostAuthAlert {
  /** Feed one host:status frame. */
  observe: (frame: AlertFrame) => Promise<void>
  /** Run the grace check now (tests; the timer calls it too). */
  check: () => Promise<void>
  /** The open episodes' letter ids (sent ones only). */
  openLetterIds: () => Promise<string[]>
  /**
   * Its own sent letter (not one joined to the certificate letter) naming one of `hosts`, or null:
   * the certificate alert, past its expiry with a fresh sign-in refused, sends no second letter for
   * the same refusal. A key refusal's letter counts only when opened at or after `sinceMs` (the
   * expiry): one before it is another key's trouble. Never waits on this alert's queue: a send here
   * waits on the certificate alert (joinLetter), whose check may be the caller.
   */
  loginLetterFor: (hosts: string[], sinceMs?: number) => Promise<string | null>
  /** Off: no new letter; a host connecting still archives one already sent. Test seam for the grace too. */
  configure: (opts: { enabled?: boolean; graceMs?: number }) => void
  /**
   * The certificate letter `letterId` was archived by its own alert: a login episode joined to it
   * has no letter any more, and a login still failing gets its own (or waits on an owner).
   */
  unjoin: (letterId: string, opts?: { renewed?: boolean }) => Promise<void>
  /**
   * Its state holds this letter now (an episode's letter, its own or the certificate letter it joined, or its op key while a send is pending).
   * The letter sweep's and agentReply's rule for a letter that archives itself
   * (walnut-letters/alert-held.ts). Waits on the state's load only, never on the queue: an
   * addTurn of this alert's own step asks it.
   */
  holdsLetter: (ref: { id: string; op?: string }) => Promise<boolean>
  stop: () => void
}

const episodeKeyOf = (cls: 'login' | 'key', host: string): string => (cls === 'login' ? 'login' : `host:${host}`)

export function createHostAuthAlert(deps: HostAuthAlertDeps): HostAuthAlert {
  const statePath = deps.statePath ?? path.join(WALNUT_HOME, 'local', 'host-auth-alert.json')
  let graceMs = deps.graceMs ?? DEFAULT_GRACE_MS
  let enabled = true
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const failing = new Map<string, FailingHost>()
  const episodes = new Map<string, Episode>()
  let timer: unknown = null
  let timerAt = 0
  let stopped = false
  // The owner a login failure was last held for (logged once, not at every recheck).
  let heldBy: string | null = null
  /** Sends past their join check, by episode: loginLetterFor waits on these, never on the queue. */
  const sending = new Map<string, Promise<unknown>>()
  // Frames come in bursts (several per connect); one at a time keeps the episode file consistent.
  let chain: Promise<void> = Promise.resolve()
  const serial = (fn: () => Promise<void>): Promise<void> => {
    const next = chain.then(fn).catch((err) => {
      log.session.warn('host sign-in alert step failed', { error: err instanceof Error ? err.message : String(err) })
    })
    chain = next
    return next
  }

  async function save(): Promise<void> {
    if (episodes.size > 0) await writeJsonFile(statePath, { version: 1, episodes: [...episodes.values()] } satisfies EpisodeFile)
    else await fs.rm(statePath, { force: true })
  }

  async function close(ep: Episode, why: string): Promise<void> {
    episodes.delete(ep.key)
    await save()
    // A joined letter is the certificate's: a host connecting over a connection opened before the
    // expiry proves no renewal, so only the certificate alert archives it.
    if (ep.joined) { log.session.info('host sign-in episode closed; its joined certificate letter stays', { letterId: ep.letterId, why }); return }
    let closed: boolean | void = true
    try { closed = await deps.archive({ ...(ep.letterId ? { letterId: ep.letterId } : {}), opKey: ep.opKey }) } catch (err) {
      log.session.warn('host sign-in letter could not be archived', { letterId: ep.letterId, opKey: ep.opKey, error: err instanceof Error ? err.message : String(err) })
    }
    // Still open for its other asks (narrowed or another sender's): what is joined to it stays.
    if (closed === false) { log.session.info('host sign-in episode closed; its letter stays for its other asks', { episode: ep.key, letterId: ep.letterId, why }); return }
    if (ep.letterId) {
      // Episodes joined to this letter (the certificate alert lent it out) are on their own again.
      let again = false
      for (const other of episodes.values()) {
        if (!other.joined || other.letterId !== ep.letterId) continue
        delete other.letterId
        delete other.joined
        again = true
      }
      if (again) { await save(); schedule(now()) }
      void deps.letterArchived?.(ep.letterId).catch(() => {})
    }
    log.session.info('host sign-in letter archived', { episode: ep.key, letterId: ep.letterId, why })
  }

  /** Close what is over: a login episode with no login failure left and a recovered host, or no host left. */
  async function settle(): Promise<void> {
    const known = deps.knownHosts()
    for (const ep of [...episodes.values()]) {
      if (known.size > 0) ep.hosts = ep.hosts.filter((h) => known.has(h))
      if (ep.hosts.length === 0) { await close(ep, 'hosts left Settings'); continue }
      if (ep.key !== 'login') continue
      const stillFailing = [...failing.values()].some((f) => f.cls === 'login')
      if (ep.recovered && !stillFailing) await close(ep, 'a host connected and none fails to sign in')
    }
  }

  const loaded = (async () => {
    const raw = await readJsonFile<Partial<EpisodeFile> | null>(statePath, null).catch(() => null)
    for (const ep of Array.isArray(raw?.episodes) ? raw.episodes : []) {
      if (!ep || typeof ep.key !== 'string' || typeof ep.opKey !== 'string' || !Array.isArray(ep.hosts)) continue
      episodes.set(ep.key, {
        key: ep.key, opKey: ep.opKey, openedAt: Number(ep.openedAt) || now(),
        hosts: ep.hosts.filter((h): h is string => typeof h === 'string'),
        ...(typeof ep.letterId === 'string' && ep.letterId ? { letterId: ep.letterId } : {}),
        ...(ep.recovered ? { recovered: true } : {}),
        ...(ep.joined ? { joined: true as const } : {}),
      })
    }
  })()

  function schedule(at: number): void {
    if (stopped) return
    if (timer && timerAt <= at) return
    if (timer) clearTimer(timer)
    timerAt = at
    const t = setTimer(() => { timer = null; void check() }, Math.max(0, at - now()))
    t.unref?.()
    timer = t
  }

  async function sendFor(key: string, hosts: Array<[string, FailingHost]>): Promise<void> {
    const pending = episodes.get(key)
    const ep: Episode = pending ?? { key, opKey: `host-sign-in:${key}:${now().toString(36)}`, openedAt: now(), hosts: [] }
    for (const [h] of hosts) if (!ep.hosts.includes(h)) ep.hosts.push(h)
    episodes.set(key, ep)
    await save()
    if (deps.joinLetter) {
      const error = hosts.find(([, f]) => f.error)?.[1].error
      const joined = await deps.joinLetter(ep.hosts, error, key === 'login' ? {} : { pastExpiry: true }).catch(() => null)
      if (joined) {
        ep.letterId = joined
        ep.joined = true
        await save()
        log.session.warn('host sign-in failed: joined the certificate letter already open', { episode: key, letterId: joined, hosts: ep.hosts })
        return
      }
    }
    let sent!: () => void
    sending.set(key, new Promise<void>((r) => { sent = r }))
    try { await sendOwn(key, ep, hosts) } finally { sending.delete(key); sent() }
  }

  async function sendOwn(key: string, ep: Episode, hosts: Array<[string, FailingHost]>): Promise<void> {
    const lang = await deps.language?.().catch(() => 'en' as const) ?? 'en'
    const together = key === 'login' ? await deps.together?.(lang).catch(() => undefined) : undefined
    const letter = signInLetter(
      hosts.map(([, f]) => ({ label: f.label, ...(f.error ? { error: f.error } : {}) })),
      await deps.loginHint().catch(() => undefined),
      { retries: key === 'login', ...(key === 'login' ? {} : { key: true as const }), lang, ...(together ? { together } : {}) },
    )
    try {
      ep.letterId = await deps.send({ ...letter, opKey: ep.opKey })
    } catch (err) {
      log.session.warn('host sign-in letter could not be sent; trying again', { episode: key, error: err instanceof Error ? err.message : String(err) })
      schedule(now() + Math.max(graceMs, 5_000))
      return
    }
    await save()
    log.session.warn('host sign-in failed: letter sent', { episode: key, letterId: ep.letterId, hosts: ep.hosts })
  }

  function check(): Promise<void> {
    return serial(async () => {
      await loaded
      if (!enabled || failing.size === 0) return
      const groups = new Map<string, Array<[string, FailingHost]>>()
      for (const entry of failing) {
        const key = episodeKeyOf(entry[1].cls, entry[0])
        if (episodes.get(key)?.letterId) continue
        groups.set(key, [...(groups.get(key) ?? []), entry])
      }
      let next = Infinity
      for (const [key, hosts] of groups) {
        const due = hosts.some(([, f]) => now() - f.since >= graceMs)
        if (!due) { next = Math.min(next, ...hosts.map(([, f]) => f.since + graceMs)); continue }
        const owner = key === 'login' ? await deps.signInOwner?.().catch(() => null) : null
        if (owner) {
          if (heldBy !== owner.by) log.session.info('host sign-in failed: no letter, the sign-in owner\'s own letter asks already', { by: owner.by, hosts: hosts.map(([h]) => h) })
          heldBy = owner.by
          next = Math.min(next, now() + OWNER_RECHECK_MS)
          continue
        }
        heldBy = null
        await sendFor(key, hosts)
      }
      if (next < Infinity) schedule(next)
    })
  }

  function observe(frame: AlertFrame): Promise<void> {
    if (stopped || !frame?.host || frame.host === '__local__' || frame.host === CLOUD_BOX_HOST_ALIAS) return Promise.resolve()
    const verdict = frameVerdict(frame)
    if (verdict === 'neutral') return Promise.resolve()
    return serial(async () => {
      await loaded
      const { host } = frame
      if (verdict === 'login' || verdict === 'key') {
        if (!enabled) return
        const prev = failing.get(host)
        const same = prev?.cls === verdict
        const error = (frame.phase === 'failed' ? frame.error : frame.lastError) || (same ? prev?.error : undefined)
        const since = same ? prev!.since : now()
        failing.set(host, { cls: verdict, label: frame.label || prev?.label || host, since, ...(error ? { error } : {}) })
        const ep = episodes.get(episodeKeyOf(verdict, host))
        if (ep?.letterId) {
          if (!ep.hosts.includes(host)) { ep.hosts.push(host); await save() }
          return
        }
        schedule(since + graceMs)
        return
      }
      const wasFailing = failing.delete(host)
      const touched = [...episodes.values()].filter((ep) => ep.hosts.includes(host))
      if (!wasFailing && touched.length === 0) return
      // A network failure says nothing about the sign-in: no episode counts it as
      // recovered, but it may have been the last host still failing to sign in.
      if (verdict !== 'other-failure') {
        for (const ep of touched) {
          if (verdict === 'gone') ep.hosts = ep.hosts.filter((h) => h !== host)
          else if (ep.key === 'login') ep.recovered = true
          else await close(ep, 'the host connected')
        }
      }
      await settle()
      if (episodes.size > 0) await save()
    })
  }

  // A login fixed or a host removed while the server was down: no frame may ever say so.
  void serial(async () => {
    await loaded
    if (episodes.size === 0) return
    for (const ep of [...episodes.values()]) {
      if (!ep.hosts.some((h) => deps.isConnected?.(h))) continue
      if (ep.key === 'login') ep.recovered = true
      else await close(ep, 'the host is connected')
    }
    // An empty list is a config not read yet, never "every host is gone".
    if (deps.knownHosts().size > 0) await settle()
    if (episodes.size > 0) await save()
  })

  return {
    observe,
    check,
    openLetterIds: async () => { await chain; return [...episodes.values()].flatMap((e) => (e.letterId ? [e.letterId] : [])) },
    holdsLetter: async (ref) => {
      await loaded
      return [...episodes.values()].some((e) => e.letterId === ref.id || (!!ref.op && e.opKey === ref.op))
    },
    loginLetterFor: async (hosts, sinceMs) => {
      await loaded
      await Promise.all([...sending.values()])
      const ep = [...episodes.values()].find((e) => e.letterId && !e.joined && e.hosts.some((h) => hosts.includes(h))
        && (e.key === 'login' || sinceMs === undefined || e.openedAt >= sinceMs))
      return ep?.letterId ?? null
    },
    unjoin: (letterId, opts = {}) => serial(async () => {
      await loaded
      // Joined to it, or (the certificate alert told the expiry in it) the episode's own letter.
      const joined = [...episodes.values()].filter((e) => e.letterId === letterId)
      if (!joined.length) return
      // Closed by a renewal: a failure seen before it says nothing of now, so only a fresh failure
      // frame on these hosts (the link retries on its own) sends their own letter. Handed off or its
      // hosts gone: what still fails gets its own letter now.
      for (const ep of joined) {
        delete ep.letterId
        delete ep.joined
        if (opts.renewed) for (const h of ep.hosts) failing.delete(h)
      }
      await save()
      log.session.info('host sign-in episode: its joined certificate letter was archived', { letterId, episodes: joined.map((e) => e.key) })
      if (failing.size > 0) schedule(now())
      else await settle()
    }),
    configure: (opts) => {
      if (opts.enabled !== undefined) enabled = opts.enabled
      if (opts.graceMs !== undefined) graceMs = Math.max(0, opts.graceMs)
      if (!enabled) failing.clear()
    },
    stop: () => { stopped = true; if (timer) clearTimer(timer); timer = null },
  }
}

// ── Server wiring ──

let running: HostAuthAlert | null = null

/**
 * Listen to every host:status frame (primary only; server.ts host wiring).
 * `WALNUT_HOST_SIGN_IN_LETTER=0` sends no new letter; the Playwright host
 * fixture starts it that way too (its hosts fail on purpose) and turns it on
 * per spec.
 */
export async function startHostAuthAlert(opts: { knownHosts: () => Set<string>; enabled?: boolean }): Promise<() => void> {
  const { bus, EventNames } = await import('../event-bus.js')
  const { archiveAlertLetter, sendLetterOnce } = await import('../human-inbox/store.js')
  const { getConfig } = await import('../config-manager.js')
  const { walnutLetterLanguage } = await import('../human-inbox/walnut-letters/languages.js')
  const { isDaemonConnected } = await import('../../providers/daemon-connection.js')
  const graceEnv = Number(process.env.WALNUT_HOST_SIGN_IN_LETTER_GRACE_MS)
  const alert = createHostAuthAlert({
    // The `login` episode is this machine's sign-in, said in so many words: the store folds it into
    // an open letter about this machine's sign-in from any sender, and one about it folds into this
    // one (credential-ask.ts). A key a host refuses is that host's own problem: no such ask.
    send: async ({ subject, markdown, opKey }) => (await sendLetterOnce({
      subject, type: 'review', markdown, sender: { sessionId: 'external', host: 'local' },
      ...(opKey.startsWith(`${HOST_SIGN_IN.id}:login:`) ? { credentialAsk: { host: '__local__', kind: 'login' as const } } : {}),
    }, { opKey })).letter.id,
    // Another sender's letter that also asks about other machines is closed by its sender (archiveAlertLetter).
    // A host that connects proves this machine's sign-in, no certificate or cookie of it: a letter
    // that asks for more stays for that (archiveAlertLetter).
    archive: async ({ letterId, opKey }) => archiveAlertLetter({ ...(letterId ? { letterId } : {}), opKey }, {
      done: { host: '__local__', kinds: ['login'] }, reason: HOST_SIGN_IN_DONE[await walnutLetterLanguage()],
    }).then((r) => r !== 'narrowed' && r !== 'kept'),
    loginHint: async () => {
      const hint = (await getConfig()).ssh_login_hint
      return typeof hint === 'string' ? hint : undefined
    },
    together: async (l) => (await (await import('../human-inbox/walnut-letters/sign-in-together.js')).togetherReader(await getConfig(), l))('__local__'),
    language: walnutLetterLanguage,
    knownHosts: opts.knownHosts,
    isConnected: (host) => isDaemonConnected(host),
    letterArchived: async (letterId) => { await (await import('./ssh-cert-expiry-alert.js')).runningCertExpiryAlert()?.letterGone(letterId) },
    joinLetter: async (hosts, error, joinOpts) => {
      const { runningCertExpiryAlert } = await import('./ssh-cert-expiry-alert.js')
      return (await runningCertExpiryAlert()?.joinLetter(hosts, error, joinOpts)) ?? null
    },
    signInOwner: async () => (await import('../sign-in-ask.js')).readSignInOwnerLetter(),
    ...(process.env.WALNUT_HOST_SIGN_IN_LETTER_GRACE_MS && Number.isFinite(graceEnv) && graceEnv >= 0 ? { graceMs: graceEnv } : {}),
  })
  alert.configure({ enabled: opts.enabled !== false && process.env.WALNUT_HOST_SIGN_IN_LETTER !== '0' })
  running = alert
  bus.subscribe('host-auth-alert', (event) => alert.observe(event.data as AlertFrame), { global: true, interest: [EventNames.HOST_STATUS] })
  return () => {
    bus.unsubscribe('host-auth-alert')
    alert.stop()
    if (running === alert) running = null
  }
}

/** The running alert (the host fixture route drives it), or null. */
export function runningHostAuthAlert(): HostAuthAlert | null {
  return running
}
