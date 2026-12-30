/** Where in the org the work of a thread sits, as the thread list serves it (worked out in thread-where.ts). Types only: the web reads this file. */
export interface WhereNamed { id: string; title: string }

export interface ThreadWhere {
  /** The project of the work; '' is the Inbox. Absent on a VP's own threads, which are of no single project. */
  project?: string;
  /** The VP the project is under. */
  vp?: WhereNamed;
  /** The top task of the team that does it (below the viewer): the task itself when it has none above it. Absent on an Org node's own threads. */
  leader?: WhereNamed;
}
