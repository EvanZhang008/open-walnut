/**
 * The small records a session's rules keep on its task (types.ts Task), one interface per rule.
 * Types only and no imports but types: the web console type-checks types.ts, and each rule's own
 * module (named above its records) imports the server and re-exports them.
 */
import type { SessionEngine, SessionMode, Task } from '../types.js';

// project-launch-defaults.ts

/** Where one launch value came from. `fallback`: the default engine was out of usage. */
export type LaunchValueSource = 'task' | 'project' | 'global' | 'fallback' | 'folder';

/** Recorded on a session at its start (SessionRecord.launch_source): what decided each value. */
export interface LaunchSourceRecord {
  engine: LaunchValueSource;
  model: LaunchValueSource;
  mode: LaunchValueSource;
  /** The project whose defaults applied, when any did. */
  project?: string;
  /** What the start ran on (model: the CLI's or the adapter's id; absent = the engine's default;
   *  mode absent = the launch default): a later change in the session reads as its own pick. */
  started?: { engine: SessionEngine; model?: string; mode?: SessionMode };
}

// ../program-owner.ts

/** The owner as a task stores it. `key_hash` is hex SHA-256 of the key; it proves nothing alone. */
export interface ProgramOwner {
  label: string
  host: string
  key_hash: string
  at: string
}

// team-stop.ts

export interface TeamStopMember {
  id: string;
  title: string;
  /** Routines and triggers this stop paused (resume turns them back on). */
  triggers?: string[];
  /** Asks of other members this stop withdrew (resume puts them back to pending). */
  asks?: string[];
  /** The wait clock this stop took off. */
  wait_until?: string;
}

export interface TeamStopRecord {
  at: string;
  /** "human" or "task:<id>". */
  by: string;
  when: 'now' | 'turn_end';
  /** Only the wake sources were paused; the sessions kept running. */
  keptSessions?: boolean;
  members: TeamStopMember[];
  /** Sessions a `turn_end` stop waits on, so a restart still stops them (resumeTeamStopWaits). */
  at_turn_end?: { taskId: string; sessionId: string }[];
}

// needs-recheck.ts

export interface NeedsRecheck {
  /** When the last re-check note went in (ISO). */
  at: string;
  /** Notes sent in a row while the task kept asking the user (in any words: a session rewords
   *  its ask at every turn). Cleared once its status no longer asks the user. */
  count: number;
  /** The ask the last note was about. */
  ask: string;
  /** Its decision (ask-decision.ts): another decision starts its own count; other words do not. */
  decision?: string;
}

// matter-news.ts

export interface MatterNews {
  /** The ask the notes were about: a status ask's decision id, or a letter id. */
  ask: string;
  /** The tasks whose news on it was already brought in (`<id>`, and `<id>:done` once it finished). */
  told: string[];
}

// card-answered.ts

/** A card the task pointed its decision at and was told of: his later words there reach it too, while it holds that decision. */
export interface CardFollow {
  /** The card: its task or Org node, and its id. */
  node: string;
  threadId: string;
  /** The time of the newest word of his it was told. */
  at: string;
  /** The pointed decision: its id, when it had one, and the key of its words (card-pointer.ts). */
  decision?: string;
  key: string;
  /** Told that nobody asks him there any more, the card still open: not told that again until he writes there. */
  quiet?: true;
}

// pick-follow.ts

/** A card the task was told his pick on, whichever way: told again when another pick stands there. */
export interface PickFollow {
  node: string;
  threadId: string;
  /** The decision's id, when it has one. */
  decision?: string;
  /** His message whose pick the task was told last; empty: told that none stands. */
  pick: string;
  /**
   * Not told yet: he answered there what the task asked him too, and its own question ended by that (decision-twins.ts).
   * `at`: the time of his answer; `key`: the key of the question he answered; `ask`: the task's own question, masked and cut;
   * `cards`: its cards that asked it, none for one its report alone asked. An older Walnut tells it as a pick that changed.
   */
  owed?: { at: string; key: string; ask: string; cards: string[] };
}

// standing-asks.ts

export interface StandingAsk {
  /** The task's own ask the note was about (ask-standing.ts placeKey); empty: a write the check refused. */
  ask: string;
  /** The place that keeps the decision. */
  with: string;
  at: string;
  /** That place, followed until it stops asking: its node, its card (none: its status) and what it asked. */
  node?: string;
  threadId?: string;
  said?: string;
  /** The decision that place asked then (a card's id, a status ask's), and the key of its whole question: how it is known again in other words. */
  decision?: string;
  key?: string;
  /** When the task was told that place stopped asking it: followed no more (the pair stays told). */
  ended?: string;
  /** How it ended, when his words are there: his choice (kept only when it may be told), or words of his to read. */
  how?: 'answered' | 'spoke';
  chose?: string;
  /** The place's words and title may not be told to this task (the privacy rule, when it ended). */
  quiet?: true;
  /** The place asks in other words under another id, read as another decision or, in the pass's tries, not at all: the mark holds the task's ask back no more (standing-reask.ts). */
  apart?: 'other' | 'unread';
  /** The task asked that decision again after the end and was refused once (ask-repeat.ts refuseRepeat). */
  again?: string;
}

// recheck-watch.ts

export interface RecheckWatch {
  /** The trigger (routine id). */
  trigger: string;
  /** "ask" = the task's own ask of the user, whatever its words; else a letter id. */
  watches: string;
  /** When it was recorded (ISO). */
  at: string;
  /** With "ask": the ask it was armed for (same-ask.ts askKey). Its runs count as that ask's check
   *  only (user-status-sync.ts askCheckedAtOf); a watch with none (an older one, or one armed
   *  before the session asked) checks nothing and the re-check keeps its clock. */
  key?: string;
}

// task-watch.ts

export interface TaskWatch {
  /** The task whose session hears the answers. */
  by: string;
  by_name?: string;
  every_ms: number;
  set_at: string;
  /** The last time the clock ran out (asked, or found nothing new). */
  polled_at?: string;
  /** Since when the watcher had no session to hear an answer (watch-guard/sources.ts). */
  unheard_since?: string;
}

// last-words.ts

export interface WorkWords {
  /** Where its work stands and what comes next, as the task said while it worked (working-status.ts). */
  now: string;
  next?: string;
  /** When it said so: the board shows these while they are newer than its report's own. */
  at: string;
  session_id: string;
}

export interface LastWords {
  /** Its last message, as plain text and cut to the part a status line can show. */
  text: string;
  /** When Walnut read it: words read before the task's latest phase move describe an older turn. */
  at: string;
  session_id: string;
}
