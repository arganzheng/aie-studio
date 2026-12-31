import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { archiveSession, bulkSessions, deleteSessionForever, listAllSessions, moveSessionTo, renameAnySession, stopSession, type SubagentInfo } from '../api';
import { useFitMenuTop } from '../lib/fitMenu';
import { NO_PROJECT_ID } from '../types';
import {
  NO_FILTER, bulkNotice, splitEarlier, statusCounts, unreadRowKeys, childSessions, descendantRows, toggleSelected, groupChildren, filterSessions, isFiltering, notFoundSessions, openSessionTabs, sessionRowKey, sessionStatus, sessionsByProject, sessionsByStatus, unstartedElsewhere,
  type PendingTab, type ProjectSection, type StatusSection, type SessionFilter, type SessionKind, type SessionRow, type SessionTabLike, type StatusGroupId,
} from '../lib/sessionList';
import { providerIcon } from './TabBar';
import { Caret } from './Caret';
import { SessionMark } from './SessionMark';
import { SessionSubagents } from './SessionSubagents';

// Model: web.SessionList — the sidebar's Sessions view: every Claude and
// Devin session of every project, with what it is doing right now. Each
// project is a foldable section (model: web.SessionList rule "by project");
// inside one, sessions are newest first. Click a row to open or go to the session; the
// ⋯ menu renames, archives, stops and deletes. Fed by server.ListAllSessions,
// refreshed on a timer while visible and whenever `refreshSignal` changes
// (a session event arrived).
//
// A section is flat (model: web.SessionList rule "flat"): opening or closing a
// session's tab never moves its row, it only toggles the row's "open" mark,
// and clicking an open row goes to its tab. Session tabs that aren't listed
// yet (a fresh session before its first reply) sit on top, in the section of
// whichever project they are in.
//
// "By status" (model: web.SessionList rule "by status", the ◔ button) lays the
// same rows out the other way: every project together, one group per what the
// session needs — Needs you, Working, Ready to review, Done — flat, each row
// naming its project. The choice is kept on this device.
//
// Finished sessions already seen and untouched for three days fold away under
// "Earlier (N)" at the end of their section (model: web.SessionList rule
// "earlier"). The chips over the list narrow it to one status group.

const POLL_MS = 5000;
const PROJECTS_OPEN_LS_KEY = 'remote-ide:sessionProjectsOpen';
const SUBAGENTS_OPEN_LS_KEY = 'remote-ide:sessionSubagentsOpen';
const GROUP_BY_LS_KEY = 'remote-ide:sessionGroupBy';
const STATUS_CLOSED_LS_KEY = 'remote-ide:sessionStatusGroupsClosed';
const EARLIER_OPEN_LS_KEY = 'remote-ide:sessionEarlierOpen';

const CHIPS: ReadonlyArray<{ id: StatusGroupId; label: string; title: string }> = [
  { id: 'needs-you', label: 'Needs you', title: 'waiting for you' },
  { id: 'working', label: 'Working', title: 'working, or going on by themselves later' },
  { id: 'ready', label: 'To review', title: 'finished, not looked at yet' },
];

type GroupBy = 'project' | 'status';
function loadGroupBy(): GroupBy {
  try { return localStorage.getItem(GROUP_BY_LS_KEY) === 'status' ? 'status' : 'project'; } catch { return 'project'; }
}

function loadStringSet(key: string): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  } catch { return new Set(); }
}

// The active project's open tabs, owned by App.
export type SessionListWorkspace = {
  tabs: readonly SessionTabLike[];
  activeTabId: string | null;
  onActivateTab: (tabId: string) => void;
  onCloseTab?: (tabId: string) => void;
  // The tabs of every listed project, and going to one in another project.
  projects: readonly { projectId: string; tabs: readonly SessionTabLike[] }[];
  onOpenElsewhere: (projectId: string, tabId: string) => void;
};

// `moving`: the menu shows the projects its session can be moved to.
type Menu = { row: SessionRow | null; tabId: string | null; top: number; left: number; moving?: boolean };

export function SessionList({
  projectId,
  projectNames,
  unread: alerts,
  activeKey,
  refreshSignal,
  onSeen,
  onSearchHistory,
  workspace,
  activeSubagent,
  onOpen,
  onOpenSubagent,
  onNewChild,
  onNew,
  onRenamed,
  onDeleted,
  onArchived,
  onGone,
  moveTargets,
  onMoved,
  onNotice,
}: {
  projectId: string;
  projectNames: ReadonlyMap<string, string>;
  // Row keys (lib/sessionList.sessionRowKey) with a pending alert.
  unread: ReadonlySet<string>;
  // The session in the tab on screen, if any.
  activeKey: string | null;
  refreshSignal: number;
  // The session on screen is still marked unread in the list.
  onSeen?: (row: SessionRow) => void;
  // Model: web.History — search what was said, starting with these words.
  onSearchHistory?: (q: string) => void;
  // Present → rows with an open tab are marked and go to it.
  workspace?: SessionListWorkspace;
  // The subagent in the tab on screen, if any: `<sessionId>:<agentId>`.
  activeSubagent?: string | null;
  onOpen: (row: SessionRow) => void;
  // A subagent row under an expanded Claude session was clicked.
  onOpenSubagent?: (row: SessionRow, s: SubagentInfo) => void;
  // "New child session" on a Claude session's menu. Omitted when Claude is
  // switched off on this device.
  onNewChild?: (row: SessionRow, mode: 'plain' | 'worktree' | 'compacted') => void;
  // Model: web.NewSession — open it for this project, or (no id) for none.
  // Omitted when every provider is switched off on this device.
  onNew?: (projectId?: string) => void;
  // The caller owns the tabs: it retitles / closes the ones showing the session.
  onRenamed: (row: SessionRow, title: string) => void;
  onDeleted: (row: SessionRow) => void;
  // Archived (not unarchived) in the list: the caller closes its tabs.
  onArchived: (row: SessionRow) => void;
  // Several deleted or archived at once: the caller closes their tabs in
  // one go (falls back to onDeleted / onArchived, one by one).
  onGone?: (rows: SessionRow[]) => void;
  // Model: web.SessionList "Move to project…" — where a No Project session
  // can go; the caller moves its tabs and goes to it there.
  moveTargets?: readonly { id: string; name: string; path: string }[];
  onMoved?: (row: SessionRow, sessionIds: string[], toProjectId: string) => void;
  onNotice: (text: string) => void;
}) {
  // Project sections that are unfolded. The project on screen is unfolded
  // whenever it becomes the one on screen; the user may fold it again.
  const [projectsOpen, setProjectsOpen] = useState<Set<string>>(() => loadStringSet(PROJECTS_OPEN_LS_KEY));
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<SessionFilter>(NO_FILTER);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [renaming, setRenaming] = useState<{ key: string; text: string } | null>(null);
  // Session rows (sessionRowKey) whose subagents are shown.
  const [subagentsOpen, setSubagentsOpen] = useState<Set<string>>(() => loadStringSet(SUBAGENTS_OPEN_LS_KEY));
  const [tick, setTick] = useState(0);
  // Select mode (model: web.SessionList "select"): row keys ticked for one action on all of them.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  // How many times the list has been fetched (lib/sessionList.notFoundSessions).
  const [fetches, setFetches] = useState(0);
  const missedSince = useRef(new Map<string, number>());
  // Child groups the user folded (`<session row key>:<label>`); open by default.
  const [groupsClosed, setGroupsClosed] = useState<Set<string>>(new Set());
  const [now, setNow] = useState(() => Date.now());
  const [groupBy, setGroupBy] = useState<GroupBy>(loadGroupBy);
  // Status groups the user folded (StatusGroupId); open by default.
  const [statusClosed, setStatusClosed] = useState<Set<string>>(() => loadStringSet(STATUS_CLOSED_LS_KEY));
  // Sections (project id, or `st:<group>`) whose "Earlier" is unfolded.
  const [earlierOpen, setEarlierOpen] = useState<Set<string>>(() => loadStringSet(EARLIER_OPEN_LS_KEY));
  const menuRef = useRef<HTMLDivElement>(null);
  const menuTop = useFitMenuTop(menuRef, menu, menu?.top ?? 0);
  const seq = useRef(0);

  useEffect(() => {
    setProjectsOpen((prev) => (prev.has(projectId) ? prev : new Set(prev).add(projectId)));
  }, [projectId]);
  useEffect(() => {
    try { localStorage.setItem(PROJECTS_OPEN_LS_KEY, JSON.stringify([...projectsOpen])); } catch {}
  }, [projectsOpen]);
  useEffect(() => {
    try { localStorage.setItem(GROUP_BY_LS_KEY, groupBy); } catch {}
  }, [groupBy]);
  useEffect(() => {
    try { localStorage.setItem(STATUS_CLOSED_LS_KEY, JSON.stringify([...statusClosed])); } catch {}
  }, [statusClosed]);
  useEffect(() => {
    try { localStorage.setItem(EARLIER_OPEN_LS_KEY, JSON.stringify([...earlierOpen])); } catch {}
  }, [earlierOpen]);
  useEffect(() => {
    try { localStorage.setItem(SUBAGENTS_OPEN_LS_KEY, JSON.stringify([...subagentsOpen].slice(-200))); } catch {}
  }, [subagentsOpen]);

  const refresh = useCallback(async () => {
    const my = ++seq.current;
    try {
      const list = await listAllSessions('all');
      if (my !== seq.current) return;
      setRows(list);
      setFetches((n) => n + 1);
      setError(null);
    } catch (e) {
      if (my !== seq.current) return;
      setError((e as Error).message);
    }
    setNow(Date.now());
    setTick((n) => n + 1);
  }, []);

  useEffect(() => {
    void refresh();
    const t = window.setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, POLL_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [refresh, refreshSignal]);

  useEffect(() => {
    if (!menu) return;
    function onDown(e: MouseEvent | TouchEvent) {
      if (menuRef.current?.contains(e.target as Node)) return;
      setMenu(null);
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
    };
  }, [menu]);

  const unread = useMemo(() => unreadRowKeys(rows ?? [], alerts), [rows, alerts]);
  const shown = useMemo(() => filterSessions(rows ?? [], filter, unread, now), [rows, filter, unread, now]);
  const counts = useMemo(() => statusCounts(rows ?? [], filter, unread, now), [rows, filter, unread, now]);
  const onSeenRef = useRef(onSeen);
  onSeenRef.current = onSeen;
  useEffect(() => {
    const row = activeKey ? rows?.find((r) => r.unread && sessionRowKey(r) === activeKey) : undefined;
    if (row) onSeenRef.current?.(row);
  }, [rows, activeKey]);
  const archivedCount = useMemo(() => (rows ?? []).filter((r) => r.archived).length, [rows]);
  const filtering = filter.query.trim() !== '' || isFiltering(filter);

  // Which rows have an open tab in this project, and the session tabs not listed yet.
  const openTabs = useMemo(
    () => (workspace && rows !== null ? openSessionTabs({ projectId, allRows: rows, tabs: workspace.tabs }) : null),
    [workspace, rows, projectId],
  );
  // Sessions not started yet in the other projects' tabs.
  const elsewhere = useMemo(() => (workspace ? unstartedElsewhere(projectId, workspace.projects) : []), [workspace, projectId]);
  // Tabs whose session the list really doesn't have (not just "not yet").
  const missing = useMemo(() => notFoundSessions(openTabs?.pending ?? [], fetches, missedSince.current), [openTabs, fetches]);

  // Child sessions sit under their parent rather than at the top level —
  // except while searching / filtering, where every match is listed flat.
  // The tree serves the menu's "Stop with child sessions" in both layouts.
  const kids = useMemo(() => {
    if (filtering || rows === null) return null;
    return childSessions({ projectId, rows: filter.archived ? shown : rows.filter((r) => !r.archived), tabs: workspace?.tabs ?? [] });
  }, [filtering, rows, shown, filter.archived, projectId, workspace?.tabs]);
  // By status, a child is listed in its own group, not under its parent.
  const byStatus = groupBy === 'status';

  // A section's rows at the top level, and which of them are "Earlier". The
  // archived view is all old rows: nothing folds there.
  const split = useCallback((list: readonly SessionRow[]) => {
    const top = !byStatus && kids ? list.filter((r) => !kids.childRowKeys.has(sessionRowKey(r))) : list;
    if (filtering) return { recent: [...top], earlier: [] as SessionRow[] };
    const keep = new Set<string>(activeKey ? [activeKey] : []);
    for (const p of workspace?.projects ?? []) for (const k of openSessionTabs({ projectId: p.projectId, allRows: rows ?? [], tabs: p.tabs }).tabOf.keys()) keep.add(k);
    for (const k of openTabs?.tabOf.keys() ?? []) keep.add(k);
    return splitEarlier(top, { unread, now, keep, under: byStatus ? undefined : (r) => descendantRows(list, r) });
  }, [byStatus, kids, filtering, activeKey, workspace, rows, openTabs, unread, now]);

  async function act(what: string, fn: () => Promise<void>) {
    setMenu(null);
    try {
      await fn();
    } catch (e) {
      onNotice(`${what} failed: ${(e as Error).message}`);
    }
    void refresh();
  }

  function commitRename(row: SessionRow) {
    const text = renaming?.text.trim() ?? '';
    setRenaming(null);
    if (!text || text === row.title) return;
    void act('Rename', async () => {
      const title = await renameAnySession(row, text);
      onRenamed(row, title);
    });
  }

  function moveTo(row: SessionRow, to: { id: string; name: string }) {
    void act('Move', async () => {
      const ids = await moveSessionTo(row, to.id);
      onMoved?.(row, ids, to.id);
      onNotice(`Moved to ${to.name}`);
    });
  }

  function confirmDelete(row: SessionRow) {
    setMenu(null);
    const running = row.live ? '\n\nIt is running now and will be stopped first.' : '';
    if (!window.confirm(`Delete "${row.title}"?\n\nIts transcript is removed for good — this cannot be undone.${running}`)) return;
    void act('Delete', async () => {
      const { worktree } = await deleteSessionForever(row);
      onDeleted(row);
      if (worktree) onNotice(worktree.removed ? `Worktree ${worktree.name} removed with it` : `Worktree ${worktree.name} kept: ${worktree.reason ?? 'it still has work in it'}`);
    });
  }

  // What the ticks apply to: rows of the view on screen (archived or not).
  const selectable = useMemo(() => (rows ?? []).filter((r) => !!r.archived === filter.archived), [rows, filter.archived]);
  const picked = useMemo(() => selectable.filter((r) => selected.has(sessionRowKey(r))), [selectable, selected]);
  // "All": every row the list shows now — open sections only, since a
  // collapsed one hides what would be ticked.
  const allShown = useMemo(() => {
    if (filtering) return shown;
    const sections = byStatus
      ? sessionsByStatus({ rows: shown, unread, now }).filter((s) => !statusClosed.has(s.id)).map((s) => ({ key: `st:${s.id}`, rows: s.rows }))
      : sessionsByProject({ projects: projectNames, rows: shown, unread }).filter((s) => projectsOpen.has(s.projectId)).map((s) => ({ key: s.projectId, rows: s.rows }));
    return sections.flatMap((s) => {
      if (earlierOpen.has(s.key)) return s.rows;
      const { earlier } = split(s.rows);
      const hidden = new Set(earlier.flatMap((r) => [r, ...(byStatus ? [] : descendantRows(s.rows, r))]).map(sessionRowKey));
      return s.rows.filter((r) => !hidden.has(sessionRowKey(r)));
    });
  }, [shown, byStatus, filtering, projectsOpen, statusClosed, earlierOpen, projectNames, unread, now, split]);
  function endSelecting() { setSelecting(false); setSelected(new Set()); }
  async function runBulk(action: 'archive' | 'unarchive' | 'delete') {
    if (picked.length === 0 || bulkBusy) return;
    if (action === 'delete') {
      const devin = picked.filter((r) => r.kind === 'devin').length;
      const busy = picked.filter((r) => r.state === 'running' || r.state === 'awaiting' || (r.background ?? 0) > 0).length;
      const notes = [
        busy > 0 ? `${busy} that ${busy === 1 ? 'is' : 'are'} running will be skipped.` : '',
        devin > 0 ? `${devin} Devin session${devin === 1 ? '' : 's'} will be skipped (they can only be archived).` : '',
      ].filter(Boolean).join('\n');
      if (!window.confirm(`Delete ${picked.length} session${picked.length === 1 ? '' : 's'}?\n\nTheir transcripts are removed for good — this cannot be undone.${notes ? `\n\n${notes}` : ''}`)) return;
    }
    setBulkBusy(true);
    try {
      const result = await bulkSessions(action, picked);
      const done = new Set(result.done.map((d) => sessionRowKey(d)));
      const gone = action === 'unarchive' ? [] : picked.filter((r) => done.has(sessionRowKey(r)));
      if (onGone) { if (gone.length > 0) onGone(gone); }
      else for (const r of gone) { if (action === 'delete') onDeleted(r); else onArchived(r); }
      onNotice(bulkNotice(action, result));
      // What was skipped stays ticked, so it is easy to see.
      setSelected(new Set(result.skipped.map((s) => sessionRowKey(s))));
      if (result.skipped.length === 0) setSelecting(false);
    } catch (e) {
      onNotice(`${action === 'delete' ? 'Delete' : action === 'archive' ? 'Archive' : 'Unarchive'} failed: ${(e as Error).message}`);
    }
    setBulkBusy(false);
    void refresh();
  }


  function menuAt(e: React.MouseEvent, width: number) {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    return { top: r.bottom + 2, left: Math.max(4, Math.min(r.right - width, window.innerWidth - width - 14)) };
  }

  const seg = <T extends string>(value: T, options: ReadonlyArray<readonly [T, string]>, onPick: (v: T) => void) => (
    <div className="sessions-seg" role="group">
      {options.map(([v, label]) => (
        <button key={v} type="button" className={v === value ? 'on' : ''} aria-pressed={v === value} onClick={() => onPick(v)}>{label}</button>
      ))}
    </div>
  );

  // One session line. `tabId` is the open tab showing it, if any; `row` is
  // null for a tab not listed yet, in `projectId` if not the one on screen.
  function renderRow(row: SessionRow | null, opts: { tabId?: string; title?: string; kind?: SessionKind; depth?: number; showProject?: boolean; sessionId?: string; projectId?: string } = {}): ReactNode {
    const key = row ? sessionRowKey(row) : `tab:${opts.tabId}`;
    const tabId = opts.tabId ?? (row ? openTabs?.tabOf.get(key) : undefined);
    const isUnread = row ? unread.has(key) : false;
    // A tab naming a session the list doesn't have (model: web.SessionList "not found").
    const notFound = !row && !!opts.sessionId && missing.has(opts.sessionId);
    const status = row ? sessionStatus(row, isUnread, now) : { tone: 'idle' as const, label: notFound ? 'Session not found' : opts.sessionId ? 'Looking for session…' : 'Not started' };
    const editing = row !== null && renaming?.key === key;
    const kind = row?.kind ?? opts.kind ?? 'claude';
    const isActive = tabId ? tabId === workspace?.activeTabId : key === activeKey;
    const depth = opts.depth ?? 0;
    const subs = row?.kind === 'claude' && row.subagents && row.subagents.total > 0 ? row.subagents : null;
    // Child sessions of this one (capped depth: a link cycle can't recurse forever).
    const children = (!byStatus && row?.kind === 'claude' && depth < 4 && kids?.childrenOf.get(row.sessionId)) || [];
    const hasTree = subs !== null || children.length > 0;
    const childRunning = children.filter((c) => c.row?.state === 'running' || c.row?.state === 'awaiting').length;
    const treeTotal = (subs?.total ?? 0) + children.length;
    const treeRunning = (subs?.running ?? 0) + childRunning;
    const subsOpen = hasTree && subagentsOpen.has(key);
    const toggleSubs = (e: React.MouseEvent) => {
      e.stopPropagation();
      setSubagentsOpen((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
    };
    return (
      <Fragment key={key}>
      <div
        className={`session-row tone-${status.tone}${selecting ? (row ? ' selecting' : ' selecting unselectable') : ''}${isActive ? ' active' : ''}${tabId ? ' open' : ''}${row?.archived ? ' archived' : ''}${depth > 0 ? ' child' : ''}`}
        style={depth > 0 ? { paddingLeft: `calc(${18 + depth * 18}px + var(--session-indent, 0px))` } : undefined}
        title={`${row?.title ?? opts.title}${tabId ? ' — open in a tab' : ''}`}
        onClick={() => {
          if (editing) return;
          if (selecting) { if (row) setSelected((prev) => toggleSelected(prev, selectable, row)); return; }
          if (opts.projectId && tabId) workspace?.onOpenElsewhere(opts.projectId, tabId);
          else if (tabId && workspace) workspace.onActivateTab(tabId);
          else if (row) onOpen(row);
        }}
      >
        {hasTree ? (
          <button
            type="button"
            style={depth > 0 ? { left: 3 + depth * 18 } : undefined}
            className="session-row-caret"
            aria-label={subsOpen ? 'Hide child sessions and subagents' : 'Show child sessions and subagents'}
            aria-expanded={subsOpen}
            onClick={toggleSubs}
          ><Caret open={subsOpen} /></button>
        ) : null}
        {selecting && <input type="checkbox" className="session-row-check" aria-label={`Select ${row?.title ?? opts.title}`} checked={!!row && selected.has(key)} disabled={!row} readOnly tabIndex={-1} />}
        <SessionMark tone={status.tone} label={row ? undefined : status.label} />
        <span className="session-row-icon">{providerIcon(kind === 'devin' ? 'devin' : 'session')}</span>
        <div className="session-row-main">
          {editing ? (
            <input
              autoFocus
              className="tree-rename"
              value={renaming!.text}
              onFocus={(e) => e.currentTarget.select()}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setRenaming({ key, text: e.target.value })}
              onBlur={() => commitRename(row!)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') { e.preventDefault(); commitRename(row!); }
                if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setRenaming(null); }
              }}
            />
          ) : (
            <div className="session-row-title">{row?.title ?? opts.title}</div>
          )}
          <div className="session-row-sub">
            {opts.showProject && <span className="session-row-project">{projectNames.get(row?.projectId ?? opts.projectId ?? projectId) ?? 'Unknown project'} · </span>}
            <span className="session-row-status" title={status.tone === 'running' && row?.activity ? `Working — ${row.activity}` : notFound ? 'This tab points at a session that is not in the list any more: its conversation may have been deleted or moved outside this app' : row?.worktreeGone ? 'The git worktree this session ran in was removed: its conversation can still be read, renamed, archived or deleted, but not carried on' : status.tone === 'background' ? 'Its turn is over; it goes on by itself when the background work ends' : row?.watches?.length ? `Goes on by itself when ${row.watches.map((w) => w.label).join(', ')} — or when you reply` : undefined}>{status.label}</span>
            {row?.worktree && <span className={`session-row-worktree${row.worktreeGone ? ' gone' : ''}`} title={row.worktreeGone ? `Its git worktree was removed: .claude/worktrees/${row.worktree}` : `Works in its own git worktree: .claude/worktrees/${row.worktree}`}> · ⎇ <span className="session-row-worktree-name">{row.worktree}</span></span>}
          </div>
        </div>
        {hasTree && (
          <button
            type="button"
            className={`session-row-subagents${treeRunning > 0 ? ' running' : ''}`}
            title={`${[
              children.length > 0 ? `${children.length} child session${children.length === 1 ? '' : 's'}` : '',
              subs ? `${subs.total} subagent${subs.total === 1 ? '' : 's'}` : '',
            ].filter(Boolean).join(', ')}${treeRunning > 0 ? ` — ${treeRunning} running` : ' — none running'}; click to ${subsOpen ? 'hide' : 'show'}`}
            onClick={toggleSubs}
          ><svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
            <circle cx="3" cy="2.4" r="1.4" /><circle cx="9" cy="2.4" r="1.4" /><circle cx="6" cy="9.6" r="1.4" /><path d="M3 3.8v.7c0 .8.6 1.4 1.4 1.4h3.2C8.4 5.9 9 5.3 9 4.5v-.7M6 5.9v2.3" />
          </svg>{treeTotal - treeRunning}/{treeTotal}</button>
        )}
        {!selecting && !opts.projectId && <button
          type="button"
          className="session-row-menu-btn"
          title="More"
          aria-label="More"
          onClick={(e) => setMenu({ row, tabId: tabId ?? null, ...menuAt(e, 200) })}
        >⋯</button>}
      </div>
      {subsOpen && row && subs && (
        <SessionSubagents
          projectId={row.projectId}
          sessionId={row.sessionId}
          tick={tick}
          total={subs.total}
          running={subs.running}
          now={now}
          activeAgentId={activeSubagent?.startsWith(`${row.sessionId}:`) ? activeSubagent.slice(row.sessionId.length + 1) : null}
          onOpen={(s) => onOpenSubagent?.(row, s)}
          onNotice={onNotice}
          depth={depth}
        />
      )}
      {subsOpen && groupChildren(children).map((node) => {
        const childRow = (c: typeof children[number], d: number) => renderRow(c.row, { tabId: c.tabId ?? undefined, title: c.title, kind: 'claude', depth: d });
        if (node.kind === 'child') return childRow(node.item, depth + 1);
        // Children the parent's agent opened as one batch.
        const gk = `${key}:${node.label}`;
        const closed = groupsClosed.has(gk);
        const toggle = () => setGroupsClosed((prev) => { const next = new Set(prev); if (next.has(gk)) next.delete(gk); else next.add(gk); return next; });
        return (
          <Fragment key={`g:${gk}`}>
            <div
              className="session-group-row"
              style={{ paddingLeft: `calc(${18 + (depth + 1) * 18}px + var(--session-indent, 0px))` }}
              title={`${node.label} — ${node.total} child session${node.total === 1 ? '' : 's'}${node.running > 0 ? `, ${node.running} running` : ', none running'}`}
              onClick={toggle}
            >
              <span className="session-group-caret" aria-hidden="true"><Caret open={!closed} /></span>
              <span className="session-group-icon" aria-hidden="true">⚙</span>
              <span className="session-group-label">{node.label}</span>
              <span className={`session-row-subagents${node.running > 0 ? ' running' : ''}`}>{node.total - node.running}/{node.total}</span>
            </div>
            {!closed && node.items.map((c) => childRow(c, depth + 2))}
          </Fragment>
        );
      })}
      </Fragment>
    );
  }

  // The "Earlier (N)" line closing a section, and its rows while unfolded.
  function renderEarlier(section: string, list: readonly SessionRow[], opts?: { showProject?: boolean }): ReactNode {
    if (list.length === 0) return null;
    const open = earlierOpen.has(section);
    const toggle = () => setEarlierOpen((prev) => { const next = new Set(prev); if (next.has(section)) next.delete(section); else next.add(section); return next; });
    return (
      <>
        <button type="button" className="session-earlier-row" aria-expanded={open} title="Finished sessions you have seen, untouched for 3 days or more" onClick={toggle}>
          <span className="session-group-caret" aria-hidden="true"><Caret open={open} /></span>
          Earlier ({list.length})
        </button>
        {open && list.map((r) => renderRow(r, opts))}
      </>
    );
  }

  // One project's section: its heading, and under it (unless folded) its sessions.
  function renderSection(s: ProjectSection, pending: NonNullable<typeof openTabs>['pending']): ReactNode {
    const current = s.projectId === projectId;
    // A search or filter shows every match, whatever is folded.
    const open = filtering || projectsOpen.has(s.projectId);
    const toggle = () => setProjectsOpen((prev) => { const next = new Set(prev); if (next.has(s.projectId)) next.delete(s.projectId); else next.add(s.projectId); return next; });
    const { recent, earlier } = split(s.rows);
    const mine = current ? pending : filtering ? [] : elsewhere.filter((p) => p.projectId === s.projectId);
    return (
      <Fragment key={`p:${s.projectId}`}>
        <div
          className={`session-project-row${current ? ' current' : ''}`}
          role="button"
          aria-expanded={open}
          title={`${s.name}${current ? ' — the project on screen' : ''} — ${[
            `${s.rows.length} session${s.rows.length === 1 ? '' : 's'}`,
            s.awaiting > 0 ? `${s.awaiting} waiting for you` : '',
            s.running > 0 ? `${s.running} running` : '',
            s.unread > 0 ? `${s.unread} unread` : '',
          ].filter(Boolean).join(', ')}`}
          onClick={filtering ? undefined : toggle}
        >
          <span className="session-group-caret" aria-hidden="true"><Caret open={open} /></span>
          <span className="session-project-name">{s.name}</span>
          <span className="session-project-count">{s.rows.length}</span>
          {s.running > 0 && <span className="session-row-subagents running" aria-label={`${s.running} running`}>● {s.running}</span>}
          {s.awaiting > 0 ? <span className="session-row-dot awaiting" aria-hidden="true" />
            : s.unread > 0 ? <span className="session-row-dot unread" aria-hidden="true" /> : null}
          {onNew && (
            <button
              type="button"
              className="session-project-new"
              title={s.projectId === NO_PROJECT_ID ? 'New session in no project' : `New session in ${s.name}`}
              aria-label={s.projectId === NO_PROJECT_ID ? 'New session in no project' : `New session in ${s.name}`}
              onClick={(e) => { e.stopPropagation(); onNew(s.projectId); }}
            >＋</button>
          )}
        </div>
        {open && mine.map((p) => renderRow(null, { tabId: p.tabId, title: p.title, kind: p.kind, sessionId: p.sessionId, projectId: current ? undefined : s.projectId }))}
        {open && recent.map((r) => renderRow(r))}
        {open && renderEarlier(s.projectId, earlier)}
        {open && recent.length === 0 && earlier.length === 0 && mine.length === 0 && <div className="sessions-empty">No sessions yet — start one with ＋</div>}
      </Fragment>
    );
  }

  // One status group (layout "by status"): heading, then its rows, flat.
  function renderStatusSection(s: StatusSection): ReactNode {
    const open = filtering || !statusClosed.has(s.id);
    const { recent, earlier } = split(s.rows);
    const toggle = () => setStatusClosed((prev) => { const next = new Set(prev); if (next.has(s.id)) next.delete(s.id); else next.add(s.id); return next; });
    return (
      <Fragment key={`st:${s.id}`}>
        <div
          className={`session-project-row session-status-row st-${s.id}`}
          role="button"
          aria-expanded={open}
          title={`${s.label} — ${s.rows.length} session${s.rows.length === 1 ? '' : 's'}`}
          onClick={filtering ? undefined : toggle}
        >
          <span className="session-group-caret" aria-hidden="true"><Caret open={open} /></span>
          <span className="session-project-name">{s.label}</span>
          <span className="session-project-count">{s.rows.length}</span>
        </div>
        {open && recent.map((r) => renderRow(r, { showProject: true }))}
        {open && renderEarlier(`st:${s.id}`, earlier, { showProject: true })}
      </Fragment>
    );
  }

  function renderBody(): ReactNode {
    if (error) return <div className="sessions-empty error">{error}</div>;
    if (rows === null) return <div className="sessions-empty">Loading…</div>;
    if (byStatus) {
      // Fresh tabs not listed yet sit on top, those of the project on screen first.
      const fresh: (PendingTab & { projectId?: string })[] = filtering ? [] : [...(openTabs?.pending ?? []), ...elsewhere];
      const groups = sessionsByStatus({ rows: shown, unread, now });
      if (groups.length === 0 && fresh.length === 0) {
        return <div className="sessions-empty">{filter.archived ? 'Nothing archived' : filtering ? 'No sessions match' : 'No sessions yet — start one with ＋'}</div>;
      }
      return (
        <>
          {fresh.map((p) => renderRow(null, { tabId: p.tabId, title: p.title, kind: p.kind, sessionId: p.sessionId, projectId: p.projectId, showProject: true }))}
          {groups.map(renderStatusSection)}
        </>
      );
    }
    // Fresh tabs not listed yet (children sit under their parent instead).
    const pending = !filtering && openTabs ? openTabs.pending.filter((p) => !kids?.childTabIds.has(p.tabId)) : [];
    const sections = sessionsByProject({ projects: projectNames, rows: shown, unread, keepEmpty: filtering ? [] : [NO_PROJECT_ID, projectId, ...elsewhere.map((p) => p.projectId)] });
    if (sections.length === 0) {
      return <div className="sessions-empty">{filter.archived ? 'Nothing archived' : 'No sessions match'}</div>;
    }
    return <>{sections.map((s) => renderSection(s, pending))}</>;
  }

  return (
    <div className="sessions-view">
      <div className="sessions-head">
        <span className="sessions-title">Sessions</span>
        {onNew && (
          <button type="button" className="sessions-icon-btn" title="New session" aria-label="New session" onClick={() => onNew()}>＋</button>
        )}
        <button
          type="button"
          className={`sessions-icon-btn${selecting ? ' on' : ''}`}
          title={selecting ? 'Stop selecting' : 'Select several sessions to archive or delete'}
          aria-label="Select sessions"
          aria-pressed={selecting}
          onClick={() => (selecting ? endSelecting() : (setMenu(null), setSelecting(true)))}
        >☑</button>
        <button
          type="button"
          className={`sessions-icon-btn${byStatus ? ' on' : ''}`}
          title={byStatus ? 'Grouped by status — click to group by project' : 'Grouped by project — click to group by status'}
          aria-label="Group by status"
          aria-pressed={byStatus}
          onClick={() => setGroupBy((g) => (g === 'status' ? 'project' : 'status'))}
        >◔</button>
        <button
          type="button"
          className={`sessions-icon-btn${filtersOpen || filter.kind !== 'all' || filter.archived ? ' on' : ''}`}
          title="Filters"
          aria-label="Filters"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((v) => !v)}
        >⚙</button>
      </div>
      <input
        className="sessions-search"
        type="search"
        placeholder="Search sessions"
        value={filter.query}
        onChange={(e) => setFilter((f) => ({ ...f, query: e.target.value }))}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && filter.query.trim()) onSearchHistory?.(filter.query.trim()); }}
      />
      {onSearchHistory && (
        <button type="button" className="sessions-history" onClick={() => onSearchHistory(filter.query.trim())} title="Search what you and Claude said, in every session">
          {filter.query.trim() ? <>Search messages for “{filter.query.trim()}” ↵</> : 'Search past prompts and answers…'}
        </button>
      )}
      <div className="sessions-chips" role="group" aria-label="Show only">
        {CHIPS.map((c) => {
          const on = filter.status === c.id;
          return (
            <button
              key={c.id}
              type="button"
              className={`sessions-chip st-${c.id}${on ? ' on' : ''}${counts[c.id] === 0 ? ' none' : ''}`}
              aria-pressed={on}
              title={on ? 'Showing only these — click to show every session' : `Show only the sessions ${c.title}`}
              onClick={() => setFilter((f) => ({ ...f, status: on ? 'all' : c.id }))}
            ><span className="sessions-chip-label">{c.label}</span> <b>{counts[c.id]}</b></button>
          );
        })}
      </div>
      {filtersOpen && (
        <div className="sessions-filters">
          {seg(filter.kind, [['all', 'All'], ['claude', 'Claude'], ['devin', 'Devin']] as const, (kind) => setFilter((f) => ({ ...f, kind })))}
          {seg(filter.archived ? 'archived' : 'current', [['current', 'Current'], ['archived', `Archived${archivedCount ? ` (${archivedCount})` : ''}`]] as const, (v) => setFilter((f) => ({ ...f, archived: v === 'archived' })))}
        </div>
      )}
      <div className="sessions-list">{renderBody()}</div>
      {selecting && (
        <div className="sessions-bulk" role="toolbar" aria-label="Selected sessions">
          <div className="sessions-bulk-line">
            <span className="sessions-bulk-count">{picked.length} selected</span>
            <button type="button" className="sessions-bulk-link" disabled={allShown.length === 0} onClick={() => setSelected(new Set(allShown.map(sessionRowKey)))}>All ({allShown.length})</button>
            <button type="button" className="sessions-bulk-link" disabled={picked.length === 0} onClick={() => setSelected(new Set())}>None</button>
            <button type="button" className="sessions-bulk-link done" onClick={endSelecting}>Done</button>
          </div>
          <div className="sessions-bulk-line">
            <button type="button" className="sessions-bulk-btn" disabled={picked.length === 0 || bulkBusy} onClick={() => void runBulk(filter.archived ? 'unarchive' : 'archive')}>{filter.archived ? '↩ Unarchive' : '🗄 Archive'}</button>
            <button type="button" className="sessions-bulk-btn danger" disabled={picked.length === 0 || bulkBusy} onClick={() => void runBulk('delete')}>🗑 Delete…</button>
          </div>
          <div className="sessions-bulk-hint">Ticking a session also ticks the child sessions under it.</div>
        </div>
      )}
      {menu?.moving && menu.row && createPortal(
        <div ref={menuRef} className="tab-overflow-menu session-move-menu" style={{ top: menuTop, left: menu.left }}>
          <div className="session-move-head">Move to project</div>
          {(moveTargets ?? []).map((p) => (
            <button key={p.id} className="overflow-action" title={p.path} onClick={() => moveTo(menu.row!, p)}>
              <span className="session-move-name">{p.name}</span>
              <span className="session-move-path">{p.path}</span>
            </button>
          ))}
          {!moveTargets?.length && <div className="session-move-note">No projects yet. Add one under Manage projects.</div>}
          <div className="session-move-note">The conversation goes on in that folder. Files made in No Project stay where they are.</div>
        </div>,
        document.body,
      )}
      {menu && !menu.moving && createPortal(
        <div ref={menuRef} className="tab-overflow-menu" style={{ top: menuTop, left: menu.left }}>
          <button
            className="overflow-action"
            onClick={() => {
              setMenu(null);
              if (menu.tabId && workspace) workspace.onActivateTab(menu.tabId);
              else if (menu.row) onOpen(menu.row);
            }}
          >↗ Open</button>
          {!menu.row && menu.tabId && workspace?.onCloseTab && (
            <button
              className="overflow-action"
              onClick={() => { const id = menu.tabId!; setMenu(null); workspace.onCloseTab!(id); }}
            >✕ Close tab</button>
          )}
          {menu.row && (
            <button
              className="overflow-action"
              onClick={() => { const row = menu.row!; setMenu(null); setRenaming({ key: sessionRowKey(row), text: row.title }); }}
            >✎ Rename</button>
          )}
          {menu.row?.kind === 'claude' && !menu.row.worktreeGone && onNewChild && (
            <button
              className="overflow-action"
              title="Start a new Claude session filed under this one"
              onClick={() => {
                const row = menu.row!;
                setMenu(null);
                setSubagentsOpen((prev) => new Set(prev).add(sessionRowKey(row)));
                onNewChild(row, 'plain');
              }}
            >＋ New child session</button>
          )}
          {menu.row?.kind === 'claude' && !menu.row.worktreeGone && onNewChild && menu.row.projectId !== NO_PROJECT_ID && (
            <button
              className="overflow-action"
              title="Start a new Claude session under this one in its own git worktree and branch (.claude/worktrees/…), so its edits can't collide with other sessions'"
              onClick={() => {
                const row = menu.row!;
                setMenu(null);
                setSubagentsOpen((prev) => new Set(prev).add(sessionRowKey(row)));
                onNewChild(row, 'worktree');
              }}
            >⎇ New child session in a worktree</button>
          )}
          {menu.row?.kind === 'claude' && !menu.row.worktreeGone && onNewChild && (
            <button
              className="overflow-action"
              title="Start a child from a compacted copy of this whole conversation, written by this session's model: it keeps far more detail than the short summary a plain child gets, and takes longer to start. This session itself is not compacted."
              onClick={() => {
                const row = menu.row!;
                setMenu(null);
                setSubagentsOpen((prev) => new Set(prev).add(sessionRowKey(row)));
                onNewChild(row, 'compacted');
              }}
            >⧉ New child session with compacted context</button>
          )}
          {menu.row?.kind === 'claude' && menu.row.projectId === NO_PROJECT_ID && !menu.row.parentId && onMoved && (() => {
            const busy = menu.row.state === 'running' || menu.row.state === 'awaiting' || (menu.row.background ?? 0) > 0;
            return (
              <button
                className="overflow-action"
                disabled={busy}
                title={busy ? 'It is working: wait for it to finish, or stop it first' : 'Carry this conversation on in a project’s folder'}
                onClick={() => setMenu({ ...menu, moving: true })}
              >⇢ Move to project…</button>
            );
          })()}
          {menu.row && (
            <button
              className="overflow-action"
              onClick={() => { const row = menu.row!; void act(row.archived ? 'Unarchive' : 'Archive', async () => { await archiveSession(row, !row.archived); if (!row.archived) onArchived(row); }); }}
            >{menu.row.archived ? '↩ Unarchive' : '🗄 Archive'}</button>
          )}
          {menu.row?.live && (
            <button
              className="overflow-action"
              onClick={() => { const row = menu.row!; void act('Stop', async () => { await stopSession(row); }); }}
            >■ Stop</button>
          )}
          {(() => {
            // Child sessions (any depth) of this one that are running now.
            const row = menu.row;
            if (!row || row.kind !== 'claude' || !kids) return null;
            let live = 0;
            const walk = (id: string, depth: number) => {
              for (const c of kids.childrenOf.get(id) ?? []) {
                if (!c.row) continue;
                if (c.row.live) live++;
                if (depth < 4) walk(c.row.sessionId, depth + 1);
              }
            };
            walk(row.sessionId, 0);
            if (live === 0) return null;
            return (
              <button
                className="overflow-action"
                title="Stops this session and every child session under it. The children do not report back, so nothing is started again."
                onClick={() => { void act('Stop', async () => { await stopSession(row, { withChildren: true }); }); }}
              >■ Stop with {live} child session{live === 1 ? '' : 's'}</button>
            );
          })()}
          {menu.row?.kind === 'claude' && (
            <button className="overflow-action danger" onClick={() => confirmDelete(menu.row!)}>🗑 Delete…</button>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
