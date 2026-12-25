import { tabRef, type ProjectWorkspace, type Tab, type TabRef } from '../types';

// Model: server.MoveSession, on the page's side — a session (and those under
// it) went from No Project to a project: what the page keeps about it goes
// along. Pure.

const EMPTY: ProjectWorkspace = { tabs: [], batches: [], bookmarks: [] };

export function moveWorkspace(from: ProjectWorkspace | undefined, to: ProjectWorkspace | undefined, sessionIds: readonly string[]): { from: ProjectWorkspace; to: ProjectWorkspace } {
  const a = from ?? EMPTY;
  const b = to ?? EMPTY;
  const ids = new Set(sessionIds);
  const ofSession = (r: TabRef | null | undefined) => r?.type === 'session' && ids.has(r.key);
  // Its own tab, one that observes it, and those of its subagents. They keep
  // their ids: an unsent draft is kept by them.
  const goes = (t: Tab) => (t.type === 'observe' ? ofSession(t.origin) : t.type === 'subagent' ? ids.has(t.sessionId) : ofSession(tabRef(t)));
  // A review batch goes when everything in it is about these sessions.
  const batchGoes = (x: ProjectWorkspace['batches'][number]) => x.comments.length > 0 && x.comments.every((c) => ofSession(c.tab));
  const split = <T,>(list: readonly T[], f: (x: T) => boolean): [T[], T[]] => [list.filter((x) => !f(x)), list.filter(f)];
  const [tabsStay, tabsGo] = split(a.tabs, goes);
  const [batchesStay, batchesGo] = split(a.batches, batchGoes);
  const [marksStay, marksGo] = split(a.bookmarks, (m) => ofSession(m.tab));
  return {
    from: { tabs: tabsStay, batches: batchesStay, bookmarks: marksStay },
    to: { tabs: [...b.tabs, ...tabsGo], batches: [...b.batches, ...batchesGo], bookmarks: [...b.bookmarks, ...marksGo] },
  };
}
