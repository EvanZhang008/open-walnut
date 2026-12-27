/**
 * ONE inbox letter a few hours before this machine's SSH certificate for remote hosts expires,
 * and one more turn in it when it has run out and a fresh sign-in fails; archived by itself once
 * a renewed certificate is in place. 2026-11-04: the Mac's certificate expired at 15:52 UTC with
 * nobody told before a task hit "Permission denied (publickey)", and the sign-in letter
 * (host-auth-alert.ts) stayed quiet, because Walnut's own long-lived connection to the host still
 * worked: no dial of Walnut's failed, so no frame said so. Renewing needs the user's own hand (a
 * PIN, a key), which is what the inbox is for, and a few hours ahead is when it still helps.
 *
 * The certificate carries its expiry: every CHECK_EVERY_MS this reads it for each enabled remote
 * host (sshCertificateExpiry: `ssh -G`'s certificatefile, else the agent's certificates, read
 * with `ssh-keygen -L`; config and local files only). An episode opens when the soonest expiry is
 * WARN_AHEAD_MS away or less; its letter names the hosts that share that certificate. Past the
 * expiry the check dials one of them with a FRESH ssh (no shared connection, so a long-lived one
 * cannot hide it); a refused sign-in adds the expired turn to the same letter, once. The episode
 * closes (archiving the letter) when the certificate those hosts use is valid past the episode's
 * expiry (renewed), or none of its hosts is left in Settings. host-auth-alert.ts joins a letter
 * open here instead of sending its own (joinLetter), so one expiry is one thread.
 *
 * The episode lives in WALNUT_HOME/local (never synced), written BEFORE the letter is sent with
 * the op key the store dedupes on, so a restart neither sends a letter twice nor forgets one.
 * The wording is generic; the user's own renew step comes from config `ssh_login_hint`, or
 * `sign_in_together` when one command renews this machine with others.
 */

import { loopFailed, watchLoop, type WatchLoop } from '../watch-guard/loops.js'
import { withoutOwnRows } from './this-machine-row.js'
import fs from 'node:fs/promises'
import path from 'node:path'
import { WALNUT_HOME } from '../../constants.js'
import { log } from '../../logging/index.js'
import { readJsonFile, writeJsonFile } from '../../utils/fs.js'
import { SSH_CERT_DONE, SSH_CERT_EXPIRY, sshCertExpiredTurn } from '../human-inbox/walnut-letters/ssh-cert-expiry.js'
import { letterOpKey } from '../human-inbox/walnut-letters/kind.js'
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js'
import type { SignInTogether } from '../human-inbox/walnut-letters/sign-in-words.js'
import { sshAliasOptions, sshDestination, type SshTarget } from '../../providers/session-io.js'
import { certificateWarningDue, certificateWarningCheckMs, watchCertificatePresence } from './cert-warning-time.js'
import { trialDialRefusal } from '../../providers/daemon-dial-gate.js'
import { reachedOnlyThroughDoor } from './host-transports.js'

/** The first check after start. */
export const FIRST_CHECK_MS = 2 * 60_000
/** Between checks. */
export const CHECK_EVERY_MS = 10 * 60_000
/** Between checks from the warning until the expired turn (or renewal). */
export const NEAR_EVERY_MS = 2 * 60_000
/** How long before the expiry the letter goes out. */
export const WARN_AHEAD_MS = 3 * 60 * 60_000
/** Two hosts whose certificates expire this close together share one. */
const SAME_CERT_MS = 60_000

export interface CertHost {
  /** The host's key in Settings. */
  host: string
  /** Its name as the user reads it. */
  label: string
}

export interface CertExpiryEpisode {
  opKey: string
  /** When the certificate expires (epoch ms). */
  expiresAt: number
  hosts: string[]
  labels: string[]
  openedAt: number
  letterId?: string
  /** The expired turn went into the letter. */
  expiredTold?: true
  /** Past the expiry a fresh sign-in still worked: the host needs no certificate, the letter was archived. */
  signInWorks?: true
  /** Reuse a delivered outside warning across owner changes and restarts. */
  outsideLetter?: true
  /**
   * `letterId` is the sign-in failure letter that came first (host-auth-alert.ts): the expired turn
   * went there, so it is the one letter. Archived there on a connect: forgotten here (letterGone).
   */
  signInLetter?: true
  /**
   * `letterId` is another sender's open letter that already asks for this machine's sign-in (one
   * round of sign-in asked for several machines, credential-ask.ts findCredentialLetter): the
   * warning joined it and sent none of its own. Never archived here unless it asks for this
   * machine alone; when its sender closes it while this certificate still waits, the warning is
   * sent again on its own (joinedLetterOpen).
   */
  joinedLetter?: true
}

/**
 * `retired`: expiry keys already closed. Owner/config changes and hosts returning must not
 * repeat a warning for an expiry the user already received.
 */
interface StateFile { version: 1; episode: CertExpiryEpisode | null; retired?: string[] }

const RETIRED_MAX = 8

export interface CertExpiryAlertDeps {
  /** The enabled remote hosts reached over SSH. */
  hosts: () => Promise<CertHost[]>
  /** When the certificate this machine uses for `host` expires (sshCertificateExpiry): null when it uses none. */
  certExpiry: (host: string) => Promise<number | null>
  /** One fresh SSH sign-in to `host`, sharing no connection: ok, refused (what ssh said), or unknown (the host did not answer). */
  freshSignIn: (host: string) => Promise<{ ok: boolean; error?: string; unknown?: boolean }>
  /** Send the letter, idempotent by `opKey`; resolves with its id, or with another sender's open letter it joined. */
  send: (letter: { subject: string; markdown: string; opKey: string; expiresAt: number }) => Promise<string | { letterId: string; joined: true }>
  ownerLabel?: () => Promise<string>
  /** Add a turn to the letter (flips it unread). */
  addTurn: (letterId: string, text: string) => Promise<void>
  /**
   * Close the letter: by id, or (a send cut short by a crash) by its op key (store.ts
   * archiveAlertLetter). False: it still asks for something else (another machine, another kind of
   * this machine's sign-in), so it stays open for its other asks; true or nothing: it is closed.
   */
  archive: (ref: { letterId?: string; opKey: string }) => Promise<boolean | void>
  /**
   * A joined letter (another sender's) still asks the user: false once it is gone, or its sender or
   * Walnut closed it (settled, archived by a rule). A person who archived or answered it saw it.
   */
  joinedLetterOpen?: (letterId: string) => Promise<boolean>
  /** The user's own renew step (config ssh_login_hint). */
  loginHint: () => Promise<string | undefined>
  /** The one command that renews this machine with others (config sign_in_together). */
  together?: (lang: LetterLang) => Promise<SignInTogether | undefined>
  /**
   * Its letter was archived (renewed, hosts gone, handed off): a sign-in failure joined to it
   * (host-auth-alert.ts unjoin) is on its own again.
   */
  onLetterClosed?: (letterId: string, opts?: { renewed?: boolean }) => Promise<void>
  /**
   * No certificate in use runs out before `expiredBefore`: every open sign-in letter of Walnut's own
   * drops an older expiry (sign-in-renewed.ts). Once per expiry and server run.
   */
  renewed?: (expiredBefore: number) => Promise<unknown>
  /** Every check: the open sign-in letters say what holds now (sign-in-refresh.ts), a time that passed included. */
  refreshLetters?: () => Promise<unknown>
  /** Explicit opt-out, or an owner's delivered expired sign-in letter. Never an ownership claim. */
  handedOff?: (phase: 'ahead' | 'expired') => Promise<boolean>
  /** An already delivered warning for this exact expiry: adopt its letter, never send a second one. */
  warningLetter?: (expiresAt: number) => Promise<{ by: string; letterId: string } | null>
  timeZone?: () => string
  online?: () => boolean
  /**
   * The sign-in failure letter (host-auth-alert.ts loginLetterFor) already open about these hosts
   * since `sinceMs` (its id): a certificate first seen past its expiry sends no second letter, it adds
   * the expired turn (the renewal step) to that one.
   */
  loginLetterOf?: (hosts: string[], sinceMs: number) => Promise<string | null>
  language?: () => Promise<LetterLang>
  statePath?: string
  warnAheadMs?: number
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void }
  clearTimer?: (t: unknown) => void
}

export interface CertExpiryAlert {
  start: () => void
  /** One check now; re-arms the clock (the timer calls it too). */
  check: () => Promise<void>
  episode: () => Promise<CertExpiryEpisode | null>
  /**
   * A sign-in failure host-auth-alert.ts saw on these hosts: the letter open here for one of them
   * (its id), with the expired turn added once the expiry has passed, or null when none is open.
   * `pastExpiry`: only once the expiry has passed (a plain key refusal: before it, not this expiry).
   */
  joinLetter: (hosts: string[], error?: string, opts?: { pastExpiry?: boolean }) => Promise<string | null>
  /**
   * The sign-in alert archived its own letter `letterId` (its host connected): when that letter held
   * this expiry's turn (signInLetter), it is forgotten, and the next check tells the expiry again
   * if a fresh sign-in is still refused.
   */
  letterGone: (letterId: string) => Promise<void>
  /**
   * Its state holds this letter now (the episode's letter, or its op key while a send is pending).
   * The letter sweep's and agentReply's rule for a letter that archives itself
   * (walnut-letters/alert-held.ts). Waits on the state's load only, never on the queue: an
   * addTurn of this alert's own step asks it.
   */
  holdsLetter: (ref: { id: string; op?: string }) => Promise<boolean>
  stop: () => void
}

export function createCertExpiryAlert(deps: CertExpiryAlertDeps): CertExpiryAlert {
  const statePath = deps.statePath ?? path.join(WALNUT_HOME, 'local', 'ssh-cert-expiry-alert.json')
  const warnAhead = deps.warnAheadMs ?? WARN_AHEAD_MS
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  let episode: CertExpiryEpisode | null = null
  let retired: string[] = []
  /** The expiry the open letters were last cleared for (deps.renewed). */
  let cleared: number | null = null
  let timer: unknown = null
  let beat: WatchLoop | null = null
  let stopped = false
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    const next = chain.then(fn).catch((err) => {
      loopFailed('ssh-login-expiry', err, now())
      log.session.warn('ssh certificate check step failed', { error: err instanceof Error ? err.message : String(err) })
      return fallback
    })
    chain = next
    return next
  }

  const loaded = (async () => {
    const raw = await readJsonFile<Partial<StateFile> | null>(statePath, null).catch(() => null)
    if (Array.isArray(raw?.retired)) retired = raw.retired.filter((k): k is string => typeof k === 'string').slice(-RETIRED_MAX)
    const ep = raw?.episode
    if (!ep || typeof ep.opKey !== 'string' || !ep.opKey || !Number(ep.expiresAt) || !Array.isArray(ep.hosts)) return
    episode = {
      opKey: ep.opKey,
      expiresAt: Number(ep.expiresAt),
      hosts: ep.hosts.filter((h): h is string => typeof h === 'string'),
      labels: Array.isArray(ep.labels) ? ep.labels.filter((h): h is string => typeof h === 'string') : [],
      openedAt: Number(ep.openedAt) || now(),
      ...(typeof ep.letterId === 'string' && ep.letterId ? { letterId: ep.letterId } : {}),
      ...(ep.expiredTold ? { expiredTold: true as const } : {}),
      ...(ep.signInWorks ? { signInWorks: true as const } : {}),
      ...(ep.outsideLetter ? { outsideLetter: true as const } : {}),
      ...(ep.signInLetter ? { signInLetter: true as const } : {}),
      ...(ep.joinedLetter ? { joinedLetter: true as const } : {}),
    }
  })()

  async function save(): Promise<void> {
    if (episode || retired.length) await writeJsonFile(statePath, { version: 1, episode, ...(retired.length ? { retired } : {}) } satisfies StateFile)
    else await fs.rm(statePath, { force: true })
  }

  function arm(ms: number): void {
    if (stopped) return
    if (timer) clearTimer(timer)
    const t = setTimer(() => { timer = null; void check() }, ms)
    t.unref?.()
    timer = t
  }

  const lang = async (): Promise<LetterLang> => (await deps.language?.().catch(() => 'en' as const)) ?? 'en'
  const hint = async (): Promise<string | undefined> => deps.loginHint().catch(() => undefined)
  const together = async (): Promise<{ together?: SignInTogether }> => {
    const one = await deps.together?.(await lang()).catch(() => undefined)
    return one ? { together: one } : {}
  }
  const lastHandoff = new Map<string, string>()
  const handedOff = async (phase: 'ahead' | 'expired'): Promise<boolean> => {
    const off = (await deps.handedOff?.(phase).catch(() => false)) ?? false
    const key = off ? String(episode?.expiresAt ?? 'none') : ''
    if (key && key !== lastHandoff.get(phase)) log.session.info('ssh certificate reminder handed off', {
      phase, expiresAt: episode?.expiresAt, reason: 'explicit opt-out or delivered sign-in letter',
    })
    lastHandoff.set(phase, key)
    return off
  }
  const warningTime = (expiresAt: number) => ({
    expiresAt, now: now(), warnAheadMs: warnAhead,
    timeZone: deps.timeZone?.() ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    online: deps.online?.() ?? false,
  })

  async function close(why: string, renewed = false): Promise<void> {
    const ep = episode!
    episode = null
    retired = [...retired.filter((k) => k !== ep.opKey), ep.opKey].slice(-RETIRED_MAX)
    await save()
    // The sign-in letter it told the expiry in is the sign-in alert's: only a renewal ends it here;
    // otherwise that alert archives it when its host connects.
    if (ep.signInLetter && !renewed) { log.session.info('ssh certificate episode closed; the sign-in letter stays', { letterId: ep.letterId, why }); return }
    let closed: boolean | void = true
    try { closed = await deps.archive({ ...(ep.letterId ? { letterId: ep.letterId } : {}), opKey: ep.opKey }) } catch (err) {
      log.session.warn('ssh certificate letter could not be archived', { letterId: ep.letterId, error: err instanceof Error ? err.message : String(err) })
    }
    if (closed === false) {
      log.session.info('ssh certificate episode closed; its letter stays for its other asks', { letterId: ep.letterId, why })
      return
    }
    // Not awaited: unjoin runs on the sign-in alert's queue, where a send may wait on this
    // alert's queue (joinLetter) behind the check that called close.
    if (ep.letterId) void deps.onLetterClosed?.(ep.letterId, { renewed }).catch(() => {})
    log.session.info('ssh certificate letter archived', { letterId: ep.letterId, why })
  }

  /** The expired turn, once: into the letter (or `into`, the sign-in letter that came first), with what ssh said. */
  async function tellExpired(error?: string, into?: string): Promise<void> {
    const ep = episode
    const letterId = into ?? ep?.letterId
    if (!ep || !letterId || ep.expiredTold) return
    await deps.addTurn(letterId, sshCertExpiredTurn(await lang(), {
      hosts: ep.labels.length ? ep.labels : ep.hosts, expiresAt: ep.expiresAt, ...(error ? { error } : {}), hint: await hint(), ...(await together()),
      owner: await deps.ownerLabel?.(),
    }))
    ep.expiredTold = true
    await save()
    log.session.warn('ssh certificate expired: turn added to its letter', { letterId, hosts: ep.hosts, ...(into ? { signInLetter: true } : {}) })
  }

  /** A sign-in letter opened since the expiry already names these hosts: the expired turn goes there. */
  async function loginLetterFirst(error?: string): Promise<boolean> {
    const ep = episode!
    const other = await deps.loginLetterOf?.(ep.hosts, ep.expiresAt).catch(() => null)
    if (!other) return false
    await tellExpired(error, other)
    ep.letterId = other
    ep.signInLetter = true
    await save()
    return true
  }

  /**
   * The letter: the warning before the expiry, or (first sent past it, after a refused fresh
   * sign-in: `expired`) the letter that it ran out, which needs no expired turn after it.
   */
  async function send(expired?: { error?: string }): Promise<void> {
    const ep = episode!
    const { subject, markdown } = SSH_CERT_EXPIRY.render(await lang(), {
      hosts: ep.labels.length ? ep.labels : ep.hosts, expiresAt: ep.expiresAt, now: now(), hint: await hint(), ...(await together()),
      owner: await deps.ownerLabel?.(),
      ...(expired ? { expired: true, ...(expired.error ? { error: expired.error } : {}) } : {}),
    })
    const sent = await deps.send({ subject, markdown, opKey: ep.opKey, expiresAt: ep.expiresAt })
    ep.letterId = typeof sent === 'string' ? sent : sent.letterId
    if (typeof sent !== 'string' && sent.joined) ep.joinedLetter = true
    else delete ep.joinedLetter
    if (expired) ep.expiredTold = true
    await save()
    log.session.warn(expired ? 'ssh certificate expired: letter sent' : 'ssh certificate expires soon: letter sent', { letterId: ep.letterId, hosts: ep.hosts, expiresAt: new Date(ep.expiresAt).toISOString(), ...(ep.joinedLetter ? { joined: true } : {}) })
  }

  function check(): Promise<void> {
    const run = () => serial(async () => {
      try {
        // Before the step: the message that it ran out goes out under a title that says so.
        await deps.refreshLetters?.().catch((err) => {
          log.session.warn('the open sign-in letters could not be written again', { error: err instanceof Error ? err.message : String(err) })
        })
        await checkOnce()
      } catch (err) {
        // A step that failed (a store write, a config read) tries again soon: the clock never stops.
        arm(NEAR_EVERY_MS)
        throw err
      }
    }, undefined)
    // The heartbeat is of every check, not of the timer: the user's presence checks once a minute and
    // sets the timer anew each time, so while they are at the machine the timer itself never rings.
    return beat ? beat.pass(run) : run()
  }

  async function checkOnce(): Promise<void> {
    await loaded
    // A delivered warning remains the one thread even if its plugin disappears. Explicit
    // opt-out archives a core letter only; another owner's letter is not ours to archive.
    if (await handedOff('ahead')) {
      if (episode && !episode.outsideLetter) await close('certificate reminder explicitly handed off')
      arm(CHECK_EVERY_MS)
      return
    }
    const hosts = await deps.hosts()
    const byHost = new Map(hosts.map((h) => [h.host, h] as const))
    const expiry = new Map<string, number>()
    for (const h of hosts) {
      // Infinity (valid forever) proves a renewal; it never opens an episode.
      const at = await deps.certExpiry(h.host).catch(() => null)
      if (at !== null) expiry.set(h.host, at)
    }
    if (episode) {
      // A host gone from Settings leaves it; with none left, nothing waits on the letter.
      episode.hosts = episode.hosts.filter((h) => byHost.has(h))
      episode.labels = [...new Set(episode.hosts.map(h => byHost.get(h)!.label || h))]
      if (episode.hosts.length === 0) { await close('its hosts left Settings'); arm(CHECK_EVERY_MS); return }
      // Renewed: the certificate its hosts use now outlives the one the letter is about.
      // A host whose certificate could not be read says nothing either way.
      const known = episode.hosts.filter((h) => expiry.has(h))
      if (known.length > 0 && known.every((h) => expiry.get(h)! > episode!.expiresAt + SAME_CERT_MS)) await close('a renewed certificate is in place', true)
    }
    if (!episode) {
      const soonest = Math.min(...[...expiry.values()].filter(Number.isFinite))
      if (!Number.isFinite(soonest)) { arm(CHECK_EVERY_MS); return }
      if (soonest !== cleared && soonest > now()) {
        // Not the letter this expiry closed only: one an earlier expiry opened can still ask for it.
        await deps.renewed?.(soonest - SAME_CERT_MS).then(() => { cleared = soonest }).catch((err) => {
          log.session.warn('ssh certificate renewed, but the open sign-in letters could not be cleared', { error: err instanceof Error ? err.message : String(err) })
        })
      }
      const time = warningTime(soonest)
      if (!certificateWarningDue(time)) { arm(certificateWarningCheckMs(time, CHECK_EVERY_MS)); return }
      if (now() >= soonest && await handedOff('expired')) { arm(CHECK_EVERY_MS); return }
      const same = hosts.filter((h) => expiry.has(h.host) && Math.abs(expiry.get(h.host)! - soonest) <= SAME_CERT_MS)
      const opKey = letterOpKey(SSH_CERT_EXPIRY.id, String(soonest))
      if (retired.includes(opKey)) { arm(CHECK_EVERY_MS); return }
      episode = {
        opKey,
        expiresAt: soonest, hosts: same.map((h) => h.host), labels: [...new Set(same.map((h) => h.label || h.host))], openedAt: now(),
      }
      await save()
    }
    // The other sender's letter it joined no longer asks the user, and the certificate still waits:
    // this warning stands on its own again (its expired turn, if told there, is told again too).
    if (episode.joinedLetter && episode.letterId && deps.joinedLetterOpen && !(await deps.joinedLetterOpen(episode.letterId))) {
      log.session.info('ssh certificate: the letter it joined was closed by its sender; warning on its own', { letterId: episode.letterId, expiresAt: episode.expiresAt })
      // A sign-in failure joined to it (host-auth-alert.ts) is let go too, so it can be told again.
      void deps.onLetterClosed?.(episode.letterId).catch(() => {})
      delete episode.letterId
      delete episode.joinedLetter
      delete episode.expiredTold
      await save()
    }
    if (!episode.letterId && !episode.expiredTold && !episode.signInWorks) {
      const warning = await deps.warningLetter?.(episode.expiresAt)
      if (warning) {
        episode.letterId = warning.letterId
        episode.outsideLetter = true
        await save()
        log.session.info('ssh certificate warning handed off to delivered inbox letter', {
          by: warning.by, letterId: warning.letterId, expiresAt: episode.expiresAt, phase: 'ahead',
        })
      }
    }
    // First seen past the expiry (held until now, or the server was down): a fresh sign-in first,
    // then the letter that it ran out, never a warning about a time already gone.
    if (!episode.letterId && !episode.expiredTold && now() >= episode.expiresAt && !episode.signInWorks) {
      const probe = await deps.freshSignIn(episode.hosts[0]!).catch((err) => ({ ok: false, unknown: true, error: err instanceof Error ? err.message : String(err) }))
      if (probe.ok) {
        episode.signInWorks = true
        await save()
        log.session.info('ssh certificate expired but a fresh sign-in works: no letter', { hosts: episode.hosts })
      } else if (probe.unknown) {
        arm(NEAR_EVERY_MS)
        return
      } else if (await loginLetterFirst(probe.error)) {
        // The sign-in failure letter got there first (it waits a minute, this check two after a
        // start): it is the one letter for this expiry, now with the renewal step.
      } else {
        try { await send({ ...(probe.error ? { error: probe.error } : {}) }) } catch (err) {
          log.session.warn('ssh certificate letter could not be sent; trying again', { error: err instanceof Error ? err.message : String(err) })
          arm(NEAR_EVERY_MS)
          return
        }
      }
    }
    if (!episode.letterId && !episode.signInWorks && !episode.expiredTold) {
      try { await send() } catch (err) {
        log.session.warn('ssh certificate letter could not be sent; trying again', { error: err instanceof Error ? err.message : String(err) })
        arm(NEAR_EVERY_MS)
        return
      }
    }
    // Past the expiry: a fresh sign-in says whether it really stopped working.
    if (now() >= episode.expiresAt && !episode.expiredTold && !episode.signInWorks) {
      const probe = await deps.freshSignIn(episode.hosts[0]!).catch((err) => ({ ok: false, unknown: true, error: err instanceof Error ? err.message : String(err) }))
      if (probe.ok) {
        // It still signs in without that certificate: nothing to renew, the letter goes.
        episode.signInWorks = true
        await save()
        try { await deps.archive({ ...(episode.letterId ? { letterId: episode.letterId } : {}), opKey: episode.opKey }) } catch { /* the renewal or hosts check archives it later */ }
        log.session.info('ssh certificate expired but a fresh sign-in works: letter archived', { letterId: episode.letterId })
      } else if (!probe.unknown) await tellExpired(probe.error)
    }
    const done = episode.expiredTold || episode.signInWorks
    arm(done ? CHECK_EVERY_MS : Math.max(5_000, Math.min(NEAR_EVERY_MS, episode.expiresAt - now() + 5_000)))
  }

  return {
    start: () => { beat ??= watchLoop('ssh-login-expiry', CHECK_EVERY_MS, { now }); arm(FIRST_CHECK_MS) },
    check,
    episode: async () => { await chain; await loaded; return episode },
    holdsLetter: async (ref) => {
      await loaded
      // A fresh sign-in that still works archived the letter: nothing waits on it (joinLetter agrees).
      return !!episode && !episode.signInWorks && (episode.letterId === ref.id || (!!ref.op && episode.opKey === ref.op))
    },
    joinLetter: (hosts, error, opts = {}) => serial(async () => {
      await loaded
      if (await handedOff('ahead')) return null
      if (!episode?.letterId || episode.signInWorks || !hosts.some((h) => episode!.hosts.includes(h))) return null
      if (opts.pastExpiry && now() < episode.expiresAt) return null
      // Another sender's letter it joined and that sender closed meanwhile: not one to reopen (the
      // next check sends this warning on its own).
      if (episode.joinedLetter && deps.joinedLetterOpen && !(await deps.joinedLetterOpen(episode.letterId))) return null
      if (now() >= episode.expiresAt) await tellExpired(error)
      return episode.letterId
    }, null),
    letterGone: (letterId) => serial(async () => {
      await loaded
      if (!episode?.signInLetter || episode.letterId !== letterId) return
      delete episode.letterId
      delete episode.signInLetter
      delete episode.expiredTold
      await save()
      log.session.info('ssh certificate expired: the sign-in letter it told was archived; checking again', { letterId })
      arm(5_000)
    }, undefined),
    stop: () => { stopped = true; beat?.stop(); if (timer) clearTimer(timer); timer = null },
  }
}

// ── Server wiring ──

/**
 * Explicit opt-out, or (past expiry) a delivered sign-in letter. Ahead of expiry an ownership
 * claim never suppresses the warning: warningLetter adopts a proven delivered inbox letter.
 */
export async function certLetterHandedOff(
  sshCertLetter: boolean | undefined, nowMs = Date.now(), dir?: string, phase: 'ahead' | 'expired' = 'ahead',
  isOpen?: (letterId: string) => Promise<boolean>,
): Promise<boolean> {
  if (sshCertLetter === false) return true
  const { readSignInOwnerLetter } = await import('../sign-in-ask.js')
  if (phase === 'expired') return !!(await readSignInOwnerLetter(nowMs, dir, isOpen))
  return false
}

/** The argv of the fresh sign-in check: a new connection, never a master, running `true`. */
export function certSignInArgs(t: SshTarget): string[] {
  return ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', 'ConnectTimeout=15',
    '-o', 'ControlMaster=no', '-o', 'ControlPath=none', ...sshAliasOptions(t), ...(t.port ? ['-p', String(t.port)] : []), sshDestination(t), 'true']
}

let running: CertExpiryAlert | null = null

/** The running alert (host-auth-alert.ts joins its letter), or null. */
export function runningCertExpiryAlert(): CertExpiryAlert | null {
  return running
}

/**
 * Watch the SSH certificates of the configured remote hosts (primary only, next to
 * startHostAuthAlert). `WALNUT_SSH_CERT_LETTER=0` turns it off; so does the host fixture.
 */
export async function startCertExpiryAlert(opts: { enabled?: boolean }): Promise<() => void> {
  if (opts.enabled === false || process.env.WALNUT_SSH_CERT_LETTER === '0') return () => {}
  // A test server never runs a real ssh (the exec guard refuses it), unless a check asks for this one.
  if (process.env.VITEST && process.env.WALNUT_SSH_CERT_LETTER !== '1') return () => {}
  const { archiveAlertLetter, sendLetterOnce, agentReply, getLetter } = await import('../human-inbox/store.js')
  const { getConfig } = await import('../config-manager.js')
  const { walnutLetterLanguage } = await import('../human-inbox/walnut-letters/languages.js')
  const { linkTarget } = await import('./link.js')
  const { CLOUD_BOX_HOST_ALIAS } = await import('./cloud-box-host.js')
  const { certSignedAt, sshCertificateExpiry } = await import('../../providers/ssh-credential-evidence.js')
  const { togetherReader } = await import('../human-inbox/walnut-letters/sign-in-together.js')
  const { execFile } = await import('../../lib/spawn-off-thread.js')
  const targetOf = async (host: string): Promise<SshTarget | null> => {
    const t = linkTarget(host, await getConfig())
    return t.via || !t.hostname ? null : t
  }
  const { readCertificateWarning } = await import('../sign-in-ask.js')
  const { credentialHost } = await import('./credential-host.js')
  let alert: CertExpiryAlert
  const presence = watchCertificatePresence(Date.now, () => { void alert?.check() })
  const watchedHosts = async () => {
    const config = await getConfig()
    // Not the leading machine's own row: this machine signs in to no ssh door of its own (hosts/this-machine-row.ts).
    return Promise.all(withoutOwnRows(config, Object.entries(config.hosts ?? {}))
      .filter(([key, def]) => key !== '__local__' && key !== CLOUD_BOX_HOST_ALIAS && def.enabled !== false && (def as { transport?: string }).transport !== 'net' && !reachedOnlyThroughDoor(def))
      .map(async ([key]) => ({ host: key, label: (await credentialHost(key, config)).label })))
  }
  const certExpiry = async (host: string) => {
    const t = await targetOf(host)
    return t ? sshCertificateExpiry(sshDestination(t)) : null
  }
  /**
   * When this machine's whole sign-in was last done, or undefined. Where the user named one command that
   * renews this machine, a certificate signed anew means that command ran, so the login cookie is new
   * too. 2026-12-26: the letter also asked for the cookie, and stayed open nine minutes after he had
   * signed in, until another check read the cookie. Nothing named: a certificate proves only itself.
   * Another sender's letter stays that sender's to close (clearRenewedSignIns).
   */
  const wholeSignInAt = async (): Promise<number | undefined> => {
    if (!(await togetherReader(await getConfig(), 'en'))('__local__')) return undefined
    const ends = (await Promise.all((await watchedHosts()).map((h) => certExpiry(h.host).catch(() => null)))).filter((t): t is number => t !== null)
    // The oldest of them all: one a tool renews by itself for one host is no sign-in of the user's.
    const signed = ends.map((t) => certSignedAt(t))
    return signed.length && signed.every((t) => t !== undefined) ? Math.min(...signed as number[]) : undefined
  }
  alert = createCertExpiryAlert({
    warningLetter: (expiresAt) => readCertificateWarning(expiresAt),
    online: presence.online,
    ownerLabel: async () => (await credentialHost('__local__', await getConfig())).label,
    hosts: watchedHosts,
    certExpiry,
    freshSignIn: async (host) => {
      // A trial start speaks to no host (daemon-dial-gate.ts): it cannot tell.
      if (trialDialRefusal(host)) return { ok: false, unknown: true }
      const t = await targetOf(host)
      if (!t) return { ok: false, unknown: true }
      const args = certSignInArgs(t)
      return new Promise((resolve) => {
        execFile('ssh', args, { timeout: 30_000, encoding: 'utf-8' }, (err, _stdout, stderr) => {
          if (!err) { resolve({ ok: true }); return }
          const said = String(stderr ?? '').trim() || (err instanceof Error ? err.message : String(err))
          // Only a refused sign-in is the certificate's; a host that is down says nothing of it.
          resolve(/permission denied|certificate|publickey/i.test(said) ? { ok: false, error: said.slice(0, 300) } : { ok: false, unknown: true })
        })
      })
    },
    send: async ({ subject, markdown, opKey, expiresAt }) => {
      const { letter, joined } = await sendLetterOnce({
        subject, type: 'review', markdown, sender: { sessionId: 'external', host: 'local' },
        credentialAsk: { host: '__local__', kind: 'ssh-certificate', expiresAt },
      }, { opKey })
      // Another sender's letter about this machine (not one of this alert's own, op-keyed).
      return joined && !letter.createdByOp?.startsWith(`${SSH_CERT_EXPIRY.id}:`) ? { letterId: letter.id, joined: true } : letter.id
    },
    // Walnut's own turn, written by this primary process (into its own letter or one it joined).
    addTurn: async (letterId, text) => { await agentReply(letterId, { text }, { sender: { sessionId: 'external', host: 'local' } }) },
    // Only this machine's certificate is renewed: a letter that asks for more stays for that (archiveAlertLetter).
    archive: async ({ letterId, opKey }) => archiveAlertLetter({ ...(letterId ? { letterId } : {}), opKey }, {
      done: { host: '__local__', kinds: ['ssh-certificate'] }, reason: SSH_CERT_DONE[await walnutLetterLanguage()],
    }).then((r) => r !== 'narrowed' && r !== 'kept'),
    renewed: async (expiredBefore) => {
      const { clearRenewedSignIns } = await import('../human-inbox/sign-in-renewed.js')
      await clearRenewedSignIns({ host: '__local__', kinds: ['ssh-certificate'], expiredBefore })
      const askedBefore = await wholeSignInAt()
      if (askedBefore !== undefined) await clearRenewedSignIns({ host: '__local__', kinds: ['login-cookie', 'login'] }, { askedBefore })
    },
    refreshLetters: async () => (await import('../human-inbox/sign-in-refresh.js')).refreshSignInLetters(),
    joinedLetterOpen: async (letterId) => {
      const l = await getLetter(letterId, { deferBodies: true })
      return !!l && !l.settled && !(l.archived && l.archivedReason)
    },
    loginHint: async () => {
      const hint = (await getConfig()).ssh_login_hint
      return typeof hint === 'string' ? hint : undefined
    },
    together: async (l) => (await togetherReader(await getConfig(), l))('__local__'),
    handedOff: async (phase) => certLetterHandedOff((await getConfig()).ssh_cert_letter, Date.now(), undefined, phase),
    loginLetterOf: async (hosts, sinceMs) => (await (await import('./host-auth-alert.js')).runningHostAuthAlert()?.loginLetterFor(hosts, sinceMs)) ?? null,
    onLetterClosed: async (letterId, opts) => { await (await import('./host-auth-alert.js')).runningHostAuthAlert()?.unjoin(letterId, opts) },
    language: walnutLetterLanguage,
  })
  running = alert
  alert.start()
  // Read once now, minutes before the first check: an open sign-in letter or card is written again right
  // after a start, and says when the certificate was signed (certSignedAt) only once it has been read.
  void (async () => { for (const { host } of await watchedHosts()) await certExpiry(host) })().catch((err: unknown) => {
    log.session.warn('ssh certificates: not read at the start; the first check reads them', { error: err instanceof Error ? err.message : String(err) })
  })
  return () => {
    alert.stop()
    presence.stop()
    if (running === alert) running = null
  }
}
