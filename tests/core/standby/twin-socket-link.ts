/**
 * A link over one WebSocket to a session daemon, in the shape the server's DaemonConnection has
 * (twin-link.ts, and a leader process a test kills: fixtures/send-and-die.ts). No vitest import:
 * a fixture process loads it too. It fails like the server's link: a closed socket is `lost`, no
 * socket is `no-link`, a command past its deadline is `no-answer`; and it sends an fs.writePart part
 * given as bytes as DaemonConnection does: one binary frame to a daemon that reads it
 * ('fs-write-part-raw-v1'), else base64 text.
 */
import { WebSocket } from 'ws'
import { markLinkFailure } from '../../../src/providers/link-failure.js'
import type { DaemonLink } from '../../../src/core/standby/remote-transport.js'
import { encodeWritePartFrame, WRITE_PART_RAW_CAPABILITY } from '../../../src/providers/write-part-frame.js'

/** The frames the links sent (fs.writePart as binary or as text), and every such text frame's own bytes when `record` is on. */
export interface FrameCounts { binary: number; text: number; writePartText: string[]; record: boolean }

/** What a link over one socket reads of its twin: the hello's capabilities, those hidden, the frame counts, the next id. */
export interface LinkView {
  caps(): string[]
  hidden: ReadonlySet<string>
  frames: FrameCounts
  nextId(): number
}

/** A link over one socket to a daemon, failing like the server's (lost, no-link, no-answer). */
export function socketLink(sock: WebSocket, view: LinkView): DaemonLink {
  const can = (name: string) => view.caps().includes(name) && !view.hidden.has(name)
  return {
    hasCapability: can,
    send(cmd, params = {}, timeoutMs = 30_000) {
      if (sock.readyState !== WebSocket.OPEN) return Promise.reject(markLinkFailure(new Error('no link to the daemon'), 'no-link'))
      const id = view.nextId()
      return new Promise((resolve, reject) => {
        const done = () => { clearTimeout(timer); sock.off('message', onMessage); sock.off('close', onClose) }
        const timer = setTimeout(() => { done(); reject(markLinkFailure(new Error(`${cmd}: no answer`), 'no-answer')) }, timeoutMs)
        const onMessage = (data: Buffer) => {
          let msg: Record<string, unknown>
          try { msg = JSON.parse(data.toString()) as Record<string, unknown> } catch { return }
          if (msg.id === id) { done(); resolve(msg) }
        }
        const onClose = () => { done(); reject(markLinkFailure(new Error(`${cmd}: the link went`), 'lost')) }
        sock.on('message', onMessage)
        sock.once('close', onClose)
        // As DaemonConnection sends it: a part given as bytes rides one binary frame to a daemon
        // that reads it ('fs-write-part-raw-v1'), else base64 text.
        const raw = cmd === 'fs.writePart' && params.data instanceof Uint8Array ? params.data : null
        if (raw && can(WRITE_PART_RAW_CAPABILITY)) {
          const { data: _data, ...head } = params
          view.frames.binary++
          sock.send(encodeWritePartFrame({ id, cmd, ...head }, raw))
          return
        }
        const text = JSON.stringify(raw ? { id, cmd, ...params, data: Buffer.from(raw).toString('base64') } : { id, cmd, ...params })
        view.frames.text++
        if (view.frames.record && cmd === 'fs.writePart') view.frames.writePartText.push(text)
        sock.send(text)
      })
    },
  }
}

/**
 * A link of its own to the daemon on `port` (another process's, e.g. a leader a test kills), after
 * its hello: what the daemon advertised is what it may use.
 */
export async function dialDaemonPort(port: number): Promise<DaemonLink & { close(): void }> {
  const sock = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}`, { maxPayload: 64 * 1024 * 1024 })
    s.once('open', () => resolve(s))
    s.once('error', (err) => reject(markLinkFailure(err, 'no-link')))
  })
  let caps: string[] = []
  let id = 1
  const l = socketLink(sock, { caps: () => caps, hidden: new Set(), frames: { binary: 0, text: 0, writePartText: [], record: false }, nextId: () => id++ })
  const hello = await l.send('hello', {}, 10_000)
  caps = Array.isArray(hello.capabilities) ? (hello.capabilities as string[]) : []
  return { ...l, close: () => sock.terminate() }
}
