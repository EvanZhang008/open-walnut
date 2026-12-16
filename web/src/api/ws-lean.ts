/**
 * The client half of lean event frames (server: src/web/ws/lean-frames.ts): the cache that puts
 * back what a lean socket left out lives in src/lib/ws-lean-cache.ts, shared with the session
 * channel's leader end. This socket keeps its default deep copies (its stores edit what they get).
 */
export { LEAN_SIGNATURE, LeanFrameCache } from '../../../src/lib/ws-lean-cache';
