/**
 * Working memory: the notes file kept beside a conversation (`<id>.working-memory.md`).
 *
 * Read only. Walnut's own code writes no words here since 2026-12-28: a background model used to
 * rewrite the file without seeing the conversation, and compaction took that as its summary. What is
 * on disk (from then, or written by a person or a session itself) stays and is shown where a console
 * agent lists `working_memory` as a source (context-sources.ts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { WORKING_MEMORY_FILE, workingMemoryFile } from '../constants.js';
import { log } from '../logging/index.js';

/**
 * Resolve the working-memory file for a conversation.
 *
 * It lives beside the conversation's chat file. On first access the deprecated
 * global working-memory.md is moved there ONCE, so an existing user's main
 * conversation keeps its notes.
 *
 * conversationId omitted → fall back to the global file.
 */
function resolveWorkingMemoryPath(agentId?: string, conversationId?: string): string {
  if (!conversationId) return WORKING_MEMORY_FILE;
  const perConv = workingMemoryFile(agentId || 'general', conversationId);
  // Lazy one-time migration: if this conversation has no scratchpad yet but a
  // legacy global one exists with real content, seed from it and retire the global.
  if (!fs.existsSync(perConv) && fs.existsSync(WORKING_MEMORY_FILE)) {
    try {
      const legacy = fs.readFileSync(WORKING_MEMORY_FILE, 'utf-8');
      if (!isWorkingMemoryEmpty(legacy)) {
        fs.mkdirSync(path.dirname(perConv), { recursive: true });
        fs.writeFileSync(perConv, legacy, 'utf-8');
        fs.renameSync(WORKING_MEMORY_FILE, `${WORKING_MEMORY_FILE}.migrated`);
        log.agent.info('working memory migrated to conversation', { agentId: agentId || 'general', conversationId });
      }
    } catch (err) {
      log.agent.warn('working memory migration failed (non-critical)', { error: err instanceof Error ? err.message : String(err) });
    }
  }
  return perConv;
}

/** The headings of the empty file older versions created: a file with nothing under them is empty. */
const SECTION_HEADERS = [
  '# Active Focus',
  '# User Requests',
  '# Decisions & Rationale',
  '# Struggles & Breakthroughs',
  '# Session Status',
  '# Open Threads',
  '# Learnings',
];

/** Read a conversation's working memory content. Returns null if file doesn't exist. */
export function getWorkingMemory(agentId?: string, conversationId?: string): string | null {
  try {
    return fs.readFileSync(resolveWorkingMemoryPath(agentId, conversationId), 'utf-8');
  } catch {
    return null;
  }
}

/** Check if working memory is empty (only template, no real content). */
export function isWorkingMemoryEmpty(content: string | null): boolean {
  if (!content) return true;
  // Strip all section headers and italic descriptions, check if anything meaningful remains
  let stripped = content;
  for (const header of SECTION_HEADERS) {
    stripped = stripped.replace(header, '');
  }
  // Remove italic placeholder lines
  stripped = stripped.replace(/_[^_]+_/g, '');
  // Remove whitespace
  stripped = stripped.replace(/\s+/g, '').trim();
  return stripped.length === 0;
}
