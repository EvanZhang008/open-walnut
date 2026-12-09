import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyGeneratedBlock, generateOpsCatalog, mcpRolesLabel } from '../../scripts/generate-ops-docs.mjs';
import { LISTING_ROLES, listedForRole } from '../../src/ops/op-groups.js';
import { listOps } from '../../src/ops/index.js';

const skillPath = path.resolve('src/data/skills/walnut/SKILL.md');
const target = { path: skillPath, required: true };

describe('generated operations docs', () => {
  it('keeps the shipped Walnut skill in sync with the registry', () => {
    const current = fs.readFileSync(skillPath, 'utf-8');
    expect(applyGeneratedBlock(current, target)).toBe(current);
  });

  it('renders every op and preserves schema details', () => {
    const catalog = generateOpsCatalog();
    for (const op of listOps()) expect(catalog).toContain(`\`${op.name}\``);
    // A union of a string and an enum list keeps both members (search takes types either way since 2026-11-21).
    expect(catalog).toContain('types? (string\\|array<task\\|memory\\|session\\|thread>)');
    expect(catalog).toContain('a comma-separated string (default: task, memory and session;');
    expect(catalog).toContain('array<string>');
  });

  // 2026-12-04 (O20): Claude Code refuses a tool its session does not list before Walnut sees the
  // call, and a task session called approval_list by its MCP name three times after its list became
  // a worker's: the catalog named the tool with no word that its role does not list it. Every op some
  // role does not list says so on its row, and a role's listing change shows in the shipped skill.
  it('marks every op some role does not list as an MCP tool, with the roles that do', () => {
    const catalog = generateOpsCatalog();
    const rowOf = (name: string) => catalog.split('\n').find((l) => l.startsWith(`| \`${name}\` |`)) ?? '';
    let marked = 0;
    for (const op of listOps()) {
      const roles = LISTING_ROLES.filter((r) => listedForRole(r, op.name));
      const row = rowOf(op.name);
      if (roles.length === LISTING_ROLES.length) {
        expect(row, op.name).not.toMatch(/MCP for|CLI only/);
        continue;
      }
      marked++;
      expect(row, op.name).toContain(roles.length ? `MCP for ${roles.join('/')} only` : 'CLI only');
      expect(mcpRolesLabel(op.name)).not.toBeNull();
    }
    expect(marked, 'the worker role lists fewer ops than the org').toBeGreaterThan(0);
    expect(rowOf('approval_list')).toContain('CLI only');
    expect(rowOf('task_get')).not.toMatch(/MCP for|CLI only/);
    expect(fs.readFileSync(skillPath, 'utf-8')).not.toMatch(/Every Claude\s+Code task session gets the tools,/);
  });
});
