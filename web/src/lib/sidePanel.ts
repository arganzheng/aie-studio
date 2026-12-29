// Model: web.SidePanel — the right-hand column as a workspace of its own
// (like Devin's): a strip of tabs with "+", maximize and collapse. A tab is
// one of a few tools; "+" opens a launcher tab that turns into the tool
// picked from it. One set of tabs per project, remembered on this device.
//
// Tabs that belong to one session (a page opened in it, by Claude's
// show_preview or from "+"; a side chat about a session) show only while that session is the one the
// user is in; the rest (Changes, Progress, Files, …) are shared and follow
// the session by themselves. Each session remembers its own active tab.

// target of a Changes tab: FOLLOW = whatever checkout the session the user
// is working in runs in; ROOT = the project directory; else a worktree name.
export const FOLLOW = '@follow';
export const ROOT = '@root';
// Model: entity Project.extraPaths — a Changes tab on one of the project's
// other folders: FOLDER_PREFIX + its absolute path.
export const FOLDER_PREFIX = '@folder:';
export const folderTarget = (abs: string) => FOLDER_PREFIX + abs;
export const targetFolder = (target: string): string | null => (target.startsWith(FOLDER_PREFIX) ? target.slice(FOLDER_PREFIX.length) : null);

// What a tab shows; a SideTab is one of these with an id.
export type SideWant =
  | { kind: 'changes'; target: string }
  | { kind: 'review' }
  // Model: SideChat (/btw) — a read-only side chat about a Claude session.
  // The tab is kept; the side chat's own memory lives on the server only
  // while the tab is connected (a reload starts a fresh copy).
  | { kind: 'btw'; sessionId: string; label: string }
  // Model: web.PreviewView — a dev server on this machine, by port; path is
  // where it was last (kept so the tab comes back to it). owner: the session
  // it was opened in (by Claude's show_preview or by the user from "+");
  // none when no session was in front.
  // byClaude: Claude opened it (show_preview): it closes by itself once the
  // server on its port has stopped. A tab the user opened never does.
  | { kind: 'preview'; port: number; path: string; owner?: string; byClaude?: boolean }
  // Model: web.SidePanel session tools — follow the session the user is in.
  | { kind: 'progress' }
  | { kind: 'agents' }
  | { kind: 'observe' }
  // Model: web.SessionPrompts — everything the user asked in the session.
  | { kind: 'prompts' }
  // Model: web.ArtifactsView — files the session wrote, files it was handed.
  | { kind: 'artifacts' }
  // The project's files, read beside the chat.
  | { kind: 'files' }
  // Model: web.SideFile — one file, opened from the conversation. owner: the
  // session it was opened in, like a preview.
  | { kind: 'file'; path: string; owner?: string }
  // Model: web.TerminalPanel — a shell in the project directory; `term` keys
  // it on the server (one shell per tab). Only while settings.terminal is on.
  | { kind: 'terminal'; term: string }
  | { kind: 'launcher' };
export type SideTab = SideWant & { id: string };
// activeBy: the tab each session had in front, by session id.
// shownBy: per session, when the last page opened here was shown (the
// server's time) — each page is opened once, even if the user wasn't looking,
// and stays closed when the user closes it.
export type SideState = { tabs: SideTab[]; active: string | null; activeBy?: Record<string, string>; shownBy?: Record<string, number> };

// The session a tab belongs to; undefined for a shared tab.
export function tabOwner(t: SideTab | SideWant): string | undefined {
  if (t.kind === 'btw') return t.sessionId;
  if (t.kind === 'preview' || t.kind === 'file') return t.owner;
  return undefined;
}

// A tab opened while `session` is in front: a preview or a file is that session's.
export function ownWant(want: SideWant, session: string | null | undefined): SideWant {
  return (want.kind === 'preview' || want.kind === 'file') && !want.owner && session ? { ...want, owner: session } : want;
}

function ownedElsewhere(t: SideTab, session: string | null | undefined): boolean {
  const o = tabOwner(t);
  return o != null && o !== session;
}

let seq = 0;
export function sideTabId(): string { return `s${Date.now().toString(36)}${(seq++).toString(36)}`; }

export function defaultSideState(reviewOn: boolean, id = sideTabId): SideState {
  const changes: SideTab = { id: id(), kind: 'changes', target: FOLLOW };
  return { tabs: reviewOn ? [changes, { id: id(), kind: 'review' }] : [changes], active: changes.id };
}

// Review tabs only exist while the Review feature is on; Terminal tabs while
// the Terminal is; a session's own tabs while it is the session the user is in.
export function visibleTabs(s: SideState, reviewOn: boolean, terminalOn = false, session?: string | null): SideTab[] {
  return s.tabs.filter((t) => (reviewOn || t.kind !== 'review') && (terminalOn || t.kind !== 'terminal') && !ownedElsewhere(t, session));
}

// Model: server.NoProject — the state without the tabs about a project's
// folder. They are only left out of view, not closed.
export function withoutFolderTabs(s: SideState): SideState {
  return { ...s, tabs: s.tabs.filter((t) => t.kind !== 'changes' && t.kind !== 'files' && t.kind !== 'terminal') };
}

// The tab to show: the one this session had in front, else the active one,
// else the first visible.
export function activeTab(s: SideState, reviewOn: boolean, terminalOn = false, session?: string | null): SideTab | null {
  const vis = visibleTabs(s, reviewOn, terminalOn, session);
  const mine = session ? s.activeBy?.[session] : undefined;
  return (mine ? vis.find((t) => t.id === mine) : undefined) ?? vis.find((t) => t.id === s.active) ?? vis[0] ?? null;
}

const ACTIVE_BY_MAX = 100;

// Note the active tab as the one `session` has in front (when it can see it).
export function remember(s: SideState, session: string | null | undefined): SideState {
  if (!session || !s.active) return s;
  const tab = s.tabs.find((t) => t.id === s.active);
  if (!tab || ownedElsewhere(tab, session) || s.activeBy?.[session] === s.active) return s;
  const { [session]: _old, ...rest } = s.activeBy ?? {};
  const entries = Object.entries(rest);
  const kept = entries.length >= ACTIVE_BY_MAX ? Object.fromEntries(entries.slice(entries.length - ACTIVE_BY_MAX + 1)) : rest;
  return { ...s, activeBy: { ...kept, [session]: s.active } };
}

function same(a: SideTab, b: SideWant): boolean {
  if (a.kind === 'btw' || b.kind === 'btw') return a.kind === 'btw' && b.kind === 'btw' && a.sessionId === b.sessionId;
  if (a.kind === 'terminal' || b.kind === 'terminal') return a.kind === 'terminal' && b.kind === 'terminal' && a.term === b.term;
  if (a.kind === 'preview' || b.kind === 'preview') return a.kind === 'preview' && b.kind === 'preview' && a.port === b.port && a.owner === b.owner;
  if (a.kind === 'file' || b.kind === 'file') return a.kind === 'file' && b.kind === 'file' && a.path === b.path && a.owner === b.owner;
  if (a.kind === 'changes' || b.kind === 'changes') return a.kind === b.kind && a.kind === 'changes' && b.kind === 'changes' && a.target === b.target;
  return a.kind === b.kind;
}

export function activate(s: SideState, id: string): SideState {
  return s.tabs.some((t) => t.id === id) ? { ...s, active: id } : s;
}

// A page of Claude's the user picks from "+" is the user's from then on.
function takeOver(s: SideState, found: SideTab, want: SideWant): SideState {
  if (found.kind !== 'preview' || !found.byClaude || want.kind !== 'preview' || want.byClaude) return s;
  const { byClaude: _claude, ...mine } = found;
  return { ...s, tabs: s.tabs.map((t) => (t.id === found.id ? mine : t)) };
}

// Focus the tab showing `want`, opening it (after the active tab) if there is none.
export function openTab(s: SideState, want: SideWant, id = sideTabId): SideState {
  const found = s.tabs.find((t) => same(t, want));
  if (found) return { ...takeOver(s, found, want), active: found.id };
  const tab = { ...want, id: id() } as SideTab;
  const at = s.tabs.findIndex((t) => t.id === s.active);
  const tabs = [...s.tabs];
  tabs.splice(at < 0 ? tabs.length : at + 1, 0, tab);
  return { ...s, tabs, active: tab.id };
}

// Model: web.PreviewView — the pages a session's Claude has open
// (show_preview), one per port. full: the whole list as the server has it now;
// else only some of it (nothing can be told to be gone).
export type ShownPage = { port: number; path: string; at: number };
export type SessionPages = { pages: ShownPage[]; full: boolean };

// The pages not opened here yet, oldest first.
export function pagesToOpen(s: SideState, owner: string, pages: readonly ShownPage[]): ShownPage[] {
  const since = s.shownBy?.[owner] ?? 0;
  return pages.filter((p) => p.at > since).sort((a, b) => a.at - b.at);
}

// One page: its port's tab is focused (at the new path), or a tab opens.
function showPage(s: SideState, owner: string, page: ShownPage, id: () => string): SideState {
  const tab: SideWant = { kind: 'preview', port: page.port, path: page.path, owner, byClaude: true };
  const next = openTab(s, tab, id);
  const { [owner]: _old, ...rest } = s.shownBy ?? {};
  const entries = Object.entries(rest);
  const kept = entries.length >= ACTIVE_BY_MAX ? Object.fromEntries(entries.slice(entries.length - ACTIVE_BY_MAX + 1)) : rest;
  return { ...updateTab(next, next.active!, { path: page.path }), shownBy: { ...kept, [owner]: page.at } };
}

// Bring a session's tabs in line with its pages: the ones shown since open,
// the newest in front, and Claude's tabs whose page is gone (its server
// stopped) close. Null: nothing to do.
export function syncPages(s: SideState, owner: string, { pages, full }: SessionPages, id = sideTabId): SideState | null {
  let next = full ? closeGone(s, (o) => (o === owner ? pages : null)) : s;
  for (const p of pagesToOpen(s, owner, pages)) next = showPage(next, owner, p, id);
  return next === s ? null : next;
}

// Close Claude's tabs on ports that are not among their session's pages.
// pagesOf: null = not known, leave that session's tabs alone.
export function closeGone(s: SideState, pagesOf: (owner: string) => readonly ShownPage[] | null): SideState {
  const gone = s.tabs.filter((t) => {
    if (t.kind !== 'preview' || !t.byClaude || !t.owner) return false;
    const pages = pagesOf(t.owner);
    return pages !== null && !pages.some((p) => p.port === t.port);
  });
  return gone.reduce((st, t) => closeTab(st, t.id), s);
}

// Pages from a server message; anything malformed is left out.
export function parseShownPages(raw: unknown): ShownPage[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((p) => isPreviewPort(p?.port) && typeof p.path === 'string' && p.path.startsWith('/') && Number.isFinite(p.at))
    .map((p) => ({ port: p.port, path: p.path, at: p.at }));
}

// What is known of a session's pages after a message about them.
export function mergePages(had: SessionPages | undefined, got: SessionPages): SessionPages {
  if (got.full || !had) return got;
  const ports = new Set(got.pages.map((p) => p.port));
  return { pages: [...had.pages.filter((p) => !ports.has(p.port)), ...got.pages], full: had.full };
}

// "+" — always a fresh launcher tab at the end.
export function addLauncher(s: SideState, id = sideTabId): SideState {
  const tab: SideTab = { id: id(), kind: 'launcher' };
  return { ...s, tabs: [...s.tabs, tab], active: tab.id };
}

// A launcher turns into what was picked from it. If that tool is already
// open elsewhere, the launcher closes and that tab is focused instead.
export function pick(s: SideState, launcherId: string, want: SideWant): SideState {
  const existing = s.tabs.find((t) => t.id !== launcherId && same(t, want));
  if (existing) return { ...s, tabs: takeOver(s, existing, want).tabs.filter((t) => t.id !== launcherId), active: existing.id };
  return { ...s, tabs: s.tabs.map((t) => (t.id === launcherId ? ({ ...want, id: t.id } as SideTab) : t)), active: launcherId };
}

// Close a tab; the neighbour to its right (else left) becomes active.
export function closeTab(s: SideState, id: string): SideState {
  const i = s.tabs.findIndex((t) => t.id === id);
  if (i < 0) return s;
  const tabs = s.tabs.filter((t) => t.id !== id);
  const active = s.active !== id ? s.active : (tabs[i] ?? tabs[i - 1])?.id ?? null;
  return { ...s, tabs, active };
}

// Stored state from localStorage; anything malformed falls back to the default.
export function parseSideState(raw: string | null, reviewOn: boolean): SideState {
  try {
    const v = raw ? JSON.parse(raw) : null;
    if (v && Array.isArray(v.tabs)) {
      const tabs: SideTab[] = v.tabs.filter((t: any) =>
        t && typeof t.id === 'string' && (
          (t.kind === 'changes' && typeof t.target === 'string') || t.kind === 'review' || t.kind === 'launcher'
          || t.kind === 'progress' || t.kind === 'agents' || t.kind === 'observe' || t.kind === 'prompts' || t.kind === 'files' || t.kind === 'artifacts'
          || (t.kind === 'terminal' && typeof t.term === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(t.term))
          || (t.kind === 'btw' && typeof t.sessionId === 'string' && typeof t.label === 'string')
          || (t.kind === 'file' && typeof t.path === 'string' && t.path !== '' && (t.owner === undefined || typeof t.owner === 'string'))
          || (t.kind === 'preview' && isPreviewPort(t.port) && typeof t.path === 'string' && (t.owner === undefined || typeof t.owner === 'string'))
        ));
      const ids = new Set(tabs.map((t) => t.id));
      const activeBy = v.activeBy && typeof v.activeBy === 'object'
        ? Object.fromEntries(Object.entries(v.activeBy).filter(([k, id]) => k && typeof id === 'string' && ids.has(id))) as Record<string, string>
        : {};
      const shownBy = v.shownBy && typeof v.shownBy === 'object'
        ? Object.fromEntries(Object.entries(v.shownBy).filter(([k, at]) => k && typeof at === 'number' && Number.isFinite(at))) as Record<string, number>
        : {};
      const out: SideState = { tabs, active: typeof v.active === 'string' ? v.active : tabs[0]?.id ?? null };
      return { ...out, ...(Object.keys(activeBy).length ? { activeBy } : {}), ...(Object.keys(shownBy).length ? { shownBy } : {}) };
    }
  } catch {}
  return defaultSideState(reviewOn);
}

export function isPreviewPort(p: unknown): p is number {
  return typeof p === 'number' && Number.isInteger(p) && p >= 1024 && p <= 65535;
}

// A tab's own fields changed (a preview's path), without moving it.
export function updateTab(s: SideState, id: string, patch: Partial<SideWant>): SideState {
  return { ...s, tabs: s.tabs.map((t) => (t.id === id ? ({ ...t, ...patch } as SideTab) : t)) };
}
