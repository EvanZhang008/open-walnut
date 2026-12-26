/**
 * The room the sliver takes from the timeline's left side, px (ThreadStackFrame works it out).
 *
 * The number changes on every push and pop, and as a custom property on the frame it was inherited:
 * each change restyled every element of the page, the question map's rows (more than half of them)
 * included (C38). So `--thread-sliver-room` is registered not inherited (thread-map.css), and each
 * box whose rules read it gets it itself: the scroll box from the frame, the outline's box and the
 * map from here.
 */
import { createContext, useContext, type CSSProperties } from 'react';

export const SliverRoomContext = createContext(0);

/** The inline style of a box whose rules read `--thread-sliver-room`; undefined without a sliver. */
export function useSliverRoomStyle(): CSSProperties | undefined {
  const room = useContext(SliverRoomContext);
  return room ? { ['--thread-sliver-room' as string]: `${room}px` } : undefined;
}
