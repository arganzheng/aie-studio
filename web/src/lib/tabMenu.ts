// Model: web.TabContextMenu. What the right-click menu of a tab does to the
// project's list of tabs. Kept free of React so it can be unit-tested.
import { sameTabRef, tabRef, type Tab } from '../types';

// Pinned tabs come first; otherwise the order stays as it is.
export function orderPinned(tabs: readonly Tab[]): Tab[] {
  return [...tabs.filter((t) => t.pinned), ...tabs.filter((t) => !t.pinned)];
}

// Pinning puts the tab last among the pinned, unpinning first among the rest.
export function togglePin(tabs: readonly Tab[], id: string): Tab[] {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return [...tabs];
  const { pinned, ...bare } = tab;
  const next = (pinned ? bare : { ...bare, pinned: true }) as Tab;
  const rest = tabs.filter((t) => t.id !== id);
  return [...rest.filter((t) => t.pinned), next, ...rest.filter((t) => !t.pinned)];
}

// "Close other tabs" / "Close tabs to the right": pinned tabs are kept.
export function otherTabs(tabs: readonly Tab[], id: string): Tab[] {
  return tabs.filter((t) => t.id !== id && !t.pinned);
}
export function tabsToTheRight(tabs: readonly Tab[], id: string): Tab[] {
  const idx = tabs.findIndex((t) => t.id === id);
  return idx < 0 ? [] : tabs.slice(idx + 1).filter((t) => !t.pinned);
}

// A copy goes right after its original (after the pinned ones if that is
// pinned: the copy is not).
export function insertAfter(tabs: readonly Tab[], afterId: string, tab: Tab): Tab[] {
  const idx = tabs.findIndex((t) => t.id === afterId);
  const at = idx < 0 ? tabs.length : idx + 1;
  return orderPinned([...tabs.slice(0, at), tab, ...tabs.slice(at)]);
}

// Why a tab can't be duplicated; null when it can. A Claude (SDK) session is
// copied into a new session; a file simply opens a second time.
export function duplicateBlocked(tab: Tab): string | null {
  if (tab.type === 'file') return null;
  if (tab.type === 'claude-sdk') return tab.resumeId ? null : 'The session has not started yet';
  if (tab.type === 'session' || tab.type === 'devin') return 'Only Claude sessions on the Agent SDK bridge can be copied';
  return 'This kind of tab can\'t be duplicated';
}

export function copyItem(tab: Tab): { label: string; text: string } | null {
  if (tab.type === 'file' || tab.type === 'editor') return { label: 'Copy Path', text: tab.path };
  if (tab.type === 'session' || tab.type === 'claude-sdk' || tab.type === 'devin') {
    return { label: 'Copy Session ID', text: tab.resumeId ?? '' };
  }
  return null;
}

// Tabs the user closed in this page, the latest last.
export type ClosedTab = { projectId: string; tab: Tab; index: number };
const MAX_CLOSED = 25;

export function rememberClosed(stack: readonly ClosedTab[], projectId: string, before: readonly Tab[], ids: ReadonlySet<string>): ClosedTab[] {
  // Right to left, so that reopening goes left to right and each index holds.
  const gone = before.flatMap((tab, index) => (ids.has(tab.id) ? [{ projectId, tab, index }] : [])).reverse();
  return [...stack, ...gone].slice(-MAX_CLOSED);
}

// Put the latest closed tab of the project back where it was. If what it
// showed has been opened again meanwhile, that tab is the one to go to.
export function reopenClosed(stack: readonly ClosedTab[], projectId: string, tabs: readonly Tab[]): { stack: ClosedTab[]; tabs: Tab[]; activate: string } | null {
  const at = stack.map((c) => c.projectId).lastIndexOf(projectId);
  if (at < 0) return null;
  const { tab, index } = stack[at];
  const rest = stack.filter((_, i) => i !== at);
  const open = tabs.find((t) => t.id === tab.id || (tab.type !== 'file' && sameTabRef(tabRef(t), tabRef(tab))));
  if (open) return { stack: rest, tabs: [...tabs], activate: open.id };
  return { stack: rest, tabs: orderPinned([...tabs.slice(0, index), tab, ...tabs.slice(index)]), activate: tab.id };
}
