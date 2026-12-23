/**
 * When a page that stays open for days is loaded again: the rules of desktop/WebContentPolicy.swift
 * and WebContentHolds.swift, which hold the measurements behind each number. A newer build of the
 * console loads at the person's next real break; a page that has grown too large gets a new process
 * while nobody looks at it; one that cannot, because of unsaved text, says so on a card, once.
 * No Electron in here: tests/desktop/electron-page-rules.test.ts runs it.
 */
const MINUTE = 60_000

export interface PageRules {
  sampleMs: number
  warnMB: number
  /** From here the page gets a new process once its window is off screen. */
  recycleMB: number
  /** From here on screen too, at the person's next short pause. */
  forceMB: number
  pauseMs: number
  /** How often that pause, or the window leaving the screen, is looked for. */
  pauseCheckMs: number
  staleIdleMs: number
  minAgeMs: number
  /** Samples this far apart had the Mac asleep between them; the page then catches up for a while. */
  wakeGapMs: number
  settleMs: number
  maxSwapsPerHour: number
  /** A page this large that has not answered for this long no longer holds its swap back. */
  unansweredMs: number
  /** How long a page stays large before the card asks: when only the person can end it, and otherwise. */
  spikeMs: number
  quietMs: number
}

export const PAGE_RULES: PageRules = {
  sampleMs: MINUTE, warnMB: 1500, recycleMB: 2200, forceMB: 3500, pauseMs: 3000, pauseCheckMs: 2000,
  staleIdleMs: 5 * MINUTE, minAgeMs: 5 * MINUTE, wakeGapMs: 10 * MINUTE, settleMs: 45_000, maxSwapsPerHour: 3,
  unansweredMs: 10 * MINUTE, spikeMs: 150_000, quietMs: 5 * MINUTE,
}

export interface PageSample { mb: number; ageMs: number; idleMs: number; visible: boolean; stale: boolean }
export type Reason = 'stale_bundle' | 'footprint' | 'footprint_forced'
export type Verdict = { act: 'hold' } | { act: 'go'; reason: Reason } | { act: 'wait'; reason: Reason; why: string }
/** `stuck`: no answer in time, which is not the same as a page that says it holds text. */
export type Unsaved = boolean | 'stuck'

const HOLD: Verdict = { act: 'hold' }

/** One page, from its first sample to its last. */
export class PageJudge {
  private swaps: number[] = []
  private wokeAt = -Infinity
  private lastSampleAt = Infinity
  private heldUntil = 0
  private heldWhy = ''
  private saidUnsaved = false
  private unansweredSince: number | null = null
  private lastUnansweredAt = 0
  private shown = false
  private spentTier = -1
  private largeSince: number | null = null

  constructor(readonly rules: PageRules = PAGE_RULES) {}

  /** A full sample was taken (not a look between two). */
  sampled(now: number): void {
    if (now - this.lastSampleAt >= this.rules.wakeGapMs) this.wokeAt = now
    this.lastSampleAt = now
  }

  verdict(s: PageSample, now: number): Verdict {
    const v = this.wanted(s, now)
    if (v.act === 'hold' || v.reason === 'stale_bundle') this.unansweredSince = null
    return v.act === 'go' && now < this.heldUntil ? { act: 'wait', reason: v.reason, why: this.heldWhy } : v
  }

  private wanted(s: PageSample, now: number): Verdict {
    const r = this.rules
    const reason: Reason | null = s.mb >= r.forceMB ? 'footprint_forced' : s.mb >= r.recycleMB ? 'footprint' : s.stale ? 'stale_bundle' : null
    if (!reason) return HOLD
    const wait = (why: string): Verdict => ({ act: 'wait', reason, why })
    if (now - this.wokeAt < r.settleMs) return wait('just_woke')
    if (s.ageMs < r.minAgeMs) return wait('too_young')
    if (s.visible && reason === 'footprint') {
      return s.stale && s.idleMs >= r.staleIdleMs ? { act: 'go', reason: 'stale_bundle' } : wait('waits_hidden')
    }
    if (s.visible && s.idleMs < (reason === 'stale_bundle' ? r.staleIdleMs : r.pauseMs)) return wait('user_active')
    if (reason !== 'stale_bundle' && this.swaps.filter((t) => now - t < 60 * MINUTE).length >= r.maxSwapsPerHour) return wait('rate_limited')
    return { act: 'go', reason }
  }

  /** What the page said about unsaved text, asked right before a `go`: it goes, or waits a sample. */
  answered(unsaved: Unsaved, reason: Reason, now: number): Verdict {
    if (unsaved === false) { this.clearHold(); return { act: 'go', reason } }
    let why = 'unsaved_work'
    if (unsaved === true) { this.saidUnsaved = true; this.unansweredSince = null }
    else {
      // An answer is asked for about every other sample; a longer gap is not one silence.
      if (this.unansweredSince === null || now - this.lastUnansweredAt > 3 * this.rules.sampleMs) this.unansweredSince = now
      this.lastUnansweredAt = now
      if (!this.saidUnsaved) {
        if (reason === 'footprint_forced' && now - this.unansweredSince >= this.rules.unansweredMs) { this.clearHold(); return { act: 'go', reason } }
        why = 'page_no_answer'
      }
    }
    this.heldUntil = now + this.rules.sampleMs
    this.heldWhy = why
    return { act: 'wait', reason, why }
  }

  private clearHold(): void {
    this.heldUntil = 0
    this.saidUnsaved = false
    this.unansweredSince = null
  }

  /** Whether to look again between samples for the moment a waiting swap may go. */
  wantsLook(v: Verdict): boolean {
    return v.act === 'wait' && (v.why === 'waits_hidden' || (v.why === 'user_active' && v.reason === 'footprint_forced'))
  }

  /**
   * Whether the card is on screen now. The last resort: a swap that only waits for a pause shows
   * nothing for `quietMs`, and a card put off comes back only once the page has grown by another
   * `forceMB`, or in a new process.
   */
  card(mb: number, v: Verdict, now: number): boolean {
    const r = this.rules
    const tier = Math.floor(mb / r.forceMB)
    if (mb < r.warnMB || v.act === 'go') { this.shown = false; this.largeSince = null; return false }
    if (this.shown) { this.spentTier = Math.max(this.spentTier, tier); return true }
    const why = v.act === 'wait' ? v.why : ''
    if (mb < r.recycleMB || ['too_young', 'just_woke', 'waits_hidden'].includes(why)) { this.largeSince = null; return false }
    if (tier <= this.spentTier) return false
    this.largeSince ??= now
    const person = ['unsaved_work', 'page_no_answer', 'rate_limited'].includes(why)
    if (now - this.largeSince < (person ? r.spikeMs : r.quietMs)) return false
    this.shown = true
    this.spentTier = tier
    this.largeSince = null
    return true
  }

  cardPutOff(): void { this.shown = false; this.largeSince = null }

  /** The same process shows the page again: what it holds is asked anew, a card put off stays so. */
  reloaded(): void { this.cardPutOff(); this.clearHold() }

  /** Another process shows the page, however it came: the card may show again. How many swaps there were stays. */
  newProcess(): void { this.reloaded(); this.spentTier = -1 }

  swapped(now: number, counts: boolean): void {
    this.newProcess()
    if (counts) this.swaps = [...this.swaps.filter((t) => now - t < 60 * MINUTE), now]
  }
}

/** The build a page runs, or the server serves, from its entry script; null while a deploy is halfway. */
export const bundleOf = (html: string): string | null => /assets\/index-([A-Za-z0-9_-]+)\.js/.exec(html)?.[1] ?? null

export const memoryWords = (mb: number): string => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`)
