import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Tab } from '../types';
import { useFitMenuTop } from '../lib/fitMenu';
import { copyItem, duplicateBlocked, otherTabs, tabsToTheRight } from '../lib/tabMenu';

// Model: web.TabContextMenu — what a tab offers on right-click. It acts on
// the tab that was clicked, which need not be the active one.
export type TabMenuActions = {
  reload: (tab: Tab) => void;
  duplicate: (tab: Tab) => void;
  togglePin: (tab: Tab) => void;
  rename: (tab: Tab) => void;
  observe: (tab: Tab) => void;
  copy: (text: string) => void;
  close: (tab: Tab) => void;
  closeOthers: (tab: Tab) => void;
  closeToTheRight: (tab: Tab) => void;
  // Absent when no closed tab is remembered.
  reopenClosed?: () => void;
};

const WIDTH = 220;

export function TabContextMenu({ tab, tabs, at, actions, onDismiss }: {
  tab: Tab;
  tabs: Tab[];
  at: { x: number; y: number };
  actions: TabMenuActions;
  onDismiss: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const top = useFitMenuTop(ref, at, at.y);

  useEffect(() => {
    function onDown(e: MouseEvent | TouchEvent) {
      if (!ref.current?.contains(e.target as Node)) onDismiss();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.stopPropagation(); onDismiss(); }
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
    };
  }, [onDismiss]);

  const item = (label: string, run: () => void, o: { disabled?: boolean; title?: string } = {}): ReactNode => (
    <button className="overflow-action" role="menuitem" disabled={o.disabled} title={o.title} onClick={() => { onDismiss(); run(); }}>{label}</button>
  );
  const isSession = tab.type === 'session' || tab.type === 'claude-sdk' || tab.type === 'devin';
  const notStarted = isSession && !tab.resumeId;
  const notStartedTitle = notStarted ? 'The session has not started yet' : undefined;
  const blocked = duplicateBlocked(tab);
  const copy = copyItem(tab);

  return createPortal(
    <div
      ref={ref}
      className="tab-overflow-menu tab-context-menu"
      role="menu"
      style={{ top, left: Math.max(4, Math.min(at.x, window.innerWidth - WIDTH - 4)), width: WIDTH }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {item('Reload', () => actions.reload(tab))}
      {item('Duplicate', () => actions.duplicate(tab), {
        disabled: !!blocked,
        title: blocked ?? (tab.type === 'claude-sdk' ? 'Copy the conversation so far into a new, independent session' : undefined),
      })}
      {item(tab.pinned ? 'Unpin' : 'Pin', () => actions.togglePin(tab))}
      {(isSession || copy) && <div className="overflow-divider" />}
      {tab.type === 'claude-sdk' && item('Rename…', () => actions.rename(tab), { disabled: notStarted, title: notStartedTitle })}
      {isSession && item('Observe', () => actions.observe(tab), { disabled: notStarted, title: notStartedTitle ?? 'Open a read-only observation of this session (turns, actions, tokens)' })}
      {copy && item(copy.label, () => actions.copy(copy.text), { disabled: !copy.text, title: notStartedTitle })}
      <div className="overflow-divider" />
      {item('Close', () => actions.close(tab))}
      {item('Close Other Tabs', () => actions.closeOthers(tab), { disabled: otherTabs(tabs, tab.id).length === 0 })}
      {item('Close Tabs to the Right', () => actions.closeToTheRight(tab), { disabled: tabsToTheRight(tabs, tab.id).length === 0 })}
      <div className="overflow-divider" />
      {item('Reopen Closed Tab', () => actions.reopenClosed?.(), { disabled: !actions.reopenClosed })}
    </div>,
    document.body,
  );
}
