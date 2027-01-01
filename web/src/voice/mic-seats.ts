/**
 * The mics drawn under one view, each with what that view may ask of it: the Card view's V starts the one of the field he
 * would write in, and its Enter sends what he said (components/org/card-voice.ts). Anywhere else there is none, and a mic
 * is its own button's alone.
 */
import { createContext } from 'react';

export interface MicSeat {
  /** Its own part of the page. */
  el: () => HTMLElement | null;
  /** Opening, recording, or making words of what it recorded. */
  busy: () => boolean;
  /** It still takes sound, or is about to. */
  open: () => boolean;
  /** Something was said in this take (voice/heard-yet.ts), or its words are on their way. */
  heard: () => boolean;
  /** Words of it were shown, so it is no cough and no hum. */
  sure: () => boolean;
  /** Its button's own press: starts a take, or ends it with its words. */
  toggle: () => void;
  /** Ends the take with no words. */
  discard: () => void;
  /** Ends the take (one not `sure` may turn out to hold no words, which is no failure); done once its words are in the field, or it failed (`error`). */
  finish: () => Promise<{ error: string | null }>;
}

export const MicSeatsContext = createContext<Set<MicSeat> | null>(null);
