/**
 * Voice output API client (src/web/routes/voice-v1.ts): which words voice mode
 * says, and the speech for each piece. The phone calls the same routes.
 */

import { apiGet, apiPost } from './client';
import { PcmFeed, parseL16 } from '../voice/pcm-feed';

/** `qwen`: the local voice on the Mac, for Chinese and English pieces (the `local_chinese_voice` experiment). */
export type TtsEngineId = 'elevenlabs' | 'device' | 'qwen';

export interface VoiceStatus {
  /** The engine voice mode reads with. */
  engine: TtsEngineId;
  engines: {
    id: TtsEngineId; available: boolean; reason?: string; model?: string; voice?: string;
    /** The local voice: off, unsupported, not-chosen, setting-up, failed, loading, ready. */
    state?: string;
    languages?: string[];
    percent?: number;
  }[];
  /** The languages read by another engine than `engine` (`zh: 'qwen'`), while that holds. */
  byLanguage?: Record<string, TtsEngineId>;
  /** How fast answers are read (1: as the voice makes it). Absent on an older server. */
  speed?: number;
}

export interface SpokenReply {
  text: string;
  language: string;
  truncated: boolean;
  chunks: string[];
  /** Only when truncated: the rest-on-screen line that ends `text`. */
  rest?: string;
  /**
   * The answer these words belong to, set by this client (voice/voice-answer.ts),
   * never by the server: the speaker reads everything of one answer with one voice.
   */
  turn?: number;
}

/** The server engines a piece can be pinned to. */
export type PinEngineId = Exclude<TtsEngineId, 'device'>;

/** What read a piece: the engine, and its voice ('' when the server did not name one). */
export interface ReadBy {
  engine: PinEngineId;
  voice: string;
}

/** A piece's speech, and what read it (null: the server did not say, an older one). */
export interface SpokenPiece {
  audio: ArrayBuffer | PcmFeed;
  readBy: ReadBy | null;
  /** The speed it is heard at (1: as the voice makes it). */
  speed?: number;
}

/** One piece to speak; `engine` and `voice` pin it to what read an earlier piece of the same answer. */
export interface PieceRequest {
  text: string;
  language?: string;
  previousText?: string;
  nextText?: string;
  engine?: PinEngineId;
  voice?: string;
}

/** `X-Walnut-Tts-Engine` (`<engine>/<model>`) and `X-Walnut-Tts-Voice` (percent-encoded) of a speak answer. */
function readByOf(headers: Headers): ReadBy | null {
  const engine = (headers.get('x-walnut-tts-engine') ?? '').split('/')[0];
  if (engine !== 'elevenlabs' && engine !== 'qwen') return null;
  let voice = headers.get('x-walnut-tts-voice') ?? '';
  try { voice = decodeURIComponent(voice); } catch { /* as it came */ }
  return { engine, voice };
}

/**
 * The person cut the reading of this session's answer short (talked over it, or a tap);
 * `heard` is what was said before that. The session is told with its next message, so it
 * knows what they did not hear. `unheard`: words of its that were not begun. Best effort: an older server has no such route.
 */
export function voiceCut(sessionId: string, heard: string, unheard?: string | null): Promise<{ ok: boolean }> {
  return apiPost<{ ok: boolean }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/voice/cut`, { heard: heard.slice(-4000), ...(unheard ? { unheard: unheard.slice(0, 400) } : {}) }, { timeoutMs: 8000 });
}

/**
 * What the session says now to a voice message it cannot read before its running step ends (an experiment,
 * off by default), or null: it answers the message itself. Best effort: an older server has no such route.
 * `unsaid`: the message before it whose words came too late to be said, so this answer covers that one too.
 */
export async function voiceAside(sessionId: string, text: string, userUuid: string, signal: AbortSignal, unsaid?: string | null): Promise<string | null> {
  return (await apiPost<{ words?: string | null }>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/voice/aside`, { text: text.slice(0, 4000), userUuid, ...(unsaid ? { unsaid } : {}) }, { timeoutMs: 25_000, signal })).words ?? null;
}

export function voiceStatus(): Promise<VoiceStatus> {
  return apiGet<VoiceStatus>('/api/v1/voice/status', undefined, { timeoutMs: 8000 });
}

/**
 * Voice mode opened, or a message went out: the server loads the local voice now (and sets it up the
 * first time), so the first sentence is not the one that waits. Answers
 * at once with the status; the load goes on in the background.
 */
export function warmUpVoice(): Promise<VoiceStatus> {
  return apiPost<VoiceStatus>('/api/v1/voice/warmup', {}, { timeoutMs: 8000 });
}

/**
 * What to say for a reply, or null when nothing in it can be said (only code, a table).
 * `piece`: the text is one part of an answer still streaming (no length budget, no rest line).
 * `language`: the language it is said in (the rest line follows it), instead of the one detected.
 */
export async function spokenReply(text: string, opts: { piece?: boolean; language?: string } = {}): Promise<SpokenReply | null> {
  const body = { text, ...(opts.piece ? { piece: true } : {}), ...(opts.language ? { language: opts.language } : {}) };
  const res = await apiPost<SpokenReply | { text: null }>('/api/v1/voice/spoken', body, { timeoutMs: 8000 });
  return res.text === null ? null : res as SpokenReply;
}

/**
 * A failed piece; `fallback` = the server has no voice now, the device should speak instead.
 * `code` is the route's error code (`tts_unavailable`, `tts_quota`, `tts_failed`), '' when none came.
 */
export class SpeakError extends Error {
  constructor(message: string, readonly status: number, readonly fallback: boolean, readonly code = '') {
    super(message);
    this.name = 'SpeakError';
  }
}

/**
 * How long a piece may take to start: the server waits up to 25 s for the local
 * voice's model to load, gives it up to 8 s for its first audio and the voice behind
 * it 20 s of its own (src/core/tts/index.ts), with room. A streamed piece then plays as long as it
 * is made, under the run's own signal only.
 */
const SPEAK_TIMEOUT_MS = 60_000;

/**
 * The speech of one piece: whole bytes (a few KB of MP3, or WAV from the local
 * voice's cache), or a PcmFeed when the local voice streams it (`audio/L16`),
 * resolved at its first audio so playing can start before the piece is made.
 * A stream that ends before any audio fails like a failed request.
 *
 * `piece.engine` and `piece.voice` pin the piece (an older server ignores them and
 * picks as before); `readBy` is what the server says read it, which the speaker
 * pins the rest of the answer to (voice/voice-speaker.ts).
 */
export async function speakPiece(
  piece: PieceRequest,
  signal?: AbortSignal,
  timeoutMs = SPEAK_TIMEOUT_MS,
): Promise<SpokenPiece> {
  // Not deadlineSignal: this deadline is called off at the first audio.
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DOMException('The operation timed out.', 'TimeoutError')), timeoutMs);
  const limit = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const late = () => new SpeakError(`The voice did not start within ${Math.round(timeoutMs / 1000)}s`, 503, true, 'tts_unavailable');
  try {
    let res: Response;
    try {
      res = await fetch('/api/v1/voice/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // stream: this client plays raw PCM as it comes; an older server ignores the field.
        body: JSON.stringify({ ...piece, stream: true }),
        signal: limit,
      });
    } catch (err) {
      if (deadline.signal.aborted && !signal?.aborted) throw late();
      throw err;
    }
    if (!res.ok) {
      let message = res.statusText;
      let code = '';
      try {
        const data = await res.json() as { error?: { code?: string; message?: string } };
        message = data.error?.message ?? message;
        code = data.error?.code ?? '';
      } catch { /* keep statusText */ }
      throw new SpeakError(message, res.status, res.status === 503 || code === 'tts_unavailable' || code === 'tts_quota', code);
    }
    const readBy = readByOf(res.headers);
    const speed = Number(res.headers.get('x-walnut-tts-speed')) || 1;
    const pcm = parseL16(res.headers.get('content-type'));
    if (!pcm || !res.body) {
      try {
        return { audio: await res.arrayBuffer(), readBy, speed };
      } catch (err) {
        if (deadline.signal.aborted && !signal?.aborted) throw late();
        throw err;
      }
    }
    const feed = new PcmFeed(res.body, pcm, limit, speed);
    try {
      await feed.firstAudio;
    } catch (err) {
      if (signal?.aborted) throw err;
      if (deadline.signal.aborted) throw late();
      throw new SpeakError(`The voice stream ended before any audio: ${err instanceof Error ? err.message : String(err)}`, 503, true, 'tts_unavailable');
    }
    return { audio: feed, readBy, speed };
  } finally {
    // From the first audio on, only the run's own signal ends the piece.
    clearTimeout(timer);
  }
}
