/**
 * The part of the send-once harness (send-once-server.ts) that voice mode's walk needs
 * (WalnutUITests/VoiceLostLinkUITests.swift): the link between the phone and the Mac goes and comes
 * back, and a voice engine that hears the words the test chose.
 *
 *   up    every request goes through;
 *   cut   no network: open answers end, and every request loses its connection;
 *   away  the Mac does not answer, first by failing, then by hanging: drafts and the first
 *         `AWAY_FAILS` uploads of each recording lose their connection, everything else waits with no
 *         answer until the link is up again, and answers already open go quiet.
 *
 * A recording is stored by the real server; only its words are made up (a CI runner has no voice
 * engine). They are the ones set when it was first asked about, however often it is asked again.
 */
import type http from 'node:http'

export type MacLink = 'up' | 'cut' | 'away'
/** What became of one request of the phone, in the order it happened. */
export interface LinkEvent {
  at: string
  method: string
  path: string
  how: 'passed' | 'cut' | 'held' | 'let through' | 'client left' | 'answered'
  /** The words the voice engine gave. */
  said?: string
}

/** A lost upload is asked again once at once (WalnutAPI.perform): both fail, and the take is lost. */
const AWAY_FAILS = 2
const UPLOAD = /^\/api\/v1\/stt\/recordings\/([^/]+)\/chunks$/
const ENGINE = /^\/api\/v1\/stt\/(?:draft|warmup|recordings\/([^/]+)\/(live|transcribe))$/

export class MacGate {
  link: MacLink = 'up'
  events: LinkEvent[] = []
  /** The app's own lines about voice (`POST /api/v1/client-logs`), oldest first. */
  appLog: Array<Record<string, unknown>> = []
  private words = ''
  private wordsOf = new Map<string, string>()
  private lostUploads = new Map<string, number>()
  private waiting = new Set<() => void>()
  private open = new Map<http.ServerResponse, http.IncomingMessage>()
  private upAfterUploads: number | null = null
  private awayWhen: { text: string; afterMs: number } | null = null

  constructor(private readonly note: (o: Record<string, unknown>) => void) {}

  reset(): void {
    this.events = []
    this.appLog = []
    this.words = ''
    this.wordsOf.clear()
    this.awayWhen = null
    this.set('up')
  }

  hears(words: string): void { this.words = words }

  /** `upAfterUploads`: comes back by itself once that many uploads of a recording were lost. */
  set(link: MacLink, upAfterUploads: number | null = null): void {
    this.link = link
    this.upAfterUploads = upAfterUploads
    this.lostUploads.clear()
    this.note({ link })
    for (const [res, from] of this.open) {
      if (link === 'cut') res.destroy()
      else if (link === 'away') from.pause()
      else from.resume()
    }
    if (link !== 'up') return
    for (const go of [...this.waiting]) go()
  }

  /** The Mac goes away `afterMs` after an answer holding `text` ended on the phone's stream. */
  goAwayWhen(text: string, afterMs: number): void { this.awayWhen = { text, afterMs } }

  private add(req: http.IncomingMessage, path: string, how: LinkEvent['how'], said?: string): void {
    const event: LinkEvent = { at: new Date().toISOString(), method: req.method ?? '', path, how, ...(said === undefined ? {} : { said }) }
    this.events.push(event)
    if (how !== 'passed') this.note({ ...event })
  }

  /** False: the phone got no answer to this request, and it goes no further. */
  async admit(req: http.IncomingMessage, res: http.ServerResponse, path: string): Promise<boolean> {
    if (this.link === 'up') { this.add(req, path, 'passed'); return true }
    const recording = UPLOAD.exec(path)?.[1]
    const lost = recording ? (this.lostUploads.get(recording) ?? 0) : 0
    if (this.link === 'cut' || path.endsWith('/stt/draft') || (recording && lost < AWAY_FAILS)) {
      this.add(req, path, 'cut')
      res.destroy()
      if (recording) this.lostUploads.set(recording, lost + 1)
      if (this.upAfterUploads !== null && lost + 1 >= this.upAfterUploads && recording) this.set('up')
      return false
    }
    this.add(req, path, 'held')
    const stayed = await new Promise<boolean>((resolve) => {
      const end = (still: boolean): void => { this.waiting.delete(go); res.off('close', left); resolve(still) }
      const go = (): void => end(true)
      const left = (): void => end(false)
      this.waiting.add(go)
      res.on('close', left)
    })
    this.add(req, path, stayed ? 'let through' : 'client left')
    return stayed
  }

  /** An answer going to the phone: it ends or goes quiet with the link, and is watched for `awayWhen`. */
  follow(res: http.ServerResponse, from: http.IncomingMessage): void {
    this.open.set(res, from)
    res.on('close', () => this.open.delete(res))
    if (!String(from.headers['content-type'] ?? '').includes('event-stream')) return
    let seen = ''
    from.on('data', (chunk: Buffer) => {
      const when = this.awayWhen
      if (!when) { seen = ''; return }
      seen += chunk.toString('utf8')
      const at = seen.indexOf(when.text)
      if (at < 0 || !TURN_END.test(seen.slice(at))) return
      this.awayWhen = null
      setTimeout(() => this.set('away'), when.afterMs)
    })
  }

  /** The voice engine's routes, answered here. False: not one of them. */
  engine(req: http.IncomingMessage, path: string, body: Buffer, answer: (o: unknown) => void): boolean {
    const match = req.method === 'POST' ? ENGINE.exec(path) : null
    if (!match) return false
    const [, id, what] = match
    if (what === 'live') { answer({ accepted: false, receivedBytes: 0, reason: 'ui-harness' }); return true }
    if (path.endsWith('/warmup')) { answer({ ok: true }); return true }
    if (!id) {
      const final = (JSON.parse(body.toString('utf8') || '{}') as { final?: unknown }).final === true
      this.add(req, path, 'answered', this.words)
      answer({ text: this.words, final })
      return true
    }
    const text = this.wordsOf.get(id) ?? this.words
    this.wordsOf.set(id, text)
    this.add(req, path, 'answered', text)
    answer({ text, recordingId: id, primarySaved: true })
    return true
  }

  noteAppLog(body: Buffer): void {
    try {
      const lines = (JSON.parse(body.toString('utf8')) as { lines?: Array<Record<string, unknown>> }).lines ?? []
      this.appLog.push(...lines.filter((l) => String(l.subsystem).startsWith('voice')))
    } catch { /* compressed or cut: nothing to read */ }
  }
}

/** The stream's word that a turn is over. */
const TURN_END = /^event: turn-end$/m
