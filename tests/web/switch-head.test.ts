/**
 * The first words of the line above a session that took over from an earlier one of its task
 * (web/src/components/sessions/switch-head.ts): a move names both machines.
 */
import { describe, it, expect } from 'vitest';
import { switchHead } from '../../web/src/components/sessions/switch-head';

describe('switchHead', () => {
  it('an engine switch on one machine names the engines, as before', () => {
    expect(switchHead({ engine: 'Claude Code', host: 'This Mac' }, { engine: 'Codex', host: 'This Mac' })).toBe('Switched Claude Code → Codex');
  });

  it('a move with the engine kept names both machines, not the same engine twice', () => {
    expect(switchHead({ engine: 'Claude Code', host: 'This Mac' }, { engine: 'Claude Code', host: 'Dev box' })).toBe('Moved This Mac → Dev box');
  });

  it('a move that changed the engine too says both', () => {
    expect(switchHead({ engine: 'Claude Code', host: 'Dev box' }, { engine: 'Codex', host: 'This Mac' })).toBe('Moved Dev box → This Mac, switched Claude Code → Codex');
  });

  it('an earlier session whose row is not known says only the engines', () => {
    expect(switchHead({ engine: 'Claude Code' }, { engine: 'Codex', host: 'Dev box' })).toBe('Switched Claude Code → Codex');
  });

  it('the same engine on the same machine says what the session is, never one name twice', () => {
    const same = { engine: 'Claude Code', host: 'This Mac' };
    expect(switchHead(same, same, 'started')).toBe('Started a new Claude Code session');
    expect(switchHead(same, same, 'resumed')).toBe('Back in the earlier Claude Code session');
    expect(switchHead({ engine: 'Claude Code' }, same)).toBe('Started a new Claude Code session');
  });
});
