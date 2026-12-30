/**
 * Send goes at once while the voice is still recorded or heard, where the view moves on with it (the
 * Card view, components/org/OneCardView.tsx). The message leaves its box through every step a typed
 * one takes, with a mark in the place of the words ("[Voice 0:12]", and an id nobody sees). The one
 * store every such send goes through (api/kept-writes.ts) knows the mark: it keeps the clip with the
 * write, hears it, and puts the words where the mark stands before anything reaches the server.
 */
import { createContext } from 'react';
import { wordsBetween } from '@/utils/dictation-landing';
import { keepVoice, type KeptVoice, type VoiceClip } from './kept-voice';

/** Whether a box here sends at once with its voice; false: Send waits for the words, as everywhere else. */
export const SendsVoiceNow = createContext(false);

/** What each mark of this page stands for: its clip till a write took it, then its words. */
const marks = new Map<string, { voice: KeptVoice; heard?: string }>();
/** The invisible part: four characters that draw nothing and that no trim takes. */
const HIDDEN = '\u2061\u2062\u2063\u2064';
const FOUND = /\[Voice \d+:\d\d\][\u2061-\u2064]{12}/;
const hidden = (): string => Array.from({ length: 12 }, () => HIDDEN[Math.floor(Math.random() * 4)]).join('');
const clock = (secs: number): string => `${Math.floor(secs / 60)}:${String(Math.round(secs) % 60).padStart(2, '0')}`;

/** The text a box sends for `clip`, whose words go between `before` and `after`. The clip is in the browser's own storage when this resolves. */
export async function markedText(clip: VoiceClip, around: { before: string; after: string }): Promise<string> {
  const mark = `[Voice ${clock(clip.secs)}]${hidden()}`;
  marks.set(mark, { voice: { ...await keepVoice(clip, around.before, around.after), mark } });
  return wordsBetween(around, mark);
}

/** The voice a write's body waits for, wherever in it the mark stands. */
export function voiceIn(body: unknown): KeptVoice | undefined {
  const found = body ? FOUND.exec(JSON.stringify(body)) : null;
  return found ? marks.get(found[0])?.voice : undefined;
}

/** `body` with the words in place of the mark. Said to this page too, for a box the message comes back to (textBack). */
export function withWords(body: Record<string, unknown> | undefined, voice: KeptVoice, words: string): Record<string, unknown> {
  const mark = voice.mark;
  if (!mark) return { ...body, text: words };
  const held = marks.get(mark);
  if (held) held.heard = words;
  return over({ ...body }, wordsBetween(voice, mark), words, mark, middleOf(voice, words)) as Record<string, unknown>;
}
/** The words alone, for a text that holds the mark in other surroundings than its box's. */
const middleOf = (v: KeptVoice, words: string): string => words.slice(v.before.trimStart().length).slice(0, words.length - v.before.trimStart().length - v.after.trimEnd().length).trim();
function over(x: unknown, whole: string, words: string, mark: string, middle: string): unknown {
  if (typeof x === 'string') return x.includes(whole) ? x.replace(whole, () => words) : x.replace(mark, () => middle);
  if (Array.isArray(x)) return x.map((y) => over(y, whole, words, mark, middle));
  return x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, over(y, whole, words, mark, middle)])) : x;
}

/**
 * What a box gets back when its message did not go: the words, once they were heard; null when they
 * were not: the message is kept with its recording (unheardWrites), and the box stays empty.
 */
export function textBack(text: string): string | null {
  const found = FOUND.exec(text);
  if (!found) return text;
  return marks.get(found[0])?.heard ?? null;
}
