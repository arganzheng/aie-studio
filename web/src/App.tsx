import { ProjectFoldersContext, ProjectIdsContext, projectFoldersMap, projectIdsMap } from './lib/projectFolders';
import { forgetPanel } from './components/SdkPanel';
import { mountedOnProjectOpen } from './lib/panelCache';
import { createDraftStore } from './lib/draftStore';
import { messageLinkFromHash, type MessageLink, type SideFocus } from './lib/messageActions';
import { NewVersionBanner } from './components/NewVersionBanner';
import { AutomationsDialog } from './components/AutomationsDialog';
import type React from 'react';
import { CommandPalette, type PaletteAction } from './components/CommandPalette';
import { HistoryDialog, type HistoryStart } from './components/History';
import { cycleTab } from './lib/palette';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FileTree } from './components/FileTree';
import { ReviewPanel } from './components/ReviewPanel';
import { SidePanel, type SideRequest } from './components/SidePanel';
import { mergePages, type SessionPages } from './lib/sidePanel';
import type { FollowInfo } from './components/ChangesView';
import type { NewComment } from './components/CommentComposer';
import type { NewBookmark } from './components/BookmarkButton';
import type { Bookmark } from './types';
import * as review from './lib/review';
import type { ChatQuote } from './lib/addToChat';
import { alertHeadline, alertKey, alertSessionTitle, dropSeen, isViewing, titleWithUnread, upsertAlert, type SessionEvent, type ViewState } from './lib/sessionAlerts';
import { playChime, showSystemNotification } from './lib/sessionAlertEffects';
import { alertFromHash } from './lib/push';
import { useSessionEvents } from './useSessionEvents';
import { SessionAlerts } from './components/SessionAlerts';
import { InboxButton, InboxPanel } from './components/InboxPanel';
import { EMPTY_INBOX, INBOX_PAGE, markLocallyRead, removeLocally, unreadForSessions, viewedUnread, type InboxItem, type InboxState } from './lib/inbox';
import { SessionList } from './components/SessionList';
import { sessionRowKey, type SessionKind, type SessionRow } from './lib/sessionList';
import { ProjectPicker } from './components/ProjectPicker';
import { ProjectManager } from './components/ProjectManager';
import { TabBar, tabTitle } from './components/TabBar';
import { Settings as SettingsModal } from './components/Settings';
import { DevinUsage } from './components/DevinUsage';
import { SessionPicker, type PickerItem } from './components/SessionPicker';
import { Login } from './components/Login';
import { DebugPanel } from './components/DebugPanel';
import { logDebug } from './lib/debugLog';
import { getTabKind, listTabKinds, type SessionDraft, type SessionPanelApi, type TabActivity } from './registry';
import { sameActivity } from './lib/tabActivity';
import { duplicateBlocked, insertAfter, otherTabs, rememberClosed, reopenClosed, tabsToTheRight, togglePin, type ClosedTab } from './lib/tabMenu';
import { copyText } from './lib/clipboard';
import { newSessionProject } from './lib/newSession';
import {
  listProjects,
  addProject,
  updateProject,
  reorderProjects,
  deleteProject,
  getWorkspace,
  putProjectWorkspace,
  listResumableSessions,
  listDevinSessions,
  listSdkSessions,
  renameSdkSession,
  getSettings,
  putSettings,
  getAuthStatus,
  logout,
  type SubagentInfo,
  createWorktree,
  forkChildSession,
  duplicateSdkSession,
} from './api';
import { deleteNotifications, GIT_HOSTS, listNotifications, markNotificationsRead, moveSessionTo, type GitHostId } from './api';
import { rewriteMovedPath } from './lib/movedPath';
import type { Project, Tab, Batch, Comment, TabRef, Workspace, ProjectWorkspace, Settings, LocalPrefs, ClaudeBridge } from './types';
import { MoveSessionBar, NewSessionBar, NewSessionEmpty } from './components/NewSession';
import { NO_PROJECT_ID, tabRef, sameTabRef } from './types';
import { moveWorkspace } from './lib/moveSession';
import { isStandalone } from './usePwaInstall';

const DEFAULT_SETTINGS: Settings = { sendKey: 'cmd-enter', theme: 'dark', fontScale: 'normal', model: '', devinModel: '', devinMode: '', devinVersion: '', showStderr: false, richCopy: false, review: false };

// Tabs with a prompt input (model: web.AddToChat / web.SendBatch targets).
// Model: web.NewSessionBar — a new session nothing was sent in yet.
type BlankSession = { projectId: string; tabId: string; kind: SessionKind };
// Model: web.MoveSessionBar — a No Project session that has begun.
type MovableSession = { tabId: string; sessionId: string; title: string };

function isSessionTab(tab: Tab): tab is Extract<Tab, { type: 'session' | 'claude-sdk' | 'devin' }> {
  return tab.type === 'session' || tab.type === 'claude-sdk' || tab.type === 'devin';
}

// Stable empty value so panels without comments don't re-render (model: web.HighlightQuotes).
const NO_COMMENT_MARKS: readonly review.CommentMark[] = [];
const NO_BOOKMARKED_ANCHORS: ReadonlySet<string> = new Set();

function randomId() { return Math.random().toString(36).slice(2, 10); }

// PWA (installed to home screen) and browser tabs use separate localStorage
// key namespaces so they have independent "last active project" memories.
// Rationale: on Android the two surfaces share the same origin partition,
// which would otherwise bleed browser activity into the PWA and vice versa;
// on iOS the platform already partitions storage per PWA install, so this
// only changes Android behavior in practice but keeps the code symmetric.
const IS_PWA = isStandalone();
const LS_PREFIX = IS_PWA ? 'remote-ide:pwa:' : 'remote-ide:browser:';
// Per-project active-tab pointer. Kept local so different windows can focus
// different tabs within the same project. The tabs list itself stays on the
// server (shared across windows).
const ACTIVE_LS_KEY = `${LS_PREFIX}active`;
// Device-local prefs (model: web entity Settings claudeBridge / showWireMenu).
const CLAUDE_BRIDGE_LS_KEY = `${LS_PREFIX}claudeBridge`;
const SHOW_WIRE_MENU_LS_KEY = `${LS_PREFIX}showWireMenu`;
const ENABLE_CLAUDE_LS_KEY = `${LS_PREFIX}enableClaude`;
const ENABLE_DEVIN_LS_KEY = `${LS_PREFIX}enableDevin`;
// Which list the left sidebar shows: the file tree or the Sessions view
// (a saved "groups", from when tab Groups existed, maps to Sessions).
const NEW_KIND_LS_KEY = `${LS_PREFIX}newSessionKind`;
const SIDEBAR_VIEW_LS_KEY = `${LS_PREFIX}sidebarView`;
// Desktop sidebar width (model: web.ResizeSidebar). null = CSS default (260px).
const SIDEBAR_WIDTH_LS_KEY = `${LS_PREFIX}sidebarWidth`;
const SIDEBAR_MIN_WIDTH = 180;
const SIDEBAR_MAX_WIDTH = 600;
// Desktop Review column (model: web.ResizeReviewPanel / web.ToggleReviewPanel).
const REVIEW_WIDTH_LS_KEY = `${LS_PREFIX}reviewWidth`;
const REVIEW_COLLAPSED_LS_KEY = `${LS_PREFIX}reviewCollapsed`;
// Model: web.SidePanel — the side panel covers the chat area (Maximize).
const SIDE_MAX_LS_KEY = `${LS_PREFIX}sideMaximized`;
const REVIEW_MIN_WIDTH = 200;
// Wide enough for side-by-side reading of a diff; Maximize goes further.
const REVIEW_MAX_WIDTH = 1400;
const REVIEW_COLLAPSED_WIDTH = 32;
// Which draft Batch new comments go to, per project (model:
// web.SetCurrentBatch). Per-device, like the active tab.
const REVIEW_CURRENT_BATCH_LS_KEY = `${LS_PREFIX}reviewCurrentBatch`;
type SidebarView = 'files' | 'sessions';
// Active project id. In browser mode the URL hash is authoritative and this
// is only written (never read on init). In PWA mode the URL hash is ignored
// on init — iOS "Add to Home Screen" often bakes the install-time hash into
// the launcher, which would otherwise pin every cold-start to that project —
// and this key is the sole source of truth for resuming.
const LAST_PROJECT_LS_KEY = `${LS_PREFIX}lastProjectId`;
// tabs: per-project active tab id. Per-device (localStorage) — the tab lists
// themselves live on the server.
type ActiveState = {
  projectId: string | null;
  tabs: Record<string, string | null>;
};

function loadLocalPrefs(): LocalPrefs {
  let claudeBridge: ClaudeBridge = 'sdk';
  let showWireMenu = false;
  let enableClaude = true;
  let enableDevin = true;
  try {
    if (localStorage.getItem(CLAUDE_BRIDGE_LS_KEY) === 'cli') claudeBridge = 'cli';
    showWireMenu = localStorage.getItem(SHOW_WIRE_MENU_LS_KEY) === '1';
    // Absent = enabled, so existing devices keep both providers.
    enableClaude = localStorage.getItem(ENABLE_CLAUDE_LS_KEY) !== '0';
    enableDevin = localStorage.getItem(ENABLE_DEVIN_LS_KEY) !== '0';
  } catch {}
  return { claudeBridge, showWireMenu, enableClaude, enableDevin };
}

function loadSidebarView(): SidebarView {
  try {
    const v = localStorage.getItem(SIDEBAR_VIEW_LS_KEY);
    return v === 'groups' || v === 'sessions' ? 'sessions' : 'files';
  } catch { return 'files'; }
}

function loadSidebarWidth(): number | null {
  try {
    const n = Number(localStorage.getItem(SIDEBAR_WIDTH_LS_KEY));
    return Number.isFinite(n) && n >= SIDEBAR_MIN_WIDTH && n <= SIDEBAR_MAX_WIDTH ? n : null;
  } catch { return null; }
}

function loadReviewWidth(): number | null {
  try {
    const n = Number(localStorage.getItem(REVIEW_WIDTH_LS_KEY));
    return Number.isFinite(n) && n >= REVIEW_MIN_WIDTH && n <= REVIEW_MAX_WIDTH ? n : null;
  } catch { return null; }
}

function loadReviewCollapsed(): boolean {
  try { return localStorage.getItem(REVIEW_COLLAPSED_LS_KEY) === '1'; } catch { return false; }
}

function loadCurrentBatches(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(REVIEW_CURRENT_BATCH_LS_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch { return {}; }
}

// A message link the page was opened with (read before the project hash is
// written over it).
let initialMessageLink: MessageLink | null = messageLinkFromHash(window.location.hash);

function projectIdFromHash(): string | null {
  // A message link names its project (model: web.MessageActions).
  const link = messageLinkFromHash(window.location.hash) ?? initialMessageLink;
  if (link) return link.projectId;
  try {
    const h = decodeURIComponent(window.location.hash.slice(1));
    return h || null;
  } catch {
    return null;
  }
}

function loadActive(): { state: ActiveState; events: string[] } {
  const events: string[] = [];
  let tabs: Record<string, string | null> = {};
  try {
    const raw = localStorage.getItem(ACTIVE_LS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.tabs && typeof parsed.tabs === 'object' && !Array.isArray(parsed.tabs)) {
        tabs = parsed.tabs;
        const detail = Object.entries(tabs)
          .map(([pid, tid]) => `${pid}:${tid ?? 'null'}`)
          .join(', ');
        events.push(
          `restored active-tab map from localStorage (${Object.keys(tabs).length} project(s)${detail ? ` — ${detail}` : ''})`,
        );
      } else {
        events.push('active-tab map in localStorage has wrong shape, ignoring');
      }
    } else {
      events.push('no active-tab map in localStorage (first visit or cleared)');
    }
  } catch (e) {
    events.push(`failed to parse active-tab map: ${String(e)}`);
  }
  events.push(`storage mode: ${IS_PWA ? 'PWA' : 'browser'} (LS prefix "${LS_PREFIX}")`);
  let projectId: string | null = null;
  if (IS_PWA) {
    events.push('PWA standalone → ignoring URL hash on init (would otherwise pin to install-time hash)');
    try {
      const stored = localStorage.getItem(LAST_PROJECT_LS_KEY);
      if (stored) {
        projectId = stored;
        events.push(`resolved lastProjectId from localStorage: ${stored}`);
      } else {
        events.push('no lastProjectId in localStorage (first PWA launch or cleared)');
      }
    } catch (e) {
      events.push(`failed to read lastProjectId: ${String(e)}`);
    }
  } else {
    projectId = projectIdFromHash();
    if (projectId) {
      events.push(`active project from URL hash: ${projectId}`);
    } else {
      events.push('URL hash empty (browser mode has no fallback)');
    }
  }
  if (projectId) {
    if (projectId in tabs) {
      events.push(`stored active tab for project ${projectId}: ${tabs[projectId] ?? 'null'} (pending workspace validation)`);
    } else {
      events.push(`no stored active tab for project ${projectId} (not in map)`);
    }
  }
  return { state: { projectId, tabs }, events };
}

function saveActive(s: ActiveState) {
  // Persist only the per-browser bit. projectId is reflected to the hash by a
  // separate effect so we don't fight ourselves on hashchange.
  try { localStorage.setItem(ACTIVE_LS_KEY, JSON.stringify({ tabs: s.tabs })); } catch {}
}

// Where to go when the active project is gone: the first visible project of
// the user's, else No Project.
function fallbackProjectId(projects: Project[]): string | null {
  const visible = projects.filter((p) => !p.archived);
  return (visible.find((p) => p.id !== NO_PROJECT_ID) ?? visible[0])?.id ?? null;
}

function reconcileActive(
  prev: ActiveState,
  projects: Project[],
  workspace: Workspace,
): { next: ActiveState; events: string[]; changed: boolean } {
  const events: string[] = [];
  let projectId = prev.projectId;
  // Archived projects count as absent for the active pointer (model:
  // entity Project.archived / web.ArchiveProject): fall back to the first
  // visible one, same path as a deleted project.
  const projectExists = projectId && projects.some((p) => p.id === projectId && !p.archived);
  if (!projectExists) {
    const fallback = fallbackProjectId(projects);
    if (projectId !== fallback) {
      events.push(
        `active project ${projectId ?? 'null'} not in visible projects list → fallback to ${fallback ?? 'null'}`,
      );
    }
    projectId = fallback;
  }
  const tabs: Record<string, string | null> = {};
  const droppedProjects: string[] = [];
  for (const pid of Object.keys(prev.tabs)) {
    if (projects.some((p) => p.id === pid)) tabs[pid] = prev.tabs[pid];
    else droppedProjects.push(pid);
  }
  if (droppedProjects.length) {
    events.push(
      `dropped active-tab pointer for deleted project(s): ${droppedProjects.join(', ')}`,
    );
  }
  if (projectId) {
    const pw = workspace.projects[projectId];
    const list = pw?.tabs ?? [];
    const stored = tabs[projectId] ?? null;
    const hadEntry = projectId in tabs;
    const storedTab = stored ? list.find((t) => t.id === stored) ?? null : null;
    let nextTabId: string | null;
    if (storedTab) {
      nextTabId = storedTab.id;
      events.push(`project ${projectId} stored active tab ${stored} ✓ present in tabs list (${list.length} open) → keep`);
    } else {
      nextTabId = list[0]?.id ?? null;
      if (list.length === 0) {
        events.push(`project ${projectId} has 0 open tabs → active tab = null`);
      } else {
        events.push(
          `project ${projectId} stored active tab ${stored ?? 'null'} ${hadEntry ? '✗ not in tabs list' : '(none stored)'} → default to tabs[0] = ${nextTabId ?? 'null'} (${list.length} open)`,
        );
      }
    }
    tabs[projectId] = nextTabId;
  } else {
    events.push('no active project → active tab lookup skipped');
  }
  const changed =
    projectId !== prev.projectId ||
    JSON.stringify(tabs) !== JSON.stringify(prev.tabs);
  return { next: { projectId, tabs }, events, changed };
}

function setProjectHash(id: string | null) {
  const target = id ? `#${encodeURIComponent(id)}` : '';
  if (window.location.hash === target) return;
  if (!target && !window.location.hash) return;
  const url = window.location.pathname + window.location.search + target;
  history.replaceState(null, '', url);
}

export default function App() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [workspace, setWorkspace] = useState<Workspace>({ projects: {} });
  const [{ state: initialActive, events: bootEvents }] = useState(() => loadActive());
  const [active, setActive] = useState<ActiveState>(initialActive);
  const [loaded, setLoaded] = useState(false);
  const [authState, setAuthState] = useState<{ required: boolean; authenticated: boolean; username?: string } | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Mobile-only right drawer for Review (model: web.ReviewPanel). Desktop
  // renders the same panel as a permanent third column.
  const [reviewDrawerOpen, setReviewDrawerOpen] = useState(false);
  const [appToast, setAppToast] = useState<string | null>(null);
  // Model: web.SessionAlerts — pending "finished / needs you" cards, oldest first.
  const [alerts, setAlerts] = useState<SessionEvent[]>([]);
  // Model: web.SessionList — bumped to make the Sessions view refetch now.
  const [sessionListSignal, setSessionListSignal] = useState(0);
  const unreadSessionKeys = useMemo(() => new Set(alerts.map(alertKey)), [alerts]);
  // Model: web.Inbox — the notification history; the column is closed until
  // the inbox button opens it.
  const [inboxOpen, setInboxOpen] = useState(false);
  const closeInbox = useCallback(() => setInboxOpen(false), []);
  const [inbox, setInbox] = useState<InboxState>(EMPTY_INBOX);
  const [inboxLoading, setInboxLoading] = useState(false);
  const inboxSeq = useRef(0);
  const inboxCount = useRef(0);
  inboxCount.current = inbox.items.length;
  // Re-read the newest page (as many rows as are loaded, so "Load older"
  // results don't vanish). A newer call wins over a slower older one.
  const refreshInbox = useCallback(async () => {
    const seq = ++inboxSeq.current;
    const limit = Math.min(200, Math.max(INBOX_PAGE, inboxCount.current));
    try {
      const r = await listNotifications({ limit });
      if (seq !== inboxSeq.current) return;
      setInbox({ items: r.items, unread: r.unread, hasMore: r.items.length >= limit });
    } catch {}
  }, []);
  const loadOlderInbox = useCallback(async () => {
    const last = inbox.items[inbox.items.length - 1];
    if (!last) return;
    const seq = ++inboxSeq.current;
    setInboxLoading(true);
    try {
      const r = await listNotifications({ before: last.at, limit: INBOX_PAGE });
      if (seq !== inboxSeq.current) return;
      setInbox((s) => ({ items: [...s.items, ...r.items.filter((i) => !s.items.some((x) => x.id === i.id))], unread: r.unread, hasMore: r.items.length >= INBOX_PAGE }));
    } catch {} finally { setInboxLoading(false); }
  }, [inbox.items]);
  const markInboxRead = useCallback((ids: string[] | 'all') => {
    if (ids !== 'all' && ids.length === 0) return;
    setInbox((s) => markLocallyRead(s, ids === 'all' ? 'all' : new Set(ids), Date.now()));
    void markNotificationsRead(ids === 'all' ? { all: true } : { ids })
      .then(() => setSessionListSignal((n) => n + 1), () => { void refreshInbox(); });
  }, [refreshInbox]);
  // Model: web.Inbox — dismissing a pop-up card (× or Clear all) counts as
  // seeing it. Marked by session on the server too, in case the row isn't in
  // the loaded page.
  const markInboxSessionsRead = useCallback((events: readonly SessionEvent[]) => {
    const withSession = events.filter((e) => e.sessionId);
    if (withSession.length === 0) return;
    const ids = new Set(unreadForSessions(inbox.items, withSession).map((i) => i.id));
    if (ids.size > 0) setInbox((s) => markLocallyRead(s, ids, Date.now()));
    void markNotificationsRead({ sessions: withSession.map((e) => ({ projectId: e.projectId, tabType: e.tabType, sessionId: e.sessionId! })) })
      .then(() => setSessionListSignal((n) => n + 1), () => { void refreshInbox(); });
  }, [inbox.items, refreshInbox]);
  // Another page changed what is read: the Sessions view's marks follow.
  const onInboxChanged = useCallback(() => {
    void refreshInbox();
    setSessionListSignal((n) => n + 1);
  }, [refreshInbox]);
  const removeInboxItem = useCallback((item: InboxItem) => {
    setInbox((s) => removeLocally(s, item.id));
    void deleteNotifications({ ids: [item.id] }).catch(() => { void refreshInbox(); });
  }, [refreshInbox]);
  const clearInbox = useCallback(() => {
    setInbox(EMPTY_INBOX);
    void deleteNotifications({ all: true }).catch(() => { void refreshInbox(); });
  }, [refreshInbox]);
  const appToastTimer = useRef<number | null>(null);
  const showAppToast = useCallback((text: string) => {
    setAppToast(text);
    if (appToastTimer.current) window.clearTimeout(appToastTimer.current);
    appToastTimer.current = window.setTimeout(() => setAppToast(null), 2500);
  }, []);
  const [localPrefs, setLocalPrefs] = useState<LocalPrefs>(() => loadLocalPrefs());
  useEffect(() => {
    try {
      localStorage.setItem(CLAUDE_BRIDGE_LS_KEY, localPrefs.claudeBridge);
      localStorage.setItem(SHOW_WIRE_MENU_LS_KEY, localPrefs.showWireMenu ? '1' : '0');
      localStorage.setItem(ENABLE_CLAUDE_LS_KEY, localPrefs.enableClaude ? '1' : '0');
      localStorage.setItem(ENABLE_DEVIN_LS_KEY, localPrefs.enableDevin ? '1' : '0');
    } catch {}
  }, [localPrefs]);
  const [sidebarView, setSidebarView] = useState<SidebarView>(() => loadSidebarView());
  useEffect(() => {
    try { localStorage.setItem(SIDEBAR_VIEW_LS_KEY, sidebarView); } catch {}
  }, [sidebarView]);
  const [sidebarWidth, setSidebarWidth] = useState<number | null>(() => loadSidebarWidth());
  useEffect(() => {
    try {
      if (sidebarWidth == null) localStorage.removeItem(SIDEBAR_WIDTH_LS_KEY);
      else localStorage.setItem(SIDEBAR_WIDTH_LS_KEY, String(sidebarWidth));
    } catch {}
  }, [sidebarWidth]);
  // Drag state for the sidebar's right-edge handle; pointer capture keeps the
  // drag alive even when the cursor leaves the 6px bar.
  const sidebarDragRef = useRef<{ startX: number; startW: number } | null>(null);
  const onSidebarResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const panel = e.currentTarget.parentElement;
    if (!panel) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    sidebarDragRef.current = { startX: e.clientX, startW: panel.offsetWidth };
  };
  const onSidebarResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = sidebarDragRef.current;
    if (!d) return;
    setSidebarWidth(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, d.startW + (e.clientX - d.startX))));
  };
  const onSidebarResizeUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!sidebarDragRef.current) return;
    sidebarDragRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };
  const [reviewWidth, setReviewWidth] = useState<number | null>(() => loadReviewWidth());
  useEffect(() => {
    try {
      if (reviewWidth == null) localStorage.removeItem(REVIEW_WIDTH_LS_KEY);
      else localStorage.setItem(REVIEW_WIDTH_LS_KEY, String(reviewWidth));
    } catch {}
  }, [reviewWidth]);
  const [reviewCollapsed, setReviewCollapsed] = useState<boolean>(() => loadReviewCollapsed());
  useEffect(() => {
    try { localStorage.setItem(REVIEW_COLLAPSED_LS_KEY, reviewCollapsed ? '1' : '0'); } catch {}
  }, [reviewCollapsed]);
  // Model: web.SidePanel — Maximize, and asks to show a tab (Review / a new launcher).
  const [sideMax, setSideMax] = useState<boolean>(() => { try { return localStorage.getItem(SIDE_MAX_LS_KEY) === '1'; } catch { return false; } });
  useEffect(() => {
    try { localStorage.setItem(SIDE_MAX_LS_KEY, sideMax ? '1' : '0'); } catch {}
  }, [sideMax]);
  const [sideRequest, setSideRequest] = useState<SideRequest | null>(null);
  const askSide = (kind: 'review' | 'launcher') => setSideRequest((prev) => ({ kind, seq: (prev?.seq ?? 0) + 1 }));
  // Model: SideChat (/btw) — show the side panel with the side chat about a session.
  // focus: a message or selected passage it is about (model:
  // web.MessageActions "Side chat", web.SideChatOnSelection).
  const openSideChat = (sessionId: string, label: string, question: string, focus?: SideFocus) => {
    setReviewCollapsed(false);
    setReviewDrawerOpen(true);
    setSideRequest((prev) => ({ kind: 'btw', sessionId, label, question, focus, seq: (prev?.seq ?? 0) + 1 }));
  };
  // Model: web.SidePanel — show a session tool tab (Progress, ...) beside the chat.
  const openSideTool = (kind: 'progress' | 'artifacts' | 'prompts') => {
    setReviewCollapsed(false);
    setReviewDrawerOpen(true);
    setSideRequest((prev) => ({ kind: 'tool', want: { kind }, seq: (prev?.seq ?? 0) + 1 }));
  };
  // Model: web.SideFile — a file named in the conversation, beside the chat.
  const openSideFile = (path: string, line?: number) => {
    setReviewCollapsed(false);
    setReviewDrawerOpen(true);
    setSideRequest((prev) => ({ kind: 'file', path, line, seq: (prev?.seq ?? 0) + 1 }));
  };
  // Model: web.PreviewView — the pages each session's Claude has open
  // (show_preview), as its server connection last told: the side panel opens
  // the new ones beside the chat and closes those whose server has stopped.
  // State, not a request: two pages shown at once must both arrive.
  // The panel only pops open for the session in front.
  const followSessionIdRef = useRef<string | undefined>(undefined);
  const [sidePages, setSidePages] = useState<Record<string, SessionPages & { projectId: string }>>({});
  const showSidePages = (projectId: string, sessionId: string, got: SessionPages) => {
    setSidePages((prev) => ({ ...prev, [sessionId]: { ...mergePages(prev[sessionId], got), projectId } }));
  };
  // The side panel opened a page (it skips those this device has opened
  // already: the server sends them all again on every (re)connect).
  const revealSidePreview = (owner: string | undefined) => {
    if (!owner || owner === followSessionIdRef.current) {
      setReviewCollapsed(false);
      setReviewDrawerOpen(true);
    }
  };
  // Comments and bookmarks land in Review: bring its tab forward.
  const showReview = () => { setReviewCollapsed(false); askSide('review'); };
  // Model: web.CommandPalette — Cmd/Ctrl+K opens it; Option+J / Option+K move
  // to the next / previous tab of the project (read through a ref: the
  // listener is registered once).
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Model: web.History — open, and what it starts with.
  const [historyStart, setHistoryStart] = useState<HistoryStart | null>(null);
  const tabCycleRef = useRef<{ pid: string | null; ids: string[]; active: string | null }>({ pid: null, ids: [], active: null });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyK') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && (e.code === 'KeyJ' || e.code === 'KeyK')) {
        const { pid, ids, active } = tabCycleRef.current;
        const next = cycleTab(ids, active, e.code === 'KeyJ' ? 1 : -1);
        if (!pid || !next) return;
        e.preventDefault();
        setActiveSelectionRef.current(pid, next);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  // Model: web.SidePanel — Option+T: a new launcher tab in the side panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.metaKey || e.ctrlKey || e.code !== 'KeyT') return;
      e.preventDefault();
      setReviewCollapsed(false);
      setDrawerOpen(false);
      setReviewDrawerOpen(true);
      askSide('launcher');
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const [currentBatches, setCurrentBatches] = useState<Record<string, string>>(() => loadCurrentBatches());
  useEffect(() => {
    try { localStorage.setItem(REVIEW_CURRENT_BATCH_LS_KEY, JSON.stringify(currentBatches)); } catch {}
  }, [currentBatches]);
  // Drag bar on the Review panel's *left* edge: moving the pointer left grows it.
  const reviewDragRef = useRef<{ startX: number; startW: number } | null>(null);
  const onReviewResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const panel = e.currentTarget.parentElement;
    if (!panel) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    reviewDragRef.current = { startX: e.clientX, startW: panel.offsetWidth };
  };
  const onReviewResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = reviewDragRef.current;
    if (!d) return;
    setReviewWidth(Math.min(REVIEW_MAX_WIDTH, Math.max(REVIEW_MIN_WIDTH, d.startW - (e.clientX - d.startX))));
  };
  const onReviewResizeUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!reviewDragRef.current) return;
    reviewDragRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };
  // Latest workspace for event handlers that need the current tab lists
  // without threading it through every call site.
  const workspaceRef = useRef<Workspace>(workspace);
  workspaceRef.current = workspace;
  const [refreshKey, setRefreshKey] = useState<Record<string, number>>({});
  // Lazy-mount: tabs only mount when they first become active. Once mounted,
  // they stay mounted (and hidden with display:none) so switching back is
  // instant. Otherwise a workspace with 77 devin tabs would open 77 WSes and
  // hit 77 transcript endpoints at boot.
  const [visitedTabs, setVisitedTabs] = useState<Set<string>>(new Set());
  // Model: web.TabContextMenu "Reopen Closed Tab" — this page only.
  const [closedTabs, setClosedTabs] = useState<ClosedTab[]>([]);
  const exportApiRef = useRef<Map<string, { open: () => void; canExport: boolean }>>(new Map());
  const [exportApiVersion, setExportApiVersion] = useState(0);
  const registerExportApi = useCallback(
    (tabId: string, api: { open: () => void; canExport: boolean } | null) => {
      if (api) exportApiRef.current.set(tabId, api);
      else exportApiRef.current.delete(tabId);
      setExportApiVersion((n) => n + 1);
    },
    [],
  );
  // Per-tab session panel APIs (model: web.RevealMessage /
  // web.InsertBatchPrompt). A jump / send that has to open or lazy-mount a
  // tab parks its request in pendingReveal / pendingInsert until that tab's
  // panel registers.
  const panelApiRef = useRef<Map<string, SessionPanelApi>>(new Map());
  const pendingRevealRef = useRef<{ tabId: string; anchor: string } | null>(null);
  const pendingInsertRef = useRef<{ tabId: string; text: string; batchId?: string } | null>(null);
  // Model: web.AddToChat — quotes for a session panel that isn't mounted yet.
  const pendingQuotesRef = useRef<{ tabId: string; quotes: ChatQuote[] } | null>(null);
  // Model: web.NewSessionBar — the draft for the tab replacing a blank one, and
  // the blank tab a project is being added for.
  const pendingDraftRef = useRef<{ tabId: string; draft: SessionDraft } | null>(null);
  const addingForRef = useRef<BlankSession | MovableSession | null>(null);
  // Model: web.MoveSessionBar — the session on its way to a project.
  const [movingSession, setMovingSession] = useState<string | null>(null);
  // Model: web.KeepDraft — unsent drafts of tabs whose panel is not mounted.
  const [keptDrafts] = useState(() => createDraftStore());
  const fireReveal = useCallback((tabId: string, anchor: string) => {
    const api = panelApiRef.current.get(tabId);
    if (!api) return false;
    pendingRevealRef.current = null;
    logDebug('review', `reveal ${anchor} in tab ${tabId}`);
    // Far back in a long conversation this takes seconds: say what is going on.
    const slow = window.setTimeout(() => showAppToast('Going back to that message…'), 1200);
    api.reveal(anchor).then((found) => {
      window.clearTimeout(slow);
      if (!found) showAppToast('Message not found in this session');
    });
    return true;
  }, [showAppToast]);
  const fireInsert = useCallback((tabId: string, text: string, batchId?: string) => {
    const api = panelApiRef.current.get(tabId);
    if (!api) return false;
    pendingInsertRef.current = null;
    logDebug('review', `insert ${batchId ? `batch ${batchId}` : 'quote'} into tab ${tabId} (${text.length} chars)`);
    api.insertPrompt(text, batchId);
    return true;
  }, []);
  // Model: web.CloseTab — per-tab "may I close?" guards (EditorPanel).
  const closeGuardRef = useRef<Map<string, () => boolean>>(new Map());
  const registerCloseGuard = useCallback((tabId: string, guard: (() => boolean) | null) => {
    if (guard) closeGuardRef.current.set(tabId, guard);
    else closeGuardRef.current.delete(tabId);
  }, []);
  const registerPanelApi = useCallback((tabId: string, api: SessionPanelApi | null) => {
    if (!api) {
      const leaving = panelApiRef.current.get(tabId);
      panelApiRef.current.delete(tabId);
      if (leaving) keptDrafts.save(tabId, leaving.getDraft());
      return;
    }
    panelApiRef.current.set(tabId, api);
    // First, so that what is inserted below goes after it.
    const kept = keptDrafts.take(tabId);
    if (kept) {
      // A session that has started knows its own model; only a blank one
      // starts over and has to be told again.
      const started = Object.values(workspaceRef.current.projects).some((p) => p.tabs.some((t) => t.id === tabId && isSessionTab(t) && !!t.resumeId));
      api.putDraft(started ? { ...kept, model: null } : kept);
    }
    const reveal = pendingRevealRef.current;
    if (reveal && reveal.tabId === tabId) fireReveal(tabId, reveal.anchor);
    const insert = pendingInsertRef.current;
    if (insert && insert.tabId === tabId) fireInsert(tabId, insert.text, insert.batchId);
    const quotes = pendingQuotesRef.current;
    if (quotes && quotes.tabId === tabId) {
      pendingQuotesRef.current = null;
      api.addQuotes(quotes.quotes);
    }
    const draft = pendingDraftRef.current;
    if (draft && draft.tabId === tabId) {
      pendingDraftRef.current = null;
      api.putDraft(draft.draft);
    }
  }, [fireReveal, fireInsert, keptDrafts]);
  // Model: web.TabActivityMarkers rule-311. Mounted session panels report
  // generating / awaitingInput; TabBar renders the markers.
  const [tabActivity, setTabActivity] = useState<Record<string, TabActivity>>({});
  const reportActivity = useCallback((tabId: string, activity: TabActivity | null) => {
    setTabActivity((cur) => {
      if (!activity) {
        if (!(tabId in cur)) return cur;
        const { [tabId]: _gone, ...rest } = cur;
        return rest;
      }
      if (sameActivity(cur[tabId], activity)) return cur;
      return { ...cur, [tabId]: activity };
    });
  }, []);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [automationsOpen, setAutomationsOpen] = useState(false);
  const [devinUsageOpen, setDevinUsageOpen] = useState(false);
  // Model: web.ProjectManager dialog.
  const [projectManagerOpen, setProjectManagerOpen] = useState(false);
  // Model: server.GitHosts — back from a code host's sign-in page
  // (?github=connected, ?gitcode=error&reason=…): reopen the Projects dialog
  // on that host's side.
  const [hostReturn] = useState<{ host: GitHostId; ok: boolean; reason: string | null } | null>(() => {
    const q = new URLSearchParams(window.location.search);
    const host = GIT_HOSTS.find((h) => q.get(h.id) === 'connected' || q.get(h.id) === 'error')?.id;
    if (!host) return null;
    const ok = q.get(host) === 'connected';
    q.delete(host);
    const reason = q.get('reason');
    q.delete('reason');
    const rest = q.toString();
    window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : '') + window.location.hash);
    return { host, ok, reason };
  });
  useEffect(() => { if (hostReturn) setProjectManagerOpen(true); }, [hostReturn]);
  const [debugOpen, setDebugOpen] = useState(false);
  const [picker, setPicker] = useState<{
    title: string;
    items: PickerItem[];
    onPick: (id: string) => void;
  } | null>(null);

  // Initial load — guarded so strict-mode double-mount doesn't double-fire
  // network calls or duplicate debug events.
  const bootRanRef = useRef(false);
  useEffect(() => {
    if (bootRanRef.current) return;
    bootRanRef.current = true;
    for (const msg of bootEvents) logDebug('init', msg);
    (async () => {
      const auth = await getAuthStatus();
      logDebug(
        'auth',
        `required=${auth.required} authenticated=${auth.authenticated}${auth.username ? ` username=${auth.username}` : ''}`,
      );
      setAuthState(auth);
      if (auth.required && !auth.authenticated) {
        logDebug('auth', 'not authenticated → showing login');
        return;
      }
      const [ps, ws, st] = await Promise.all([listProjects(), getWorkspace(), getSettings()]);
      logDebug(
        'load',
        `projects: ${ps.length} (${ps.map((p) => p.id).join(', ') || 'none'})`,
      );
      const wsProjectIds = Object.keys(ws.projects || {});
      const totalTabs = wsProjectIds.reduce(
        (n, pid) => n + (ws.projects[pid]?.tabs?.length ?? 0),
        0,
      );
      logDebug(
        'load',
        `workspace: ${wsProjectIds.length} project(s), ${totalTabs} tab(s) total`,
      );
      logDebug(
        'load',
        `settings: theme=${st.theme} fontScale=${st.fontScale} sendKey=${st.sendKey} model=${st.model || '(default)'} devinModel=${st.devinModel || '(default)'} devinMode=${st.devinMode || '(default)'} showStderr=${st.showStderr ?? false} richCopy=${st.richCopy ?? false} review=${st.review ?? false}`,
      );
      setProjects(ps);
      setWorkspace(ws);
      setSettings(st);
      // Summarize devin/chat tabs at boot; only dump per-tab detail for the
      // ones missing resumeId, which is the signal we care about when a tab
      // renders blank.
      let devinTotal = 0;
      let chatTotal = 0;
      const missing: Array<{ kind: 'devin' | 'chat'; pid: string; id: string; title?: string }> = [];
      for (const [pid, pws] of Object.entries(ws.projects || {})) {
        for (const t of pws.tabs || []) {
          if (t.type !== 'devin' && t.type !== 'session') continue;
          if (t.type === 'devin') devinTotal++;
          else chatTotal++;
          if (!t.resumeId) {
            missing.push({ kind: t.type === 'devin' ? 'devin' : 'chat', pid, id: t.id, title: t.title });
          }
        }
      }
      logDebug(
        'load',
        `boot tabs: devin=${devinTotal} chat=${chatTotal} missingResumeId=${missing.length}`,
      );
      for (const { kind, pid, id, title } of missing) {
        logDebug(
          `${kind}:tab`,
          `boot missing resumeId: project=${pid} tab=${id} title=${JSON.stringify(title ?? null)}`,
        );
      }
      setLoaded(true);
      logDebug('load', 'boot complete, entering reconcile phase');
    })();
  }, []);

  function updateSettings(next: Settings) {
    setSettings(next);
    putSettings(next);
  }

  useEffect(() => {
    document.documentElement.dataset.theme = settings.theme;
  }, [settings.theme]);

  useEffect(() => {
    document.documentElement.dataset.fontScale = settings.fontScale;
  }, [settings.fontScale]);

  // Per-project debounced persistence. Each project has its own timer +
  // pending payload so writes to project A never carry stale project B state
  // in the same request — this was the root cause of multi-window tab-loss
  // (two windows both PUTting the whole workspace clobbered each other).
  // Timers are flushed on page unload via keepalive fetch so the last write
  // in the debounce window still reaches the server if the user closes fast.
  const projectSaveTimers = useRef<Map<string, number>>(new Map());
  const projectSavePayloads = useRef<Map<string, ProjectWorkspace>>(new Map());
  const flushProjectSave = useCallback((pid: string) => {
    const timer = projectSaveTimers.current.get(pid);
    if (timer) window.clearTimeout(timer);
    projectSaveTimers.current.delete(pid);
    const pw = projectSavePayloads.current.get(pid);
    projectSavePayloads.current.delete(pid);
    if (pw) putProjectWorkspace(pid, pw);
  }, []);
  const saveProjectWorkspace = useCallback((projectId: string, pw: ProjectWorkspace) => {
    // Keep the ref current right away: two saves in one event (a panel's send
    // retitles its tab, then marks a Review Batch sent) each rebuild the slot
    // from workspaceRef and must not drop the other's change.
    workspaceRef.current = {
      ...workspaceRef.current,
      projects: { ...workspaceRef.current.projects, [projectId]: pw },
    };
    setWorkspace((ws) => ({
      ...ws,
      projects: { ...ws.projects, [projectId]: pw },
    }));
    projectSavePayloads.current.set(projectId, pw);
    const existing = projectSaveTimers.current.get(projectId);
    if (existing) window.clearTimeout(existing);
    projectSaveTimers.current.set(
      projectId,
      window.setTimeout(() => flushProjectSave(projectId), 250),
    );
  }, [flushProjectSave]);

  // Flush any pending per-project saves before the page unloads. Both events
  // for cross-browser coverage: pagehide fires reliably on mobile Safari
  // (where beforeunload is unreliable), beforeunload fires on desktop.
  // keepalive: true lets the request survive tab teardown.
  useEffect(() => {
    const flush = () => {
      for (const [pid, timer] of projectSaveTimers.current.entries()) {
        window.clearTimeout(timer);
        const pw = projectSavePayloads.current.get(pid);
        if (pw) {
          try {
            fetch(`/api/workspace/projects/${encodeURIComponent(pid)}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(pw),
              keepalive: true,
            });
          } catch {}
        }
      }
      projectSaveTimers.current.clear();
      projectSavePayloads.current.clear();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, []);

  // Persist active state synchronously so a quick refresh doesn't lose it.
  // Deps are narrowed to `active.tabs` — setActiveProject preserves the tabs
  // reference so it won't spuriously refire this effect. First mount is
  // skipped because the initial state was just read from localStorage:
  // writing it back would be a redundant round-trip.
  const persistMountedRef = useRef(false);
  useEffect(() => {
    if (!persistMountedRef.current) {
      persistMountedRef.current = true;
      return;
    }
    saveActive(active);
    const summary = Object.entries(active.tabs)
      .map(([pid, tid]) => `${pid}:${tid ?? 'null'}`)
      .join(', ');
    logDebug('persist', `wrote active-tab map to localStorage (${Object.keys(active.tabs).length} project(s)${summary ? ` — ${summary}` : ''})`);
  }, [active.tabs]);

  // Reflect active project to the URL hash so it's shareable / survives copy.
  // lastProjectId is PWA-only: browser mode never reads it back (URL hash is
  // the source of truth) so writing it there would be dead I/O.
  useEffect(() => {
    const before = window.location.hash;
    setProjectHash(active.projectId);
    const after = window.location.hash;
    if (before !== after) {
      logDebug('persist', `URL hash: "${before || '(empty)'}" → "${after || '(empty)'}"`);
    }
    if (!IS_PWA) return;
    try {
      if (active.projectId) {
        localStorage.setItem(LAST_PROJECT_LS_KEY, active.projectId);
        logDebug('persist', `wrote lastProjectId = ${active.projectId}`);
      } else {
        localStorage.removeItem(LAST_PROJECT_LS_KEY);
        logDebug('persist', 'cleared lastProjectId');
      }
    } catch (e) {
      logDebug('persist', `failed to write lastProjectId: ${String(e)}`);
    }
  }, [active.projectId]);

  // Track external hash edits (back/forward, manual edit, paste of a deep link).
  useEffect(() => {
    function onHash() {
      const next = projectIdFromHash();
      setActive((a) => {
        if (a.projectId === next) {
          logDebug('hash', `hashchange → ${next ?? 'null'} (no change)`);
          return a;
        }
        logDebug('hash', `hashchange: active project ${a.projectId ?? 'null'} → ${next ?? 'null'}`);
        return { ...a, projectId: next };
      });
    }
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Reconcile stored active state against actual data once both projects and
  // workspace have loaded — clears stale ids pointing at deleted projects /
  // closed tabs, falling back to the first available.
  const activeProjectId = active.projectId;
  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? null,
    [projects, activeProjectId],
  );
  const projectWs = activeProjectId ? workspace.projects[activeProjectId] : undefined;
  const tabs: Tab[] = projectWs?.tabs ?? [];
  const batches: Batch[] = projectWs?.batches ?? [];
  const bookmarks: Bookmark[] = projectWs?.bookmarks ?? [];
  const activeTabId = activeProjectId ? (active.tabs[activeProjectId] ?? null) : null;

  // Narrow signatures for the reconcile effect. Depending on the full
  // `workspace` / `active` objects makes reconcile fire on every onTitle /
  // onSessionId write, even when the tab-id set hasn't changed — reconcile
  // then no-ops but still runs + logs. These sigs change only when the
  // inputs reconcile actually cares about change.
  // Archived flag is part of the signature: archiving the active project must
  // re-run reconcile so it falls back to a visible one (model: web.ArchiveProject).
  const projectIdsSig = useMemo(
    () => projects.map((p) => `${p.id}${p.archived ? '!' : ''}`).join('\0'),
    [projects],
  );
  const activeTabsSig = useMemo(() => {
    if (!activeProjectId) return '';
    return (workspace.projects[activeProjectId]?.tabs ?? []).map((t) => t.id).join('\0');
  }, [workspace, activeProjectId]);
  const activeTabsMapKeysSig = useMemo(
    () => Object.keys(active.tabs).sort().join('\0'),
    [active.tabs],
  );

  // Reconcile stored active state against actual data once both projects and
  // workspace have loaded — clears stale ids pointing at deleted projects /
  // closed tabs, falling back to the first available.
  // The ref suppresses the immediate follow-up run caused by our own setActive
  // in the previous cycle — that second run would just re-validate the tab we
  // just wrote and log a spurious "keep". A user-driven setActive still runs
  // normally because the ref was cleared on the last cycle.
  const reconcileSelfRef = useRef(false);
  useEffect(() => {
    if (!loaded) return;
    if (reconcileSelfRef.current) {
      reconcileSelfRef.current = false;
      return;
    }
    const { next, events, changed } = reconcileActive(active, projects, workspace);
    for (const msg of events) logDebug('reconcile', msg);
    if (changed) {
      reconcileSelfRef.current = true;
      setActive(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, projectIdsSig, activeProjectId, activeTabId, activeTabsSig, activeTabsMapKeysSig]);
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? null;

  // Another project: only its tab in front loads now (lib/panelCache). Set
  // while rendering, so the others are not mounted even once.
  const [mountedFor, setMountedFor] = useState(activeProjectId);
  if (mountedFor !== activeProjectId) {
    setMountedFor(activeProjectId);
    setVisitedTabs((prev) => mountedOnProjectOpen(prev, tabs));
  }
  const activeExport = useMemo(
    () => (activeTabId ? exportApiRef.current.get(activeTabId) ?? null : null),
    [activeTabId, exportApiVersion],
  );

  // Reflect the active project name into the browser tab title so users with
  // multiple windows open can tell them apart from the OS tab strip.
  useEffect(() => {
    document.title = titleWithUnread(activeProject ? `${activeProject.name} — AI Studio` : 'AI Studio', alerts.length);
  }, [activeProject, alerts.length]);

  // Model: web.SessionAlerts — what the user is looking at, for deciding
  // whether an event is news. Refs: the socket callback outlives renders.
  const viewState = (): ViewState => ({
    attending: document.visibilityState === 'visible' && document.hasFocus(),
    activeProjectId,
    activeTab: activeTab && isSessionTab(activeTab) ? activeTab : null,
  });
  const viewStateRef = useRef(viewState);
  viewStateRef.current = viewState;
  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);
  const describeAlert = (e: SessionEvent) => ({
    event: e,
    title: alertSessionTitle(e, workspace.projects[e.projectId]?.tabs ?? []),
    project: projects.find((p) => p.id === e.projectId)?.name ?? '',
  });
  const describeAlertRef = useRef(describeAlert);
  describeAlertRef.current = describeAlert;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const openSessionAlertRef = useRef<(e: SessionEvent) => void>(() => {});
  const onSessionEvent = useCallback((e: SessionEvent) => {
    // Model: web.SessionList — any session event means the list is stale.
    setSessionListSignal((n) => n + 1);
    // Model: web.Inbox — the server has stored it; fetch the new row.
    void refreshInbox();
    const view = viewStateRef.current();
    if (isViewing(e, view)) return;
    setAlerts((prev) => upsertAlert(prev, e));
    const s = settingsRef.current;
    if (s.notifySound ?? true) playChime(e.kind);
    if (s.notifySystem && !view.attending) {
      const d = describeAlertRef.current(e);
      void showSystemNotification(
        { title: d.title, body: `${alertHeadline(e.kind)}${d.project ? ` · ${d.project}` : ''}`, tag: alertKey(e), data: e },
        () => openSessionAlertRef.current(e),
      );
    }
  }, []);
  const signedIn = !!authState && (!authState.required || authState.authenticated);
  useSessionEvents(signedIn && (settings.notify ?? true), onSessionEvent, onInboxChanged);
  useEffect(() => { if (signedIn) void refreshInbox(); }, [signedIn, refreshInbox]);
  // Model: web.Inbox — looking at a session marks its notification read, the
  // same moment its pop-up card goes away.
  useEffect(() => {
    const sweep = () => markInboxRead(viewedUnread(inbox.items, viewStateRef.current()).map((i) => i.id));
    sweep();
    window.addEventListener('focus', sweep);
    document.addEventListener('visibilitychange', sweep);
    return () => {
      window.removeEventListener('focus', sweep);
      document.removeEventListener('visibilitychange', sweep);
    };
  }, [activeProjectId, activeTab, inbox.items, markInboxRead]);
  // Going to a session on your own clears its alert; so does coming back to
  // the page while it is the one on screen.
  useEffect(() => {
    const sweep = () => setAlerts((prev) => dropSeen(prev, viewStateRef.current()) as SessionEvent[]);
    sweep();
    window.addEventListener('focus', sweep);
    document.addEventListener('visibilitychange', sweep);
    return () => {
      window.removeEventListener('focus', sweep);
      document.removeEventListener('visibilitychange', sweep);
    };
  }, [activeProjectId, activeTab]);
  // A clicked system notification comes back through the service worker.
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (m: MessageEvent) => {
      if (m.data?.type === 'session-alert-open' && m.data.event?.projectId) openSessionAlertRef.current(m.data.event as SessionEvent);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, []);
  // Model: server.WebPush — a notification clicked while the app was closed
  // opens it at /#alert=<event> (sw.js): go to that session once loaded.
  useEffect(() => {
    if (!loaded) return;
    const e = alertFromHash(window.location.hash) as SessionEvent | null;
    if (!e?.projectId) return;
    history.replaceState(null, '', window.location.pathname + window.location.search);
    openSessionAlertRef.current(e);
  }, [loaded]);

  // Model: web.AddToChat — the session tab the user was last in, per project:
  // where a passage quoted from a file goes.
  const lastSessionTabRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    if (activeProjectId && activeTab && isSessionTab(activeTab)) lastSessionTabRef.current.set(activeProjectId, activeTab.id);
  }, [activeProjectId, activeTab]);

  // Model: web.SidePanel — the session a "follow" Changes tab shows: the one
  // in front, else the one the user was last in. Claude sessions are looked
  // up by id (the server knows which worktree each runs in); a fresh child
  // tab names its worktree before it has an id. Devin runs in the project.
  const lastSessionId = activeProjectId ? lastSessionTabRef.current.get(activeProjectId) : undefined;
  const followCandidate = activeTab && isSessionTab(activeTab) ? activeTab : tabs.find((t) => t.id === lastSessionId) ?? null;
  const followTab = followCandidate && isSessionTab(followCandidate) ? followCandidate : null;
  const followTitle = followTab ? (('title' in followTab && followTab.title) || tabTitle(followTab)) : '';
  const followSessionId = followTab && followTab.type !== 'devin' ? followTab.resumeId : undefined;
  followSessionIdRef.current = followSessionId;
  const followWorktree = followTab?.type === 'claude-sdk' ? followTab.worktree : undefined;
  const follow: FollowInfo | null = useMemo(
    () => (followTab ? { sessionId: followSessionId, worktree: followWorktree, label: followTitle } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [followTab?.id, followSessionId, followWorktree, followTitle],
  );

  // Record that a tab was visited so lazy-mount keeps it alive after the
  // first switch away. Fires whenever the active tab id changes.
  useEffect(() => {
    if (!activeTabId) return;
    setVisitedTabs((prev) => {
      if (prev.has(activeTabId)) return prev;
      const next = new Set(prev);
      next.add(activeTabId);
      logDebug('tab', `visited tabs +${activeTabId} (${next.size} mounted)`);
      return next;
    });
  }, [activeTabId]);

  // Model: web.NewSession — New opens a blank session tab at once: the same
  // chat as any other. Nothing is saved as a session until its first message.
  // The provider New uses unless told otherwise: the one last chosen.
  const [newKind, setNewKind] = useState<SessionKind>(() => (localStorage.getItem(NEW_KIND_LS_KEY) === 'devin' ? 'devin' : 'claude'));
  useEffect(() => { try { localStorage.setItem(NEW_KIND_LS_KEY, newKind); } catch {} }, [newKind]);
  const newKinds: SessionKind[] = [...(localPrefs.enableClaude ? ['claude' as const] : []), ...(localPrefs.enableDevin ? ['devin' as const] : [])];
  // Belongs to the project named by the caller, else the selected one, else none.
  function newSession(projectId: string = activeProjectId ?? NO_PROJECT_ID, kind?: SessionKind) {
    setDrawerOpen(false);
    if (kind) setNewKind(kind);
    const wanted = kind ?? newKind;
    return startSession(newSessionProject(projects, projectId, activeProjectId), newKinds.includes(wanted) ? wanted : newKinds[0] ?? 'claude');
  }

  // A fresh session tab in any project, brought to the front with it.
  // `replace`: the blank tab it takes the place of (it may be in another
  // project); what was typed there comes along.
  function startSession(projectId: string, kind: SessionKind, replace?: BlankSession): string | undefined {
    const draft = replace && panelApiRef.current.get(replace.tabId)?.getDraft();
    if (draft?.files.length && !window.confirm('Attached files stay in the current project and have to be added again. Switch anyway?')) return;
    const d = new Date();
    const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const type = kind === 'devin' ? 'devin' as const : localPrefs.claudeBridge === 'sdk' ? 'claude-sdk' as const : 'session' as const;
    const title = `${type === 'devin' ? 'Devin' : type === 'claude-sdk' ? 'SDK' : 'Chat'} ${time}`;
    const tab: Tab = { id: randomId(), type, title };
    logDebug('tab', `startSession: new ${type} tab ${tab.id} (fresh) in project ${projectId}`);
    const tabsOf = (id: string) => workspaceRef.current.projects[id]?.tabs ?? [];
    if (draft) pendingDraftRef.current = { tabId: tab.id, draft: { ...draft, files: [] } };
    if (replace?.projectId === projectId) {
      updateProjectTabs(projectId, tabsOf(projectId).map((t) => (t.id === replace.tabId ? tab : t)));
    } else {
      if (replace) {
        const rest = tabsOf(replace.projectId).filter((t) => t.id !== replace.tabId);
        updateProjectTabs(replace.projectId, rest);
        setActiveSelection(replace.projectId, rest[rest.length - 1]?.id ?? null);
      }
      updateProjectTabs(projectId, [...tabsOf(projectId), tab]);
    }
    setActiveSelection(projectId, tab.id);
    setActiveProject(projectId);
    return tab.id;
  }

  function setActiveProject(id: string) {
    setActive((a) => {
      if (a.projectId === id) {
        logDebug('nav', `setActiveProject(${id}) — already active, no-op`);
        return a;
      }
      logDebug('nav', `setActiveProject: ${a.projectId ?? 'null'} → ${id}`);
      return { ...a, projectId: id };
    });
  }

  // For listeners registered once (Option+J / Option+K).
  const setActiveSelectionRef = useRef<(projectId: string, tabId: string | null) => void>(() => {});
  function setActiveSelection(projectId: string, tabId: string | null) {
    setActive((a) => {
      const prevTab = a.tabs[projectId] ?? null;
      if (prevTab === tabId) {
        logDebug('nav', `setActiveSelection(${projectId}, ${tabId ?? 'null'}) — already active, no-op`);
        return a;
      }
      logDebug('nav', `setActiveSelection: project ${projectId} tab ${prevTab ?? 'null'} → ${tabId ?? 'null'}`);
      return { ...a, tabs: { ...a.tabs, [projectId]: tabId } };
    });
  }

  function setActiveTab(projectId: string, tabId: string | null, tabList?: Tab[]) {
    const list = tabList ?? workspaceRef.current.projects[projectId]?.tabs ?? [];
    const tab = tabId ? list.find((t) => t.id === tabId) : undefined;
    setActiveSelection(projectId, tab ? tab.id : null);
  }

  function updateProjectTabs(projectId: string, nextTabs: Tab[]) {
    const current = workspaceRef.current.projects[projectId];
    saveProjectWorkspace(projectId, { tabs: nextTabs, batches: current?.batches ?? [], bookmarks: current?.bookmarks ?? [] });
  }

  function updateProjectBatches(projectId: string, nextBatches: Batch[]) {
    const current = workspaceRef.current.projects[projectId];
    saveProjectWorkspace(projectId, { tabs: current?.tabs ?? [], batches: nextBatches, bookmarks: current?.bookmarks ?? [] });
  }

  function updateProjectBookmarks(projectId: string, nextBookmarks: Bookmark[]) {
    const current = workspaceRef.current.projects[projectId];
    saveProjectWorkspace(projectId, { tabs: current?.tabs ?? [], batches: current?.batches ?? [], bookmarks: nextBookmarks });
  }

  function openFileTab(filePath: string) {
    if (!activeProjectId) {
      logDebug('tab', `openFileTab(${filePath}) ignored — no active project`);
      return;
    }
    const existing = tabs.find((t) => t.type === 'file' && t.path === filePath);
    if (existing) {
      logDebug('tab', `openFileTab: file ${filePath} already open (tab ${existing.id}), activating`);
      setActiveTab(activeProjectId, existing.id);
      return;
    }
    const tab: Tab = { id: randomId(), type: 'file', path: filePath };
    logDebug('tab', `openFileTab: new file tab ${tab.id} for ${filePath} in project ${activeProjectId}`);
    updateProjectTabs(activeProjectId, [...tabs, tab]);
    setActiveSelection(activeProjectId, tab.id);
  }

  // Returns the (existing or new) tab id so callers like JumpToComment can
  // target it.
  function openSessionTab(resumeId?: string, title?: string, opts: { wire?: boolean } = {}): string | undefined {
    if (!activeProjectId) {
      logDebug('tab', 'openSessionTab ignored — no active project');
      return;
    }
    // Resume of an already-open session: activate the existing tab instead of
    // duplicating. Two tabs on the same sessionId share one server-side entry
    // and just confuse the user (typing in one updates state in the other).
    if (resumeId) {
      const existing = tabs.find((t) => t.type === 'session' && t.resumeId === resumeId);
      if (existing) {
        logDebug('tab', `openSessionTab: session ${resumeId} already open (tab ${existing.id}), activating`);
        setActiveTab(activeProjectId, existing.id);
        return existing.id;
      }
      // OpenTab cross-kind dedupe (Claude Session invariant): already open
      // as an SDK tab → go there instead of starting a second process.
      const other = tabs.find((t) => t.type === 'claude-sdk' && t.resumeId === resumeId);
      if (other) {
        logDebug('tab', `openSessionTab: session ${resumeId} already open as claude-sdk (tab ${other.id}), activating`);
        setActiveTab(activeProjectId, other.id);
        return other.id;
      }
    }
    const d = new Date();
    const defaultTitle = `Chat ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const tab: Tab = { id: randomId(), type: 'session', resumeId, title: title || defaultTitle, ...(opts.wire ? { wire: true } : {}) };
    logDebug('tab', `openSessionTab: new session tab ${tab.id}${resumeId ? ` (resume ${resumeId})` : ' (fresh)'} in project ${activeProjectId}`);
    updateProjectTabs(activeProjectId, [...tabs, tab]);
    setActiveSelection(activeProjectId, tab.id);
    return tab.id;
  }

  // Model: web.SdkChatPanel / web.SdkSessionPicker — the Agent-SDK Claude
  // tab. Same dedupe-by-resumeId as openSessionTab; the two kinds are kept
  // apart (a session already open as `session` opens again as `claude-sdk`).
  function openSdkTab(resumeId?: string, title?: string, opts: { wire?: boolean; parentSessionId?: string; worktree?: string; initialPrompt?: string } = {}): string | undefined {
    if (!activeProjectId) {
      logDebug('tab', 'openSdkTab ignored — no active project');
      return;
    }
    if (resumeId) {
      const existing = tabs.find((t) => t.type === 'claude-sdk' && t.resumeId === resumeId);
      if (existing) {
        logDebug('tab', `openSdkTab: session ${resumeId} already open (tab ${existing.id}), activating`);
        setActiveTab(activeProjectId, existing.id);
        return existing.id;
      }
      // OpenTab cross-kind dedupe (Claude Session invariant): already open
      // as a classic Claude tab → go there instead of starting a second process.
      const other = tabs.find((t) => t.type === 'session' && t.resumeId === resumeId);
      if (other) {
        logDebug('tab', `openSdkTab: session ${resumeId} already open as session (tab ${other.id}), activating`);
        setActiveTab(activeProjectId, other.id);
        return other.id;
      }
    }
    const d = new Date();
    const defaultTitle = `SDK ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const tab: Tab = { id: randomId(), type: 'claude-sdk', resumeId, title: title || defaultTitle, ...(opts.wire ? { wire: true } : {}), ...(opts.parentSessionId && !resumeId ? { parentSessionId: opts.parentSessionId } : {}), ...(opts.worktree && !resumeId ? { worktree: opts.worktree } : {}), ...(opts.initialPrompt && !resumeId ? { initialPrompt: opts.initialPrompt } : {}) };
    logDebug('tab', `openSdkTab: new claude-sdk tab ${tab.id}${resumeId ? ` (resume ${resumeId})` : ' (fresh)'} in project ${activeProjectId}`);
    updateProjectTabs(activeProjectId, [...tabs, tab]);
    setActiveSelection(activeProjectId, tab.id);
    return tab.id;
  }

  // Model: web.RenameSdkSession — persistent name via the SDK (custom-title
  // record), reflected on the tab right away.
  async function renameSdkTab(tab: Tab) {
    if (tab.type !== 'claude-sdk' || !tab.resumeId || !activeProjectId) return;
    const next = window.prompt('Session name', tab.title ?? '');
    if (next == null) return;
    const title = next.trim();
    if (!title) return;
    try {
      await renameSdkSession(activeProjectId, tab.resumeId, title);
      const pid = activeProjectId;
      const live = workspaceRef.current.projects[pid]?.tabs ?? [];
      updateProjectTabs(pid, live.map((x) => (x.id === tab.id ? { ...x, title } : x)));
    } catch (e: any) {
      alert(`Rename failed: ${e?.message ?? e}`);
    }
  }

  // Resume (rule-078 / rule-378): a session whose process is still live in
  // some bridge opens as that bridge's tab kind so we attach instead of being
  // refused; otherwise the device's claudeBridge preference decides.
  function openResumedClaude(sessionId: string, title: string, live: 'cli' | 'sdk' | null | undefined) {
    const kind = live ?? localPrefs.claudeBridge;
    if (kind === 'cli') openSessionTab(sessionId, title);
    else openSdkTab(sessionId, title);
  }
  function liveBadge(live: 'cli' | 'sdk' | null | undefined): string | undefined {
    if (live === 'sdk') return '● live · SDK tab';
    if (live === 'cli') return '● live · classic tab';
    return undefined;
  }

  // Model: web.SessionPicker — resume list for the classic bridge.
  const resumeCliSessions = async () => {
    if (!activeProject) return;
    const list = await listResumableSessions(activeProject.id);
    if (list.length === 0) {
      alert('No resumable Claude sessions for this project');
      return;
    }
    const items: PickerItem[] = list.map((s) => ({
      id: s.uuid,
      primary: s.title || s.preview || s.uuid.slice(0, 8),
      secondary: s.uuid.slice(0, 8),
      timestamp: s.mtime,
      badge: liveBadge(s.live) ?? (s.wire ? `⚡ ${s.wire} wire` : undefined),
    }));
    setPicker({
      title: 'Resume Claude session',
      items,
      onPick: (uuid) => {
        const s = list.find((x) => x.uuid === uuid);
        if (s) openResumedClaude(s.uuid, s.title || s.preview.slice(0, 30) || s.uuid.slice(0, 8), s.live);
        setPicker(null);
      },
    });
  };

  // Model: web.SdkSessionPicker — resume list for the Agent SDK bridge.
  const resumeSdkSessions = async () => {
    if (!activeProject) return;
    const list = await listSdkSessions(activeProject.id);
    if (list.length === 0) {
      alert('No resumable Claude sessions for this project');
      return;
    }
    const items: PickerItem[] = list.map((s) => ({
      id: s.sessionId,
      primary: s.title || s.sessionId.slice(0, 8),
      secondary: s.sessionId.slice(0, 8),
      timestamp: s.lastModified,
      badge: liveBadge(s.liveIn),
    }));
    setPicker({
      title: 'Resume Claude session',
      items,
      onPick: (sid) => {
        const s = list.find((x) => x.sessionId === sid);
        if (s) openResumedClaude(s.sessionId, s.title || s.sessionId.slice(0, 8), s.liveIn);
        setPicker(null);
      },
    });
  };

  function openDevinTab(resumeId?: string, title?: string): string | undefined {
    if (!activeProjectId) {
      logDebug('tab', 'openDevinTab ignored — no active project');
      return;
    }
    if (resumeId) {
      const existing = tabs.find((t) => t.type === 'devin' && t.resumeId === resumeId);
      if (existing) {
        logDebug('tab', `openDevinTab: devin session ${resumeId} already open (tab ${existing.id}), activating`);
        setActiveTab(activeProjectId, existing.id);
        return existing.id;
      }
    }
    const d = new Date();
    const defaultTitle = `Devin ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const tab: Tab = { id: randomId(), type: 'devin', resumeId, title: title || defaultTitle };
    logDebug('tab', `openDevinTab: new devin tab ${tab.id}${resumeId ? ` (resume ${resumeId})` : ' (fresh)'} in project ${activeProjectId}`);
    updateProjectTabs(activeProjectId, [...tabs, tab]);
    setActiveSelection(activeProjectId, tab.id);
    return tab.id;
  }

  // Generic append + activate for registered tab kinds (TabRenderContext.openTab).
  function openTab(newTab: Tab) {
    if (!activeProjectId) {
      logDebug('tab', `openTab(${newTab.type}) ignored — no active project`);
      return;
    }
    // File tabs dedupe on path (same as the file tree) so a citation clicked
    // twice, or for a file already open, just activates the existing tab.
    if (newTab.type === 'file') {
      openFileTab(newTab.path);
      return;
    }
    // Editor tabs dedupe on path too, independently of file tabs (a file may
    // be open read-only and in the editor at once).
    // An existing session, asked for by a panel (a child session's card in
    // its parent's chat): the tab that already has it, or a new one.
    if (newTab.type === 'claude-sdk' && newTab.resumeId) {
      openSdkTab(newTab.resumeId, newTab.title);
      return;
    }
    // The same for a Devin session (a session chip in a prompt).
    if (newTab.type === 'devin' && newTab.resumeId) {
      openDevinTab(newTab.resumeId, newTab.title);
      return;
    }
    if (newTab.type === 'editor') {
      const existing = tabs.find((t) => t.type === 'editor' && t.path === newTab.path);
      if (existing) {
        logDebug('tab', `openTab: editor for ${newTab.path} already open (tab ${existing.id}), activating`);
        setActiveTab(activeProjectId, existing.id);
        return;
      }
    }
    // rule-071: panels ask for a `session` tab; the device's bridge
    // preference decides which Claude kind actually opens (initialPrompt /
    // wire carried over). Resumes keep their requested kind.
    const requested: Tab = newTab.type === 'session' && !newTab.resumeId && localPrefs.claudeBridge === 'sdk'
      ? { id: newTab.id, type: 'claude-sdk', title: newTab.title, initialPrompt: newTab.initialPrompt, wire: newTab.wire }
      : newTab;
    const tab: Tab = { ...requested };
    logDebug('tab', `openTab: new ${tab.type} tab ${tab.id} in project ${activeProjectId}`);
    updateProjectTabs(activeProjectId, [...tabs, tab]);
    setActiveSelection(activeProjectId, tab.id);
  }

  function openTabOfKind(kindId: string) {
    if (!activeProjectId || !activeProject) {
      logDebug('tab', `openTabOfKind(${kindId}) ignored — no active project`);
      return;
    }
    const kind = getTabKind(kindId);
    if (!kind?.createAction) {
      logDebug('tab', `openTabOfKind(${kindId}) ignored — kind not registered or missing createAction`);
      return;
    }
    if (kind.singleton) {
      const existing = tabs.find((t) => t.type === kindId);
      if (existing) {
        logDebug('tab', `openTabOfKind(${kindId}): singleton already open (tab ${existing.id}), activating`);
        setActiveTab(activeProjectId, existing.id);
        return;
      }
    }
    const created = kind.createAction.create({ project: { id: activeProject.id, path: activeProject.path } });
    const tab: Tab = { ...created };
    logDebug('tab', `openTabOfKind: new ${kindId} tab ${tab.id} in project ${activeProjectId}`);
    updateProjectTabs(activeProjectId, [...tabs, tab]);
    setActiveSelection(activeProjectId, tab.id);
  }

  // Model: web.ObserveTab. Open (or re-activate) the observation of a session
  // tab; one observe tab per source session per project.
  function observeTab(src: Tab) {
    if (!activeProjectId) return;
    if ((src.type !== 'session' && src.type !== 'claude-sdk' && src.type !== 'devin') || !src.resumeId) {
      logDebug('tab', `observeTab ignored — ${src.type} tab without resumeId`);
      return;
    }
    // A claude-sdk tab observes the same jsonl + wire directory as a classic
    // one, so its origin is recorded as `session` (rule-325): one observe
    // tab per Claude session whichever bridge drives it.
    const origin: TabRef = { type: src.type === 'claude-sdk' ? 'session' : src.type, key: src.resumeId };
    const existing = tabs.find((t) => t.type === 'observe' && sameTabRef(t.origin, origin));
    if (existing) {
      logDebug('tab', `observeTab: ${origin.type} ${origin.key} already observed (tab ${existing.id}), activating`);
      setActiveTab(activeProjectId, existing.id);
      return;
    }
    // The 👁 comes from tabIcon(); a glyph in the title would show twice.
    const title = src.title || src.resumeId.slice(0, 8);
    openTab({ id: randomId(), type: 'observe', origin, title });
  }

  // Model: web.NewChildSession — a fresh Claude (SDK) session filed under
  // `row` in the Sessions tree. A full session: its own process, prompt,
  // model. Always the SDK bridge: only it records the link.
  // `inWorktree`: the child gets its own git worktree and branch first
  // (model: Session.worktree), so its edits can't collide with the parent's.
  // 'compacted': the child starts as a compacted copy of the parent's whole
  // conversation instead of a summary of it.
  async function openChildSession(row: SessionRow, mode: 'plain' | 'worktree' | 'compacted' = 'plain') {
    const inWorktree = mode === 'worktree';
    if (!activeProjectId) return;
    if (row.projectId !== activeProjectId) {
      showAppToast('Switch to that session\'s project to open a child session');
      return;
    }
    const title = `Child of ${row.title}`.slice(0, 60);
    if (mode === 'compacted') {
      showAppToast('Compacting a copy of the parent session…');
      try {
        const child = await forkChildSession(activeProjectId, row.sessionId);
        openSdkTab(child.sessionId, child.title);
      } catch (e) {
        showAppToast(`Child session not created: ${(e as Error).message}`);
      }
      return;
    }
    if (!inWorktree) { openSdkTab(undefined, title, { parentSessionId: row.sessionId }); return; }
    try {
      const wt = await createWorktree(activeProjectId, title);
      openSdkTab(undefined, title, { parentSessionId: row.sessionId, worktree: wt.name });
      showAppToast(`Worktree ${wt.path} on branch ${wt.branch}`);
    } catch (e) {
      showAppToast(`Worktree not created: ${(e as Error).message}`);
    }
  }

  // Model: web.SessionList tree → web.SubagentPanel. Open (or re-activate)
  // the read-only view of one subagent; one tab per subagent per project.
  // Model: SideChat → Session.children — carry a side chat on as a child
  // session of the one it was about: the child gets the parent's summary (as
  // any child the user opens) and, as its first message, the side chat.
  function continueSideChatAsChild(sessionId: string, label: string, conversation: string) {
    const prompt = `Below is a side conversation (/btw) I had about the parent session "${label}", in a read-only copy of it.\n\n${conversation}\n\nRead it, then tell me in a few lines what you would do next. Do not change anything until I say so.`;
    openSdkTab(undefined, `btw → ${label}`.slice(0, 60), { parentSessionId: sessionId, initialPrompt: prompt });
    setDrawerOpen(false);
    setReviewDrawerOpen(false);
  }

  function openSubagentTab(row: SessionRow, s: SubagentInfo) {
    if (!activeProjectId) return;
    if (row.projectId !== activeProjectId) {
      showAppToast('Switch to that session\'s project to open its subagents');
      return;
    }
    const existing = tabs.find((t) => t.type === 'subagent' && t.sessionId === row.sessionId && t.agentId === s.agentId);
    if (existing) { setActiveTab(activeProjectId, existing.id); return; }
    openTab({ id: randomId(), type: 'subagent', sessionId: row.sessionId, agentId: s.agentId, title: s.description });
  }

  function activateTab(id: string) {
    if (!activeProjectId) return;
    setActiveTab(activeProjectId, id);
  }

  // Model: web.CloseTab. `remember`: closed by the user, so "Reopen Closed
  // Tab" can bring it back; not for a session that was deleted or archived.
  function closeTab(id: string, remember = true) {
    closeTabs([id], undefined, remember);
  }

  // Several at once is one write. A tab whose panel vetoes (unsaved edits)
  // stays open, the others still close. `fallbackId`: the tab to go to when
  // the active one is among those closed.
  function closeTabs(ids: readonly string[], fallbackId?: string, remember = true) {
    if (!activeProjectId) return;
    const before = workspaceRef.current.projects[activeProjectId]?.tabs ?? [];
    const gone = new Set<string>();
    for (const id of ids) {
      if (!before.some((t) => t.id === id)) {
        logDebug('tab', `closeTab(${id}) ignored — tab not found`);
        continue;
      }
      const guard = closeGuardRef.current.get(id);
      if (guard && !guard()) {
        logDebug('tab', `closeTab(${id}) vetoed by the panel's close guard`);
        continue;
      }
      closeGuardRef.current.delete(id);
      gone.add(id);
    }
    if (gone.size === 0) return;
    const nextTabs = before.filter((t) => !gone.has(t.id));
    logDebug('tab', `closeTab: closed ${[...gone].join(', ')} in project ${activeProjectId} (${before.length} → ${nextTabs.length})`);
    if (remember) setClosedTabs((prev) => rememberClosed(prev, activeProjectId, before, gone));
    updateProjectTabs(activeProjectId, nextTabs);
    // Release the mounted-panel slot so it can be re-mounted fresh if the
    // tab comes back with the same id (Reopen Closed Tab).
    setVisitedTabs((prev) => {
      const next = new Set(prev);
      for (const id of gone) next.delete(id);
      return next;
    });
    if (activeTabId && gone.has(activeTabId)) {
      // Fall back to the neighbour that slides into the closed tab's place.
      const idx = before.findIndex((t) => t.id === activeTabId);
      const neighbour = before.slice(idx).find((t) => !gone.has(t.id)) ?? before.slice(0, idx).reverse().find((t) => !gone.has(t.id));
      const fallback = (fallbackId && !gone.has(fallbackId) ? fallbackId : neighbour?.id) ?? null;
      logDebug('tab', `closed tab was active → fallback to ${fallback ?? 'null'}`);
      setActiveSelection(activeProjectId, fallback);
    }
  }

  // ---- Tab menu (model: web.TabContextMenu) ----

  function reloadTab(tab: Tab) {
    if (activeProjectId && tab.type === 'claude-sdk' && tab.resumeId) forgetPanel(activeProjectId, tab.resumeId);
    setRefreshKey((r) => ({ ...r, [tab.id]: (r[tab.id] ?? 0) + 1 }));
  }

  // A Claude (SDK) session: its conversation so far becomes a new session of
  // its own. A file: a second tab on it.
  async function duplicateTab(tab: Tab) {
    const pid = activeProjectId;
    if (!pid || duplicateBlocked(tab)) return;
    let copy: Tab;
    if (tab.type === 'claude-sdk') {
      try {
        const made = await duplicateSdkSession(pid, tab.resumeId!);
        copy = { id: randomId(), type: 'claude-sdk', resumeId: made.sessionId, title: made.title, ...(tab.wire ? { wire: true } : {}) };
      } catch (e) {
        showAppToast(`Session not duplicated: ${(e as Error).message}`);
        return;
      }
    } else if (tab.type === 'file') {
      copy = { id: randomId(), type: 'file', path: tab.path };
    } else return;
    logDebug('tab', `duplicateTab: ${tab.id} → ${copy.id} in project ${pid}`);
    updateProjectTabs(pid, insertAfter(workspaceRef.current.projects[pid]?.tabs ?? [], tab.id, copy));
    setActiveSelection(pid, copy.id);
  }

  function reopenClosedTab() {
    if (!activeProjectId) return;
    const r = reopenClosed(closedTabs, activeProjectId, workspaceRef.current.projects[activeProjectId]?.tabs ?? []);
    if (!r) return;
    setClosedTabs(r.stack);
    updateProjectTabs(activeProjectId, r.tabs);
    setActiveSelection(activeProjectId, r.activate);
  }

  // ---- Review (model: entity Batch / Comment; package Review) ----
  // All mutations go through lib/review on the freshest batches[] (not this
  // render's closure) so back-to-back changes compose.

  function latestBatches(): Batch[] {
    return activeProjectId ? workspaceRef.current.projects[activeProjectId]?.batches ?? [] : [];
  }

  function applyBatches(label: string, fn: (batches: Batch[]) => Batch[]) {
    if (!activeProjectId) return;
    const before = latestBatches();
    const next = fn(before);
    if (next === before) return;
    logDebug('review', label);
    updateProjectBatches(activeProjectId, next);
  }

  const currentBatch = review.resolveCurrentBatch(batches, activeProjectId ? currentBatches[activeProjectId] : null);

  function setCurrentBatch(batchId: string) {
    if (!activeProjectId) return;
    setCurrentBatches((m) => ({ ...m, [activeProjectId]: batchId }));
  }

  // The batch new comments go to, creating "Batch N" when no draft exists.
  function withCurrentBatch(batches: Batch[]): { batches: Batch[]; batch: Batch } {
    const existing = review.resolveCurrentBatch(batches, activeProjectId ? currentBatches[activeProjectId] : null);
    if (existing) return { batches, batch: existing };
    const batch = review.newBatch(batches, randomId(), Date.now());
    setCurrentBatch(batch.id);
    return { batches: [...batches, batch], batch };
  }

  function createBatch() {
    applyBatches('createBatch', (bs) => {
      const batch = review.newBatch(bs, randomId(), Date.now());
      setCurrentBatch(batch.id);
      return [...bs, batch];
    });
  }

  function renameBatch(id: string, name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    applyBatches(`renameBatch: ${id}`, (bs) => (
      bs.some((b) => b.id === id && b.name !== trimmed) ? bs.map((b) => (b.id === id ? { ...b, name: trimmed } : b)) : bs
    ));
  }

  function deleteBatch(id: string) {
    const batch = latestBatches().find((b) => b.id === id);
    if (!batch) return;
    if (batch.status === 'draft' && batch.comments.length > 0) {
      const n = batch.comments.length;
      if (!confirm(`Delete "${batch.name}" and its ${n} comment${n === 1 ? '' : 's'}?`)) return;
    }
    applyBatches(`deleteBatch: ${id}`, (bs) => bs.filter((b) => b.id !== id));
  }

  // "+ Comment" under a batch in the panel (model: web.AddComment).
  function addPlainComment(batchId: string, text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    const origin = tabRef(activeTab);
    const comment: Comment = { id: randomId(), text: trimmed, createdAt: Date.now(), ...(origin ? { tab: origin } : {}) };
    applyBatches(`addComment: ${comment.id} → batch ${batchId}`, (bs) => review.addComment(bs, batchId, comment));
  }

  // From a session panel: a text selection (model: web.CommentOnSelection).
  // Returns a status for the panel to toast.
  function addSessionComment(tab: Tab, c: NewComment): string | null {
    if (!activeProjectId) return null;
    const trimmed = c.text.trim();
    if (!trimmed) return null;
    const origin = tabRef(tab);
    const comment: Comment = {
      id: randomId(),
      text: trimmed,
      createdAt: Date.now(),
      ...(c.quote ? { quote: review.clampQuote(c.quote) } : {}),
      ...(origin ? { tab: origin } : {}),
      // An anchor is only meaningful together with the session it lives in.
      ...(origin && c.anchor ? { anchor: c.anchor } : {}),
    };
    const { batches: withBatch, batch } = withCurrentBatch(latestBatches());
    logDebug('review', `comment ${comment.id} → batch ${batch.id} (${comment.anchor ?? 'no anchor'}${comment.quote ? `, quote ${comment.quote.length} chars` : ''})`);
    updateProjectBatches(activeProjectId, review.addComment(withBatch, batch.id, comment));
    // A collapsed panel would hide the new row — open it so the user sees
    // where the comment went (model: web.ToggleReviewPanel).
    showReview();
    return `Added to ${batch.name}`;
  }

  function editComment(id: string, text: string) {
    applyBatches(`editComment: ${id}`, (bs) => review.editComment(bs, id, text));
  }

  function deleteComment(id: string) {
    applyBatches(`deleteComment: ${id}`, (bs) => review.deleteComment(bs, id));
  }

  // Reorder within a batch or move to another draft (model:
  // web.ReorderComments / web.MoveComment).
  function placeComment(id: string, batchId: string, index?: number) {
    applyBatches(`placeComment: ${id} → batch ${batchId}${index == null ? '' : ` @${index}`}`, (bs) => review.placeComment(bs, id, batchId, index));
  }

  function moveCommentToNewBatch(id: string) {
    applyBatches(`moveCommentToNewBatch: ${id}`, (bs) => {
      const batch = review.newBatch(bs, randomId(), Date.now());
      const next = review.placeComment([...bs, batch], id, batch.id);
      if (next.length === bs.length + 1 && next[next.length - 1].comments.length === 0) return bs;
      setCurrentBatch(batch.id);
      return next;
    });
  }

  // Model: web.ViewQuoteComments — a painted quote was clicked in a session:
  // make sure the panel is showing, then have it scroll to / flash the row.
  const [focusedComment, setFocusedComment] = useState<{ id: string; seq: number } | null>(null);
  function focusComment(commentId: string) {
    showReview();
    setDrawerOpen(false);
    setReviewDrawerOpen(true);
    setFocusedComment((prev) => ({ id: commentId, seq: (prev?.seq ?? 0) + 1 }));
  }

  function reopenBatch(id: string) {
    applyBatches(`reopenBatch: ${id}`, (bs) => review.reopenBatch(bs, id));
  }

  // Reported by a session panel once a prompt carrying this Batch really
  // went out (model: web.InsertBatchPrompt).
  function markBatchSent(batchId: string) {
    applyBatches(`markBatchSent: ${batchId}`, (bs) => review.markBatchSent(bs, batchId, Date.now()));
  }

  // ---- Bookmarks (model: entity Bookmark; web.BookmarkMessage / RemoveBookmark) ----

  function latestBookmarks(): Bookmark[] {
    return activeProjectId ? workspaceRef.current.projects[activeProjectId]?.bookmarks ?? [] : [];
  }

  // ☆ clicked on a message in a session panel: one Bookmark per (session,
  // anchor) — add it, or remove the existing one. Returns a toast for the panel.
  function toggleSessionBookmark(tab: Tab, b: NewBookmark): string | null {
    if (!activeProjectId) return null;
    const origin = tabRef(tab);
    if (!origin || !b.anchor) return null;
    const { bookmarks: next, added } = review.toggleBookmark(latestBookmarks(), {
      id: randomId(),
      label: b.label,
      tab: origin,
      anchor: b.anchor,
      createdAt: Date.now(),
    });
    logDebug('review', `${added ? 'bookmark' : 'unbookmark'} ${b.anchor} in ${origin.type} ${origin.key}`);
    updateProjectBookmarks(activeProjectId, next);
    // Same as a new comment: a collapsed panel would hide the new row.
    if (added) showReview();
    return added ? 'Bookmarked' : 'Bookmark removed';
  }

  function removeBookmark(id: string) {
    if (!activeProjectId) return;
    const before = latestBookmarks();
    const next = review.removeBookmark(before, id);
    if (next === before) return;
    logDebug('review', `removeBookmark: ${id}`);
    updateProjectBookmarks(activeProjectId, next);
  }

  // Bookmarked anchors per session tab (model: web.BookmarkMessage) so the
  // panels can render ★ on those messages.
  const bookmarkedAnchorsByTab = useMemo(() => {
    const map = new Map<string, ReadonlySet<string>>();
    for (const t of tabs) {
      if (t.type !== 'session' && t.type !== 'claude-sdk' && t.type !== 'devin') continue;
      const ref = tabRef(t);
      const set = ref ? review.bookmarkedAnchorsFor(bookmarks, ref) : null;
      if (set && set.size) map.set(t.id, set);
    }
    return map;
  }, [tabs, bookmarks]);

  // Anchored comments per tab (model: web.HighlightQuotes) so panels can
  // outline those messages and paint the quotes. Recomputed only when
  // batches / tabs change.
  const commentMarksByTab = useMemo(() => {
    const map = new Map<string, review.CommentMark[]>();
    for (const t of tabs) {
      if (t.type !== 'session' && t.type !== 'claude-sdk' && t.type !== 'devin') continue;
      const ref = tabRef(t);
      const marks = ref ? review.commentMarksFor(batches, ref) : [];
      if (marks.length) map.set(t.id, marks);
    }
    return map;
  }, [tabs, batches]);
  const draftComments = useMemo(() => review.draftCommentCount(batches), [batches]);

  // Activate the tab a TabRef points at, re-opening it if it was closed.
  // Returns the tab id (model: web.JumpToComment / web.SendBatch → OpenTab).
  function openTabRef(ref: TabRef, title: string): string | undefined {
    if (!activeProjectId) return undefined;
    const existing = tabs.find((t) => sameTabRef(tabRef(t), ref));
    if (existing) {
      setActiveTab(activeProjectId, existing.id);
      return existing.id;
    }
    // rule-405: a Claude session ref opens as whichever kind the device
    // prefers (both openers dedupe across kinds first).
    if (ref.type === 'session' || ref.type === 'claude-sdk') return localPrefs.claudeBridge === 'sdk' ? openSdkTab(ref.key, title) : openSessionTab(ref.key, title);
    if (ref.type === 'devin') return openDevinTab(ref.key, title);
    // Non-session tabs have no panel API to follow up with; no id needed.
    if (ref.type === 'file') openFileTab(ref.key);
    else openTabOfKind(ref.type);
    return undefined;
  }

  // Model: web.SessionAlerts — a clicked card: go to that session, in
  // whichever project it lives. Another project is switched to first; the
  // tab is opened once that project's tabs are the ones on screen.
  const pendingAlertOpenRef = useRef<{ projectId: string; ref: TabRef; title: string; live?: 'cli' | 'sdk' | null } | null>(null);
  // Go to a session in the project on screen: its tab if there is one, else
  // a new tab. A Claude session whose process is live in one bridge must open
  // as that bridge's tab kind (rule-378), hence `live`.
  function openSessionHere(ref: TabRef, title: string, live?: 'cli' | 'sdk' | null) {
    const existing = tabs.find((t) => sameTabRef(tabRef(t), ref));
    if (existing || ref.type === 'devin' || !live) { openTabRef(ref, title); return; }
    openResumedClaude(ref.key, title, live);
  }
  // Model: web.SessionList — the row of the session on screen is still marked
  // unread: its notification is older than the inbox page loaded here.
  function sessionSeen(row: SessionRow) {
    const e: SessionEvent = { id: '', kind: 'done', tabType: row.kind === 'devin' ? 'devin' : 'claude-sdk', projectId: row.projectId, sessionId: row.sessionId, title: null, at: 0 };
    if (isViewing(e, viewStateRef.current())) markInboxSessionsRead([e]);
  }
  // Model: web.SessionList — a clicked row; like a clicked alert card, it may
  // live in another project.
  function openSessionRow(row: SessionRow) {
    setAlerts((prev) => prev.filter((a) => alertKey(a) !== sessionRowKey(row)));
    const ref: TabRef = { type: row.kind === 'devin' ? 'devin' : 'session', key: row.sessionId };
    const live = row.live === 'cli' || row.live === 'sdk' ? row.live : null;
    if (row.projectId !== activeProjectId) {
      pendingAlertOpenRef.current = { projectId: row.projectId, ref, title: row.title, live };
      // Already open there: bring it to the front with the project, so the tab
      // that was in front is not loaded on the way.
      const there = workspaceRef.current.projects[row.projectId]?.tabs.find((t) => showsSession(t, row));
      if (there) setActiveTab(row.projectId, there.id);
      setActiveProject(row.projectId);
      return;
    }
    openSessionHere(ref, row.title, live);
  }
  const showsSession = (t: Tab, row: SessionRow) =>
    isSessionTab(t) && t.resumeId === row.sessionId && (t.type === 'devin') === (row.kind === 'devin');
  // Renamed in the list: open tabs showing it follow, in whichever project.
  function retitleSessionTabs(row: SessionRow, title: string) {
    const pw = workspaceRef.current.projects[row.projectId];
    if (!pw?.tabs.some((t) => showsSession(t, row))) return;
    updateProjectTabs(row.projectId, pw.tabs.map((t) => (showsSession(t, row) ? { ...t, title } : t)));
  }
  // …and "Reopen Closed Tab" must not bring such a session back.
  function forgetClosed(rows: readonly SessionRow[]) {
    setClosedTabs((prev) => prev.filter((c) => !rows.some((r) => r.projectId === c.projectId && showsSession(c.tab, r))));
  }
  // Deleted or archived in the list: its tabs go with it. (Archiving puts
  // a session away; a tab left open would keep it in front of the user.)
  function closeSessionTabs(row: SessionRow) {
    forgetClosed([row]);
    const pw = workspaceRef.current.projects[row.projectId];
    const gone = pw?.tabs.filter((t) => showsSession(t, row)) ?? [];
    if (gone.length === 0) return;
    if (row.projectId === activeProjectId) { closeTabs(gone.map((t) => t.id), undefined, false); return; }
    updateProjectTabs(row.projectId, pw!.tabs.filter((t) => !showsSession(t, row)));
  }
  // Several at once (model: web.SessionList "select"): one write per project —
  // closing them one by one would each start from the same list of tabs.
  function closeManySessionTabs(rows: readonly SessionRow[]) {
    forgetClosed(rows);
    for (const projectId of new Set(rows.map((r) => r.projectId))) {
      const mine = rows.filter((r) => r.projectId === projectId);
      const before = workspaceRef.current.projects[projectId]?.tabs ?? [];
      const gone = before.filter((t) => mine.some((r) => showsSession(t, r)));
      if (gone.length === 0) continue;
      const ids = new Set(gone.map((t) => t.id));
      const nextTabs = before.filter((t) => !ids.has(t.id));
      for (const id of ids) closeGuardRef.current.delete(id);
      updateProjectTabs(projectId, nextTabs);
      if (projectId !== activeProjectId) continue;
      setVisitedTabs((prev) => { const next = new Set(prev); for (const id of ids) next.delete(id); return next; });
      if (activeTabId && ids.has(activeTabId)) {
        // The nearest tab that is left, as closing one tab does.
        const idx = before.findIndex((t) => t.id === activeTabId);
        const after = before.slice(idx).find((t) => !ids.has(t.id)) ?? [...before.slice(0, idx)].reverse().find((t) => !ids.has(t.id));
        setActiveSelection(projectId, after?.id ?? null);
      }
    }
  }
  // Moved out of No Project in the list: its tabs, bookmarks and reviews go
  // along, and it is shown where it is now.
  function sessionMoved(row: SessionRow, sessionIds: string[], to: string) {
    const all = workspaceRef.current.projects;
    const next = moveWorkspace(all[row.projectId], all[to], sessionIds);
    setClosedTabs((prev) => prev.filter((c) => c.projectId !== row.projectId || !sessionIds.some((id) => showsSession(c.tab, { ...row, sessionId: id }))));
    saveProjectWorkspace(row.projectId, next.from);
    saveProjectWorkspace(to, next.to);
    const was = active.tabs[row.projectId];
    if (was && !next.from.tabs.some((t) => t.id === was)) setActiveSelection(row.projectId, next.from.tabs[0]?.id ?? null);
    const tab = next.to.tabs.find((t) => showsSession(t, row));
    if (tab) { setActiveSelection(to, tab.id); setActiveProject(to); }
    else openSessionRow({ ...row, projectId: to, live: null });
  }
  // Model: web.MoveSessionBar — picked above the input of the session itself.
  async function moveOpenSession(s: MovableSession, to: { id: string; name: string }) {
    const row: SessionRow = { kind: 'claude', sessionId: s.sessionId, projectId: NO_PROJECT_ID, title: s.title, updatedAt: Date.now(), live: null, state: null, archived: false };
    setMovingSession(s.sessionId);
    try {
      sessionMoved(row, await moveSessionTo(row, to.id), to.id);
      showAppToast(`Moved to ${to.name}`);
    } catch (e) {
      showAppToast(`Move failed: ${(e as Error).message}`);
    } finally {
      setMovingSession(null);
    }
  }
  function openSessionAlert(e: SessionEvent) {
    setAlerts((prev) => prev.filter((a) => alertKey(a) !== alertKey(e)));
    if (!projects.some((p) => p.id === e.projectId)) {
      showAppToast('That project is no longer in the list');
      return;
    }
    const title = describeAlert(e).title;
    const ref: TabRef | null = e.sessionId ? { type: e.tabType === 'devin' ? 'devin' : 'session', key: e.sessionId } : null;
    if (e.projectId !== activeProjectId) {
      pendingAlertOpenRef.current = ref ? { projectId: e.projectId, ref, title } : null;
      setActiveProject(e.projectId);
      return;
    }
    if (ref) openTabRef(ref, title);
  }
  openSessionAlertRef.current = openSessionAlert;
  // Model: web.Inbox — a clicked row: mark it read and go to its session. On
  // a phone the column and the drawer close so the session is what you see.
  function openInboxItem(item: InboxItem) {
    markInboxRead([item.id]);
    if (window.matchMedia('(max-width: 768px)').matches) { setInboxOpen(false); setDrawerOpen(false); }
    openSessionAlert(item);
  }
  useEffect(() => {
    const p = pendingAlertOpenRef.current;
    if (!p || p.projectId !== activeProjectId) return;
    pendingAlertOpenRef.current = null;
    openSessionHere(p.ref, p.title, p.live);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);

  // Model: web.RevealMessage via OpenTab — the one path behind JumpToComment,
  // JumpToBookmark and ObserveTab: bring back the tab `ref` points at (title
  // used if it has to be re-opened), then ask its panel to scroll to `anchor`.
  // Panel already mounted → reveal now (it waits internally until the tab is
  // actually displayed). Otherwise registerPanelApi fires it on mount.
  function revealAt(ref: TabRef, anchor: string, title: string, channel: string, what: string) {
    const tabId = openTabRef(ref, title);
    logDebug(channel, `${what} → tab ${tabId ?? '(none)'} anchor ${anchor}`);
    if (!tabId) return;
    pendingRevealRef.current = { tabId, anchor };
    fireReveal(tabId, anchor);
  }

  // Clicking a comment row: bring back the tab it was written in, then (if
  // it has an anchor) scroll to the message.
  function jumpToComment(comment: Comment) {
    if (!comment.tab) return;
    setReviewDrawerOpen(false);
    const title = comment.text.slice(0, 30);
    if (!comment.anchor) {
      openTabRef(comment.tab, title);
      logDebug('review', `jumpToComment: ${comment.id} (no anchor)`);
      return;
    }
    revealAt(comment.tab, comment.anchor, title, 'review', `jumpToComment: ${comment.id}`);
  }

  // Model: web.JumpToBookmark — a bookmark row in the Review panel.
  function jumpToBookmark(b: Bookmark) {
    setReviewDrawerOpen(false);
    revealAt(b.tab, b.anchor, b.label.slice(0, 30), 'review', `jumpToBookmark: ${b.id}`);
  }

  // Model: web.ObserveTab → web.RevealMessage, from an observation card.
  function revealInSession(origin: TabRef, anchor: string) {
    revealAt(origin, anchor, origin.key.slice(0, 8), 'observe', `reveal in ${origin.type} ${origin.key}`);
  }

  // Model: web.MessageActions "Copy link" — /#msg=<project>/<session>/<anchor>:
  // open that session (switching project first if need be) at the message.
  const pendingMsgLinkRef = useRef<MessageLink | null>(null);
  function openMessageLink(l: MessageLink) {
    if (!projects.some((p) => p.id === l.projectId)) { showAppToast('That project is not in your list'); return; }
    if (l.projectId !== activeProjectId) {
      pendingMsgLinkRef.current = l;
      setActiveProject(l.projectId);
      return;
    }
    revealAt({ type: 'session', key: l.sessionId }, l.anchor, l.sessionId.slice(0, 8), 'link', `message link ${l.sessionId} ${l.anchor}`);
  }
  const openMessageLinkRef = useRef(openMessageLink);
  openMessageLinkRef.current = openMessageLink;
  useEffect(() => {
    const l = pendingMsgLinkRef.current;
    if (!l || l.projectId !== activeProjectId) return;
    pendingMsgLinkRef.current = null;
    openMessageLinkRef.current(l);
  }, [activeProjectId]);
  useEffect(() => {
    if (!loaded) return;
    const take = (l: MessageLink | null) => {
      if (!l) return;
      history.replaceState(null, '', window.location.pathname + window.location.search);
      openMessageLinkRef.current(l);
    };
    take(initialMessageLink);
    initialMessageLink = null;
    const onHash = () => take(messageLinkFromHash(window.location.hash));
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [loaded]);

  // Model: web.AddToChat from the file viewer — append the composed quote to
  // the input of the session the user was last in (else the newest session
  // tab), staying on the file so more passages can follow. A session that was
  // never shown since load has no panel yet: mount it hidden and let
  // registerPanelApi deliver, piling up quotes added in the meantime.
  // quiet: no toast (a card already announced is only being updated).
  // Returns whether there was a session to add it to.
  function addQuoteToChat(quote: ChatQuote, opts?: { quiet?: boolean }): boolean {
    if (!activeProjectId) return false;
    const lastId = lastSessionTabRef.current.get(activeProjectId);
    const target = tabs.find((t) => t.id === lastId && isSessionTab(t)) ?? [...tabs].reverse().find(isSessionTab);
    if (!target) {
      showAppToast('Open a chat session first — nowhere to add this');
      return false;
    }
    const targetId = target.id;
    const api = panelApiRef.current.get(targetId);
    if (api) {
      logDebug('review', `add quote card to tab ${targetId} (${quote.quote.length} chars)`);
      api.addQuotes([quote]);
    } else {
      const pending = pendingQuotesRef.current;
      pendingQuotesRef.current = pending && pending.tabId === targetId
        ? { tabId: targetId, quotes: [...pending.quotes, quote] }
        : { tabId: targetId, quotes: [quote] };
      setVisitedTabs((prev) => (prev.has(targetId) ? prev : new Set(prev).add(targetId)));
    }
    if (!opts?.quiet) showAppToast(`Added to chat: ${('title' in target && target.title) || tabTitle(target)}`);
    return true;
  }

  // Model: web.History "Use again" — an old prompt into the input of the
  // session in front, else the one the user was last in, else a new one.
  // Not sent.
  function reusePrompt(text: string) {
    const lastId = activeProjectId ? lastSessionTabRef.current.get(activeProjectId) : undefined;
    const target = (activeTab && isSessionTab(activeTab) ? activeTab : undefined) ?? tabs.find((t) => t.id === lastId && isSessionTab(t));
    if (target && target.id !== activeTabId) activateTab(target.id);
    const tabId = target?.id ?? newSession();
    if (!tabId) return;
    setHistoryStart(null);
    setReviewDrawerOpen(false);
    pendingInsertRef.current = { tabId, text };
    fireInsert(tabId, text);
    showAppToast('In the input: edit it and press Send');
  }

  // Model: web.SendBatch — fill the batch's prompt into the target session's
  // input box. The Batch only turns `sent` when the user really sends it.
  function sendBatch(id: string) {
    const batch = latestBatches().find((b) => b.id === id);
    if (!batch || batch.comments.length === 0 || !activeProjectId) return;
    const target = review.batchTargetSession(batch);
    let tabId: string | undefined;
    if (target) tabId = openTabRef(target, batch.name);
    else if (activeTab && isSessionTab(activeTab)) tabId = activeTab.id;
    if (!tabId) {
      showAppToast('Open the session tab you want to send this batch to');
      return;
    }
    setReviewDrawerOpen(false);
    const text = review.composeBatchPrompt(batch);
    logDebug('review', `sendBatch: ${id} (${batch.comments.length} comments) → tab ${tabId}`);
    pendingInsertRef.current = { tabId, text, batchId: id };
    fireInsert(tabId, text, id);
    showAppToast('Batch filled into the input — review and press Send');
  }

  async function handleAddProject(paths: string[], name?: string) {
    try {
      const p = await addProject({ paths, name });
      logDebug('nav', `added project ${p.id} (${paths.join(', ')})`);
      await adoptProject(p);
    } catch (e: any) {
      logDebug('nav', `addProject failed: ${e.message}`);
      alert(`Failed: ${e.message}`);
    }
  }

  // A project the server just added (from folders or from GitHub): list it
  // and make it the active one.
  async function adoptProject(p: Project) {
    const ps = await listProjects();
    setProjects(ps);
    // In-memory only: server creates the workspace slot on the first
    // per-project PUT (when a tab is actually opened). No need to PUT an
    // empty slot up-front.
    setWorkspace((ws) => {
      if (ws.projects[p.id]) return ws;
      return { ...ws, projects: { ...ws.projects, [p.id]: { tabs: [], batches: [], bookmarks: [] } } };
    });
    // Added from a session's project list: that session goes to it.
    const moving = addingForRef.current;
    addingForRef.current = null;
    if (moving) {
      setProjectManagerOpen(false);
      if ('sessionId' in moving) void moveOpenSession(moving, p);
      else startSession(p.id, moving.kind, moving);
      return;
    }
    setActive((a) => {
      logDebug('nav', `new project auto-active: ${a.projectId ?? 'null'} → ${p.id}`);
      return { ...a, projectId: p.id };
    });
  }

  // Model: web.ProjectFolders — PATCH the extra folders, then re-list.
  async function handleSetProjectFolders(id: string, extraPaths: string[]) {
    try {
      await updateProject(id, { extraPaths });
      setProjects(await listProjects());
    } catch (e: any) {
      logDebug('nav', `setProjectFolders failed: ${e.message}`);
      alert(`Failed: ${e.message}`);
    }
  }

  // Model: web.ArchiveProject — PATCH then re-list; reconcile (keyed on the
  // archived flag via projectIdsSig) moves the active pointer off an archived
  // project. Workspace data is untouched.
  async function handleArchiveProject(id: string, archived: boolean) {
    try {
      await updateProject(id, { archived });
      logDebug('nav', `${archived ? 'archived' : 'unarchived'} project ${id}`);
      setProjects(await listProjects());
    } catch (e: any) {
      logDebug('nav', `archiveProject failed: ${e.message}`);
      alert(`Failed: ${e.message}`);
    }
  }

  // Model: web.ReorderProjects — PUT the full order, then re-list.
  async function handleReorderProjects(ids: string[]) {
    try {
      await reorderProjects(ids);
      logDebug('nav', `reordered projects: ${ids.join(',')}`);
      setProjects(await listProjects());
    } catch (e: any) {
      logDebug('nav', `reorderProjects failed: ${e.message}`);
      alert(`Failed: ${e.message}`);
    }
  }

  async function handleDeleteProject(id: string) {
    if (!confirm('Remove this project from the list? (files are not touched)')) return;
    await deleteProject(id);
    logDebug('nav', `deleted project ${id}`);
    const ps = await listProjects();
    setProjects(ps);
    // Server-side deleteProject already removed the workspace slot for us
    // (see store.ts deleteProject). Just mirror in memory + drop any pending
    // per-project save timer for the deleted project.
    const pending = projectSaveTimers.current.get(id);
    if (pending) window.clearTimeout(pending);
    projectSaveTimers.current.delete(id);
    projectSavePayloads.current.delete(id);
    setWorkspace((ws) => {
      if (!ws.projects[id]) return ws;
      const nextProjects = { ...ws.projects };
      delete nextProjects[id];
      return { ...ws, projects: nextProjects };
    });
    setActive((a) => {
      const nextTabs = { ...a.tabs };
      delete nextTabs[id];
      const nextProject = a.projectId === id ? fallbackProjectId(ps) : a.projectId;
      if (a.projectId === id) {
        logDebug('nav', `deleted project was active → fallback to ${nextProject ?? 'null'}`);
      }
      return { projectId: nextProject, tabs: nextTabs };
    });
  }

  if (!authState) return <div className="loading">Loading…</div>;
  if (authState.required && !authState.authenticated) {
    return <Login onSuccess={() => window.location.reload()} />;
  }
  if (!loaded) return <div className="loading">Loading…</div>;

  // Model: web.ReviewPanel — the whole Review feature is opt-in (settings.review).
  const reviewOn = settings.review ?? false;

  // Model: web.CommandPalette — what Option+J / Option+K cycle through, and
  // the palette's actions.
  setActiveSelectionRef.current = setActiveSelection;
  tabCycleRef.current = { pid: activeProjectId, ids: tabs.map((t) => t.id), active: activeTabId };
  // Model: server.NoProject — no files to browse: the sidebar is the sessions.
  const inNoProject = activeProjectId === NO_PROJECT_ID;
  const shownView: SidebarView = inNoProject ? 'sessions' : sidebarView;
  const paletteActions: PaletteAction[] = [
    ...(activeProject && localPrefs.enableClaude
      ? [...(inNoProject ? [] : [{ id: 'new-claude-here', title: `New Claude session in ${activeProject.name}`, run: () => newSession(activeProject.id, 'claude') }]),
        { id: 'new-claude', title: 'New Claude session', detail: 'in no project', run: () => newSession(NO_PROJECT_ID, 'claude') }]
      : []),
    ...(activeProject && localPrefs.enableDevin
      ? [...(inNoProject ? [] : [{ id: 'new-devin-here', title: `New Devin session in ${activeProject.name}`, run: () => newSession(activeProject.id, 'devin') }]),
        { id: 'new-devin', title: 'New Devin session', detail: 'in no project', run: () => newSession(NO_PROJECT_ID, 'devin') }]
      : []),
    { id: 'history', title: 'Search history', detail: 'What you and Claude said, in every session', run: () => setHistoryStart({}) },
    ...(follow?.sessionId ? [{ id: 'my-prompts', title: 'My prompts in this session', detail: 'From before a compaction too', run: () => { setReviewCollapsed(false); setReviewDrawerOpen(true); openSideTool('prompts'); } }] : []),
    { id: 'side-new', title: 'New side panel tab', detail: 'Changes, worktrees, Review · ⌥T', run: () => { setReviewCollapsed(false); setReviewDrawerOpen(true); askSide('launcher'); } },
    { id: 'side-toggle', title: reviewCollapsed ? 'Show the side panel' : 'Hide the side panel', run: () => setReviewCollapsed((v) => !v) },
    { id: 'settings', title: 'Open settings', run: () => setSettingsOpen(true) },
    { id: 'automations', title: 'Automations', detail: 'Schedules and webhooks that start sessions', run: () => setAutomationsOpen(true) },
  ];

  // Model: web.NewSessionBar — the tab in front while it is a blank new
  // session: no id yet and not tied to a parent, a worktree or wire capture.
  // (The panel drops the bar as soon as a message is sent.)
  const blank: BlankSession | null = activeProjectId && activeTab && isSessionTab(activeTab) && !activeTab.resumeId && !activeTab.initialPrompt
    && !(activeTab.type !== 'devin' && activeTab.wire) && !(activeTab.type === 'claude-sdk' && (activeTab.parentSessionId || activeTab.worktree))
    ? { projectId: activeProjectId, tabId: activeTab.id, kind: activeTab.type === 'devin' ? 'devin' : 'claude' }
    : null;
  const newSessionBar = blank && (
    <NewSessionBar
      projects={projects.filter((p) => !p.archived)}
      projectId={blank.projectId}
      kinds={newKinds}
      kind={blank.kind}
      onProject={(id) => startSession(id, blank.kind, blank)}
      onAddProject={() => { addingForRef.current = blank; setProjectManagerOpen(true); }}
      onKind={(kind) => { setNewKind(kind); startSession(blank.projectId, kind, blank); }}
    />
  );

  // Model: web.MoveSessionBar — the tab in front once a No Project session has
  // begun. A child goes with its parent, one in a worktree stays there.
  const movable: MovableSession | null = inNoProject && activeTab && (activeTab.type === 'session' || activeTab.type === 'claude-sdk') && activeTab.resumeId
    && !(activeTab.type === 'claude-sdk' && (activeTab.parentSessionId || activeTab.worktree))
    ? { tabId: activeTab.id, sessionId: activeTab.resumeId, title: activeTab.title ?? '' }
    : null;
  const movableActivity = movable && tabActivity[movable.tabId];
  const moveSessionBar = movable && (
    <MoveSessionBar
      projects={projects.filter((p) => !p.archived && p.id !== NO_PROJECT_ID)}
      state={movingSession === movable.sessionId ? 'moving' : movableActivity?.generating || movableActivity?.awaitingInput ? 'working' : 'ready'}
      onProject={(id) => { const to = projects.find((p) => p.id === id); if (to) void moveOpenSession(movable, to); }}
      onAddProject={() => { addingForRef.current = movable; setProjectManagerOpen(true); }}
    />
  );

  // Not a hook: there are early returns above.
  const projectFolders = projectFoldersMap(projects);
  return (
    <ProjectFoldersContext.Provider value={projectFolders}>
    <ProjectIdsContext.Provider value={projectIdsMap(projects)}>
    <div
      className={`app${sideMax && !reviewCollapsed ? ' side-maximized' : ''}`}
      style={{
        ...(sidebarWidth != null ? { '--sidebar-width': `${sidebarWidth}px` } : {}),
        ...(reviewCollapsed
          ? { '--review-width': `${REVIEW_COLLAPSED_WIDTH}px` }
          : reviewWidth != null ? { '--review-width': `${reviewWidth}px` } : {}),
      } as React.CSSProperties}
    >
      {drawerOpen && <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)} />}
      {reviewDrawerOpen && <div className="review-drawer-backdrop" onClick={() => setReviewDrawerOpen(false)} />}

      <div className={`drawer ${drawerOpen ? 'open' : ''}`}>
        <div className="panel files-panel">
          <div
            className="sidebar-resize"
            title="Drag to resize; double-click to reset"
            onPointerDown={onSidebarResizeDown}
            onPointerMove={onSidebarResizeMove}
            onPointerUp={onSidebarResizeUp}
            onPointerCancel={onSidebarResizeUp}
            onDoubleClick={() => setSidebarWidth(null)}
          />
          <div className="panel-header">
            <ProjectPicker
              projects={projects.filter((p) => !p.archived)}
              activeId={activeProjectId}
              onSelect={setActiveProject}
              onManage={() => setProjectManagerOpen(true)}
              onOpenSettings={() => setSettingsOpen(true)}
              onOpenAutomations={() => setAutomationsOpen(true)}
              onOpenDevinUsage={() => setDevinUsageOpen(true)}
              onOpenDebug={() => setDebugOpen(true)}
            />
          </div>
          {activeProject && (
            <div className="sidebar-views" role="tablist" aria-label="Sidebar view">
              {([['files', 'Files'], ['sessions', 'Sessions']] as const).filter(([v]) => v !== 'files' || !inNoProject).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  role="tab"
                  aria-selected={shownView === v}
                  className={shownView === v ? 'on' : ''}
                  onClick={() => setSidebarView(v)}
                >
                  {label}
                  {v === 'sessions' && alerts.length > 0 && <span className="sidebar-views-badge">{alerts.length}</span>}
                </button>
              ))}
              <InboxButton unread={inbox.unread} open={inboxOpen} onToggle={() => setInboxOpen((o) => !o)} />
            </div>
          )}
          <div className="panel-body">
            {!activeProject ? (
              <div className="empty">Select or add a project</div>
            ) : shownView === 'sessions' ? (
              <SessionList
                projectId={activeProject.id}
                projectNames={projectNames}
                unread={unreadSessionKeys}
                activeKey={activeTab && isSessionTab(activeTab) && activeTab.resumeId
                  ? sessionRowKey({ projectId: activeProject.id, kind: activeTab.type === 'devin' ? 'devin' : 'claude', sessionId: activeTab.resumeId })
                  : null}
                refreshSignal={sessionListSignal}
                onSeen={sessionSeen}
                onSearchHistory={(q) => { setDrawerOpen(false); setHistoryStart({ q }); }}
                workspace={{
                  tabs,
                  activeTabId,
                  onActivateTab: (id) => { setDrawerOpen(false); activateTab(id); },
                  onCloseTab: (id) => closeTab(id),
                  projects: projects.filter((p) => !p.archived).map((p) => ({ projectId: p.id, tabs: workspace.projects[p.id]?.tabs ?? [] })),
                  onOpenElsewhere: (pid, id) => { setDrawerOpen(false); setActiveTab(pid, id); setActiveProject(pid); },
                }}
                activeSubagent={activeTab?.type === 'subagent' ? `${activeTab.sessionId}:${activeTab.agentId}` : null}
                onOpen={(row) => { setDrawerOpen(false); openSessionRow(row); }}
                onOpenSubagent={(row, s) => { setDrawerOpen(false); openSubagentTab(row, s); }}
                onNewChild={localPrefs.enableClaude ? (row, mode) => { setDrawerOpen(false); void openChildSession(row, mode); } : undefined}
                onNew={newKinds.length > 0 ? (projectId) => newSession(projectId) : undefined}
                onRenamed={retitleSessionTabs}
                onDeleted={closeSessionTabs}
                onArchived={closeSessionTabs}
                onGone={closeManySessionTabs}
                moveTargets={projects.filter((p) => !p.archived && p.id !== NO_PROJECT_ID)}
                onMoved={sessionMoved}
                onNotice={showAppToast}
              />
            ) : shownView === 'files' ? (
              <FileTree
                projectId={activeProject.id}
                projectName={activeProject.name}
                projectPath={activeProject.path}
                onSelect={(p) => {
                  openFileTab(p);
                  setDrawerOpen(false);
                }}
                onEdit={(p) => {
                  openTab({ id: randomId(), type: 'editor', path: p });
                  setDrawerOpen(false);
                }}
                selectedPath={activeTab?.type === 'file' ? activeTab.path : null}
                // Model: web.FileTree rule-413 — open file Tabs follow a
                // rename / move; Tab ids are stable so the Viewer just reloads.
                onEntryMoved={(from, to) => {
                  const pid = activeProject.id;
                  const live = workspaceRef.current.projects[pid]?.tabs ?? [];
                  let changed = false;
                  const next = live.map((t) => {
                    if (t.type !== 'file' && t.type !== 'editor') return t;
                    const np = rewriteMovedPath(t.path, from, to);
                    if (np === null) return t;
                    changed = true;
                    return { ...t, path: np };
                  });
                  if (changed) updateProjectTabs(pid, next);
                }}
                // Model: web.FileTree rule-459 — Tabs showing a deleted entry
                // close. Done against the live list (not closeTab, whose
                // `tabs` closure would go stale if several Tabs match).
                onEntryDeleted={(path) => {
                  const pid = activeProject.id;
                  const live = workspaceRef.current.projects[pid]?.tabs ?? [];
                  const gone = live.filter((t) => (t.type === 'file' || t.type === 'editor') && t.path === path);
                  if (gone.length === 0) return;
                  const goneIds = new Set(gone.map((t) => t.id));
                  for (const id of goneIds) closeGuardRef.current.delete(id);
                  const next = live.filter((t) => !goneIds.has(t.id));
                  updateProjectTabs(pid, next);
                  setVisitedTabs((prev) => {
                    const n = new Set(prev);
                    for (const id of goneIds) n.delete(id);
                    return n;
                  });
                  if (activeTabId && goneIds.has(activeTabId)) {
                    setActiveSelection(pid, next[0]?.id ?? null);
                  }
                }}
                onNotice={showAppToast}
              />
            ) : null}
          </div>
        </div>
      </div>

      <div className="panel main-panel">
        <TabBar
          onMenuClick={() => { setReviewDrawerOpen(false); setDrawerOpen((v) => !v); }}
          reviewCount={draftComments}
          onReviewClick={() => { setDrawerOpen(false); setReviewDrawerOpen((v) => !v); }}
          onSearch={() => setPaletteOpen(true)}
          activeProjectName={activeProject?.name ?? null}
          onRefresh={
            activeTab
              ? () => reloadTab(activeTab)
              : undefined
          }
          onExport={activeExport?.open}
          canExport={activeExport?.canExport ?? false}
          tabs={tabs}
          activity={tabActivity}
          activeTabId={activeTabId}
          onActivate={activateTab}
          onClose={(id) => closeTab(id)}
          menuActions={{
            reload: reloadTab,
            duplicate: (tab) => void duplicateTab(tab),
            togglePin: (tab) => { if (activeProjectId) updateProjectTabs(activeProjectId, togglePin(workspaceRef.current.projects[activeProjectId]?.tabs ?? [], tab.id)); },
            rename: (tab) => void renameSdkTab(tab),
            observe: observeTab,
            copy: (text) => void copyText(text).then((ok) => showAppToast(ok ? 'Copied' : 'Copy failed')),
            close: (tab) => closeTab(tab.id),
            closeOthers: (tab) => closeTabs(otherTabs(tabs, tab.id).map((t) => t.id), tab.id),
            closeToTheRight: (tab) => closeTabs(tabsToTheRight(tabs, tab.id).map((t) => t.id), tab.id),
            reopenClosed: closedTabs.some((c) => c.projectId === activeProjectId) ? reopenClosedTab : undefined,
          }}
          onNewTab={newKinds.length > 0 ? () => newSession() : undefined}
          claudeBridge={localPrefs.claudeBridge}
          // Model: web entity Settings.enableClaude — provider entry points
          // only; everything else keeps working.
          onNewSession={localPrefs.enableClaude ? () => newSession(undefined, 'claude') : undefined}
          onNewWireSession={localPrefs.enableClaude && localPrefs.showWireMenu ? () => (localPrefs.claudeBridge === 'sdk' ? openSdkTab(undefined, undefined, { wire: true }) : openSessionTab(undefined, undefined, { wire: true })) : undefined}
          onOpenTabKind={openTabOfKind}
          onObserve={observeTab}
          onResumeSession={activeProject && localPrefs.enableClaude ? (localPrefs.claudeBridge === 'sdk' ? resumeSdkSessions : resumeCliSessions) : undefined}
          onRenameSdkSession={(tab) => void renameSdkTab(tab)}
          onNewDevinSession={localPrefs.enableDevin ? () => newSession(undefined, 'devin') : undefined}
          onResumeDevinSession={
            activeProject && localPrefs.enableDevin
              ? async () => {
                  const list = await listDevinSessions(activeProject.id);
                  if (list.length === 0) {
                    alert('No resumable Devin sessions for this project');
                    return;
                  }
                  const items: PickerItem[] = list.map((s) => ({
                    id: s.sessionId,
                    primary: s.title || s.sessionId,
                    secondary: s.sessionId,
                    timestamp: s.updatedAt ? new Date(s.updatedAt).getTime() : undefined,
                  }));
                  setPicker({
                    title: 'Resume Devin session',
                    items,
                    onPick: (sid) => {
                      const s = list.find((x) => x.sessionId === sid);
                      if (s) openDevinTab(s.sessionId, s.title || s.sessionId);
                      setPicker(null);
                    },
                  });
                }
              : undefined
          }
        />
        <div className="panel-body main-body">
          {activeProject ? (
            <>
              {tabs.map((tab) => {
                const isActive = tab.id === activeTabId;
                // Lazy-mount gate: skip rendering until this tab has been the
                // active tab at least once. Prevents e.g. 77 devin panels
                // spinning up transcript fetches + WS connections at boot.
                if (!isActive && !visitedTabs.has(tab.id)) return null;
                const rk = refreshKey[tab.id] ?? 0;
                const tabKey = `${tab.id}-${rk}`;
                const style: React.CSSProperties = isActive
                  ? { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }
                  : { display: 'none' };
                const kind = getTabKind(tab.type);
                const body = kind ? kind.render({
                  tab,
                  project: activeProject,
                  settings,
                  // Model: TabKindRegistry rule-367 — feed the updater the live
                  // tabs from workspaceRef, not this render's snapshot. Panels
                  // call this from WS handlers captured at mount (ChatPanel /
                  // DevinPanel [projectId] effects); with the snapshot, the
                  // init-time resumeId write clobbered the title set by the
                  // first prompt (and any tab opened since mount).
                  updateTabs: (updater) => {
                    const pid = activeProject.id;
                    const live = workspaceRef.current.projects[pid]?.tabs ?? [];
                    updateProjectTabs(pid, updater(live));
                  },
                  openTab,
                  updateSettings,
                  registerExportApi: (api) => registerExportApi(tab.id, api),
                  addComment: (c) => addSessionComment(tab, c),
                  addToChat: addQuoteToChat,
                  commentMarks: commentMarksByTab.get(tab.id) ?? NO_COMMENT_MARKS,
                  toggleBookmark: (b) => toggleSessionBookmark(tab, b),
                  bookmarkedAnchors: bookmarkedAnchorsByTab.get(tab.id) ?? NO_BOOKMARKED_ANCHORS,
                  markBatchSent,
                  focusComment,
                  registerPanelApi: (api) => registerPanelApi(tab.id, api),
                  newSessionBar: blank?.tabId === tab.id ? newSessionBar : undefined,
                  moveSessionBar: movable?.tabId === tab.id ? moveSessionBar : undefined,
                  registerCloseGuard: (guard) => registerCloseGuard(tab.id, guard),
                  revealInSession,
                  reportActivity: (a) => reportActivity(tab.id, a),
                  openSideChat,
                  openSideTool,
                  showSidePages,
                  openSideFile,
                }) : <div className="empty">Unknown tab kind: {tab.type}</div>;
                return <div key={tabKey} style={style}>{body}</div>;
              })}
              {!activeTab && <NewSessionEmpty kinds={newKinds} onNew={(kind) => newSession(undefined, kind)} />}
            </>
          ) : (
            <div className="empty">No project selected</div>
          )}
        </div>
      </div>

      {/* Model: web.SidePanel — tabs (Changes, Review, …), Maximize, Collapse. */}
      <div className={`review-drawer ${reviewDrawerOpen ? 'open' : ''}`}>
        <div className={`panel review-panel side-panel ${reviewCollapsed ? 'collapsed' : ''}`}>
          <div
            className="review-resize"
            title="Drag to resize; double-click to reset"
            onPointerDown={onReviewResizeDown}
            onPointerMove={onReviewResizeMove}
            onPointerUp={onReviewResizeUp}
            onPointerCancel={onReviewResizeUp}
            onDoubleClick={() => setReviewWidth(null)}
          />
          {activeProject ? (
            <SidePanel
              lsPrefix={LS_PREFIX}
              projectId={activeProject.id}
              projectName={activeProject.name}
              projectPath={activeProject.path}
              noProject={inNoProject}
              theme={settings.theme}
              onOpenSession={(row) => { setReviewDrawerOpen(false); openSessionRow(row); }}
              onOpenSubagent={(row, s) => { setReviewDrawerOpen(false); openSubagentTab(row, s); }}
              onOpenFileTab={(path) => { setReviewDrawerOpen(false); setSideMax(false); openFileTab(path); }}
              onReveal={(sid, anchor) => { setReviewDrawerOpen(false); revealInSession({ type: 'session', key: sid }, anchor); }}
              onReuse={reusePrompt}
              onSearchHistory={(start) => { setReviewDrawerOpen(false); setHistoryStart(start); }}
              onContinueAsChild={continueSideChatAsChild}
              reviewOn={reviewOn}
              terminalOn={settings.terminal ?? false}
              reviewCount={draftComments}
              follow={follow}
              onAddToChat={addQuoteToChat}
              collapsed={reviewCollapsed}
              maximized={sideMax}
              onToggleCollapse={() => setReviewCollapsed((v) => !v)}
              onToggleMax={() => setSideMax((v) => !v)}
              onCloseDrawer={() => setReviewDrawerOpen(false)}
              request={sideRequest}
              sessionPages={sidePages}
              onPageShown={revealSidePreview}
              renderReview={() => (
                  <ReviewPanel
                    batches={batches}
                    bookmarks={bookmarks}
                    onJumpBookmark={jumpToBookmark}
                    onDeleteBookmark={removeBookmark}
                    currentBatchId={currentBatch?.id ?? null}
                    focused={focusedComment}
                    onAddComment={addPlainComment}
                    onEditComment={editComment}
                    onDeleteComment={deleteComment}
                    onPlaceComment={placeComment}
                    onMoveToNewBatch={moveCommentToNewBatch}
                    onJump={jumpToComment}
                    onCreateBatch={createBatch}
                    onRenameBatch={renameBatch}
                    onDeleteBatch={deleteBatch}
                    onSetCurrent={setCurrentBatch}
                    onSendBatch={sendBatch}
                    onReopenBatch={reopenBatch}
                  />
              )}
            />
          ) : (
            <div className="panel-body"><div className="empty">Select a project</div></div>
          )}
        </div>
      </div>

      {paletteOpen && (
        <CommandPalette
          projects={projects}
          actions={paletteActions}
          onOpenSession={(row) => { setDrawerOpen(false); openSessionRow(row); }}
          onOpenProject={(id) => { setDrawerOpen(false); setActiveProject(id); }}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {historyStart && (
        <HistoryDialog
          start={historyStart}
          projects={projects}
          activeProjectId={activeProjectId}
          theme={settings.theme}
          onReveal={(projectId, sessionId, anchor) => { setHistoryStart(null); openMessageLink({ projectId, sessionId, anchor }); }}
          onReuse={reusePrompt}
          onClose={() => setHistoryStart(null)}
        />
      )}

      {inboxOpen && (
        <InboxPanel
          rows={inbox.items.map((item) => { const d = describeAlert(item); return { item, title: d.title, project: d.project }; })}
          unread={inbox.unread}
          hasMore={inbox.hasMore}
          loading={inboxLoading}
          onOpen={openInboxItem}
          onMarkRead={(item) => markInboxRead([item.id])}
          onMarkAllRead={() => markInboxRead('all')}
          onRemove={removeInboxItem}
          onClearAll={clearInbox}
          onLoadMore={() => void loadOlderInbox()}
          onClose={closeInbox}
        />
      )}
      {appToast && <div className="app-toast">{appToast}</div>}
      <NewVersionBanner />
      {/* Hidden under the open phone drawer: the cards would cover the
          Sessions list, which shows the same states itself. */}
      <SessionAlerts
        alerts={drawerOpen ? [] : alerts.map(describeAlert)}
        onOpen={openSessionAlert}
        onDismiss={(e) => { setAlerts((prev) => prev.filter((a) => a.id !== e.id)); markInboxSessionsRead([e]); }}
        onClear={(events) => { const ids = new Set(events.map((e) => e.id)); setAlerts((prev) => prev.filter((a) => !ids.has(a.id))); markInboxSessionsRead(events); }}
      />

      {settingsOpen && (
        <SettingsModal
          settings={settings}
          local={localPrefs}
          onLocalChange={setLocalPrefs}
          username={authState?.username}
          onChange={updateSettings}
          onClose={() => setSettingsOpen(false)}
          onSignOut={async () => {
            await logout();
            window.location.reload();
          }}
        />
      )}
      {automationsOpen && (
        <AutomationsDialog
          projects={projects}
          activeProjectId={activeProjectId}
          onOpenSession={(projectId, sessionId) => {
            setDrawerOpen(false);
            openSessionRow({ kind: 'claude', sessionId, projectId, title: '', updatedAt: Date.now(), live: null, state: null, archived: false });
          }}
          onClose={() => setAutomationsOpen(false)}
        />
      )}
      {devinUsageOpen && <DevinUsage onClose={() => setDevinUsageOpen(false)} />}
      {projectManagerOpen && (
        <ProjectManager
          projects={projects.filter((p) => p.id !== NO_PROJECT_ID)}
          activeId={activeProjectId}
          onAdd={handleAddProject}
          onAdopt={adoptProject}
          hostReturn={hostReturn}
          onSetFolders={handleSetProjectFolders}
          onArchive={handleArchiveProject}
          onReorder={handleReorderProjects}
          onDelete={handleDeleteProject}
          onClose={() => { addingForRef.current = null; setProjectManagerOpen(false); }}
        />
      )}
      {debugOpen && <DebugPanel onClose={() => setDebugOpen(false)} />}
      {picker && (
        <SessionPicker
          title={picker.title}
          items={picker.items}
          onPick={picker.onPick}
          onClose={() => setPicker(null)}
        />
      )}
    </div>
    </ProjectIdsContext.Provider>
    </ProjectFoldersContext.Provider>
  );
}

