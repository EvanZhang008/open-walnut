// The scripts the page under test runs before its own (after app-init.js): what its microphones gave and
// read, its voice bar's phases, and the stand-ins for the session (a send that is answered here, a
// socket whose stream and RPCs are answered here). harness.mjs installs them; they change no sound.
export const micScript = (set) => `((set) => {
  const w = window
  w.__phases = []
  w.__mic = []
  w.__micRms = []
  // The class as it is now, before audio-clock.mjs's script lists what the page makes: the meter below is
  // the harness's own, so its clock is never read as one of the page's.
  const Meter = w.AudioContext
  const md = navigator.mediaDevices
  if (!md) return
  // The getUserMedia app-init.js installed (the loop device only), wrapped to note what it gave.
  const orig = md.getUserMedia.bind(md)
  md.getUserMedia = async (c) => {
    const asked = c?.audio
    if (set && c?.audio) c = { ...c, audio: { ...(typeof c.audio === 'object' ? c.audio : {}), ...set } }
    const s = await orig(c)
    const given = s.getAudioTracks()[0]?.getSettings()
    w.__mic.push({ asked, given, label: s.getAudioTracks()[0]?.label })
    const which = w.__mic.length - 1
    // What this mic reads, every 50 ms, through a context with no output device (it plays nothing).
    try {
      const ctx = new Meter({ sinkId: { type: 'none' } })
      const an = ctx.createAnalyser()
      an.fftSize = 1024
      ctx.createMediaStreamSource(s).connect(an)
      const buf = new Float32Array(an.fftSize)
      setInterval(() => {
        an.getFloatTimeDomainData(buf)
        let q = 0
        for (let i = 0; i < buf.length; i++) q += buf[i] * buf[i]
        w.__micRms.push([Math.round(performance.timeOrigin + performance.now()), Math.round(Math.sqrt(q / buf.length) * 10000) / 10000, which])
      }, 50)
    } catch { /* no sampler: the run still counts */ }
    return s
  }
  const stamp = () => {
    const p = document.querySelector('[data-testid="voice-bar"]')?.getAttribute('data-phase') ?? null
    const last = w.__phases[w.__phases.length - 1]
    if (!last || last.phase !== p) w.__phases.push({ t: Math.round(performance.timeOrigin + performance.now()), phase: p })
  }
  new MutationObserver(stamp).observe(document, { attributes: true, childList: true, subtree: true, attributeFilter: ['data-phase'] })
})(${JSON.stringify(set)})`
/** Notes when each note the page starts began: only the waiting cue is made of notes (web/src/voice/waiting-cue.ts). It changes no sound. */
export const cueScript = `(() => {
  window.__cueNotes = []
  const start = OscillatorNode.prototype.start
  OscillatorNode.prototype.start = function (...a) { window.__cueNotes.push(Math.round(performance.timeOrigin + performance.now())); return start.apply(this, a) }
})()`

export const duckScript = (set) => `window.__voiceDuckTune = ${JSON.stringify(set)}`
// The session:send RPC is answered here, so the message is "accepted" with no server session.
export const sendScript = `(() => {
  const send = WebSocket.prototype.send
  WebSocket.prototype.send = function (data) {
    try {
      const parsed = JSON.parse(String(data))
      if (parsed.type === 'req' && parsed.method === 'session:send') {
        const w = window
        w.__voiceSends = [...(w.__voiceSends ?? []), parsed.payload ?? parsed.params ?? parsed.data]
        const messageId = 'm-' + Date.now()
        w.__voiceSendIds = [...(w.__voiceSendIds ?? []), messageId]
        setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'res', id: parsed.id, ok: true, payload: { messageId } }) })), 20)
        return
      }
    } catch { /* not JSON */ }
    return send.call(this, data)
  }
})()`
// The init script of mockSession in tests/e2e/browser/mock-session-harness.ts.
export const mockWsScript = `(({ stream, rpcs }) => {
  const OrigWebSocket = window.WebSocket
  window.WebSocket = class PatchedWebSocket extends OrigWebSocket {
    constructor(url, protocols) {
      super(url, protocols)
      const socketUrl = new URL(String(url), window.location.href)
      if (socketUrl.pathname === '/ws' && !window.__capturedWs) {
        window.__capturedWs = this
        const origSend = this.send.bind(this)
        this.send = (data) => {
          try {
            const parsed = JSON.parse(data)
            if (parsed.type === 'req' && parsed.method === 'session:stream-subscribe') {
              setTimeout(() => {
                window.__mockStreamSubscribed = (window.__mockStreamSubscribed ?? 0) + 1
                this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'res', id: parsed.id, ok: true, payload: window.__mockStreamNow ?? stream }) }))
              }, 10)
              return
            }
            const live = window.__mockRpcs
            const answers = live && Object.prototype.hasOwnProperty.call(live, parsed.method) ? live : rpcs
            if (parsed.type === 'req' && Object.prototype.hasOwnProperty.call(answers, parsed.method)) {
              setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'res', id: parsed.id, ok: true, payload: answers[parsed.method] }) })), 10)
              return
            }
          } catch { /* non-JSON */ }
          origSend(data)
        }
      }
    }
  }
  for (const key of Object.getOwnPropertyNames(OrigWebSocket)) {
    if (key !== 'prototype' && key !== 'length' && key !== 'name') {
      try { window.WebSocket[key] = OrigWebSocket[key] } catch { /* read-only */ }
    }
  }
})(${JSON.stringify({ stream: { blocks: [], isStreaming: false }, rpcs: {} })})`
