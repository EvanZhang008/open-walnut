/**
 * The names of the Walnut MCP tools a session called, written on its record (`mcpToolsCalled`, a
 * leader field) for the server that answers its compaction hook while the leader is away
 * (loaded-tools.ts). Joined with the names the record already holds, and written only when that adds
 * one: a leader whose notes are gone (a start with no file, a session pushed out of the map) must not
 * shorten the one list a host has, and a start writes nothing for a list that only changed its order.
 * A follower writes none (the field is the leader's). Never fails a call.
 */
import { isFollower } from '../server-role.js';
import { getSessionByClaudeId, updateSessionRecord } from '../session-tracker.js';
import { PER_SESSION_MAX } from './loaded-tools.js';

export async function writeToolsOnRecord(sid: string, names: string[]): Promise<void> {
  try {
    if (isFollower()) return;
    const held = (await getSessionByClaudeId(sid))?.mcpToolsCalled;
    const had = Array.isArray(held) ? held.filter((x): x is string => typeof x === 'string') : [];
    if (names.every((n) => had.includes(n))) return;
    await updateSessionRecord(sid, { mcpToolsCalled: [...names, ...had.filter((n) => !names.includes(n))].slice(0, PER_SESSION_MAX) });
  } catch { /* no such record (a session gone, an id that is no session's): the memory still holds it */ }
}
