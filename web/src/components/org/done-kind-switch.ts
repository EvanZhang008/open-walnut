/**
 * The page draws the folded Done group (core/org/thread-done-kind.ts). Imported by every web file that
 * groups or counts threads, so each reads the same groups whichever loads first.
 */
import { drawDoneGroup } from '@open-walnut/thread-groups';

drawDoneGroup();
