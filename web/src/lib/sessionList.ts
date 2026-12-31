// Model: web.SessionList — the sidebar's list of every AI session (Claude and
// Devin), fed by server.ListAllSessions. Pure helpers only: filtering, the
// status line, relative times.

import type { SessionStatus } from './sessionStatus';

export type SessionKind = 'claude' | 'devin';
export type LiveState = 'running' | 'awaiting' | 'idle';

// Mirrors server/src/sessions-index.ts SessionRow.
export type SessionRow = {
  kind: SessionKind;
  sessionId: string;
  projectId: string;
  title: string;
  updatedAt: number;
  live: 'cli' | 'sdk' | 'devin' | null;
  state: LiveState | null;
  archived: boolean;
  // Claude: the subagents it has spawned (absent for Devin).
  subagents?: { total: number; running: number };
  // The session this one was opened under as a child, if any.
  parentId?: string;
  // Claude: the git worktree it runs in (a name under .claude/worktrees).
  worktree?: string;
  // That worktree was removed: the conversation can be read, not carried on.
  worktreeGone?: boolean;
  // The batch label its parent's agent gave it (children opened together).
  group?: string;
  // Claude (SDK bridge): the tool call its running turn last made.
  activity?: string;
  // Claude (SDK bridge): background commands still at work after its turn
  // ended; it goes on by itself when they end.
  background?: number;
  // What its agent said it is waiting for when its last turn ended.
  status?: SessionStatus;
  // What the server watches for on its behalf: when one is met the session
  // goes on by itself, unless the user replies first (Session.watches).
  watches?: { id: string; label: string }[];
  // Its newest notification is unread (server.Inbox), whichever device or
  // page load it arrived in.
  unread?: boolean;
};

// "⏳ PR #49 merged" — what a waiting session will go on by itself at.
export function watchesLabel(r: Pick<SessionRow, 'watches'>): string {
  return r.watches?.length ? `⏳ ${r.watches.map((w) => w.label).join(', ')}` : '';
}

// Is the session stopped on the user: a form or prompt is open, or its agent
// ended the turn on a question.
export function needsUser(r: Pick<SessionRow, 'state' | 'status'>): boolean {
  return r.state === 'awaiting' || (r.state !== 'running' && r.status?.tone === 'needs-you');
}

// Is the session's turn over while background commands it started still run?
// Not "running" (nobody waits on it, and the command may be long), and not
// finished either.
export function inBackground(r: Pick<SessionRow, 'state' | 'background'>): boolean {
  return r.state !== 'running' && r.state !== 'awaiting' && (r.background ?? 0) > 0;
}

export function backgroundLabel(n: number): string {
  return `${n} background task${n === 1 ? '' : 's'} running`;
}

// Same shape as lib/sessionAlerts.alertKey, so a pending alert marks its row.
export function sessionRowKey(r: Pick<SessionRow, 'projectId' | 'kind' | 'sessionId'>): string {
  return `${r.projectId}:${r.kind}:${r.sessionId}`;
}

export type SessionFilter = {
  query: string;
  kind: 'all' | SessionKind;
  // One status group only (the chips over the list).
  status: 'all' | StatusGroupId;
  // Show the archived sessions instead of the current ones.
  archived: boolean;
};

export const NO_FILTER: SessionFilter = { query: '', kind: 'all', status: 'all', archived: false };

export function isFiltering(f: SessionFilter): boolean {
  return f.kind !== 'all' || f.status !== 'all' || f.archived;
}

export function filterSessions(
  rows: readonly SessionRow[],
  f: SessionFilter,
  unread: ReadonlySet<string>,
  now = Date.now(),
): SessionRow[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (r.archived !== f.archived) return false;
    if (f.kind !== 'all' && r.kind !== f.kind) return false;
    if (f.status !== 'all' && groupOfRow(r, unread, now) !== f.status) return false;
    if (q && !r.title.toLowerCase().includes(q) && !r.sessionId.toLowerCase().startsWith(q)) return false;
    return true;
  });
}

// 'ready' and 'unread' are finished and not looked at yet (with and without a
// phrase from the agent); 'done' is finished and seen; 'watching' goes on by
// itself when what it waits for happens; 'idle' is none of these.
export type SessionTone = 'awaiting' | 'running' | 'ready' | 'background' | 'watching' | 'unread' | 'done' | 'idle';

// What the row's second line says. A question outranks a spinner, which
// outranks a deliverable not looked at yet, which outranks "background
// commands still run" and "waits for a condition", which outrank a plain
// result not looked at yet. A question stays until it is answered; a finished
// session is done once the user has looked at it.
export function sessionStatus(r: SessionRow, unread: boolean, now: number): { tone: SessionTone; label: string } {
  if (r.state === 'awaiting') return { tone: 'awaiting', label: 'Needs your input' };
  if (r.state === 'running') return { tone: 'running', label: r.activity || 'Running…' };
  if (r.worktreeGone) { const ago = timeAgo(r.updatedAt, now); return { tone: 'idle', label: ago ? `Worktree removed · ${ago}` : 'Worktree removed' }; }
  const w = watchesLabel(r);
  const bg = inBackground(r) ? backgroundLabel(r.background!) : '';
  const join = (...parts: string[]) => parts.filter(Boolean).join(' · ');
  if (r.status?.tone === 'needs-you') return { tone: 'awaiting', label: join(r.status.label, w) };
  if (r.status && unread) return { tone: 'ready', label: join(r.status.label, w) };
  const said = r.status?.label ?? '';
  if (bg) return { tone: 'background', label: join(said, bg, w) };
  if (w) return { tone: 'watching', label: join(said, w) };
  const ago = timeAgo(r.updatedAt, now);
  if (unread) return { tone: 'unread', label: join('Finished', ago) };
  return { tone: 'done', label: join(said, ago) };
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function timeAgo(ts: number, now: number): string {
  if (!ts) return '';
  const d = Math.max(0, now - ts);
  if (d < MIN) return 'just now';
  if (d < HOUR) return `${Math.floor(d / MIN)} min ago`;
  if (d < DAY) { const h = Math.floor(d / HOUR); return `${h} hour${h === 1 ? '' : 's'} ago`; }
  if (d < 2 * DAY) return 'yesterday';
  if (d < 30 * DAY) return `${Math.floor(d / DAY)} days ago`;
  if (d < 60 * DAY) return 'last month';
  if (d < 365 * DAY) return `${Math.floor(d / (30 * DAY))} months ago`;
  return new Date(ts).toLocaleDateString();
}

// A tab's session that the list doesn't have is "not found" only once the
// list has been fetched twice since it was first missed: a session that has
// just started is listed a moment after its tab learns its id. `since`
// remembers, per session id, the fetch count at which it was first missed.
export function notFoundSessions(pending: readonly PendingTab[], fetches: number, since: Map<string, number>): Set<string> {
  const ids = new Set(pending.flatMap((p) => (p.sessionId ? [p.sessionId] : [])));
  for (const id of [...since.keys()]) if (!ids.has(id)) since.delete(id);
  const out = new Set<string>();
  for (const id of ids) {
    if (!since.has(id)) since.set(id, fetches);
    if (fetches - since.get(id)! >= 2) out.add(id);
  }
  return out;
}

// ---- Select mode: picking several sessions for one action
//
// Model: web.SessionList "select" — ticking a session ticks the child
// sessions under it too (and unticking unticks them), so a parent goes with
// everything it opened; each child can then be changed on its own.

// Every row under `row` in the tree (children, their children, …) among `rows`.
export function descendantRows(rows: readonly SessionRow[], row: SessionRow): SessionRow[] {
  if (row.kind !== 'claude') return [];
  const out: SessionRow[] = [];
  const seen = new Set([row.sessionId]);
  for (let layer = [row.sessionId]; layer.length > 0;) {
    const next = rows.filter((r) => r.kind === 'claude' && r.projectId === row.projectId && !!r.parentId && layer.includes(r.parentId) && !seen.has(r.sessionId));
    for (const r of next) seen.add(r.sessionId);
    out.push(...next);
    layer = next.map((r) => r.sessionId);
  }
  return out;
}

export function toggleSelected(selected: ReadonlySet<string>, rows: readonly SessionRow[], row: SessionRow): Set<string> {
  const next = new Set(selected);
  const on = !selected.has(sessionRowKey(row));
  for (const r of [row, ...descendantRows(rows, row)]) { if (on) next.add(sessionRowKey(r)); else next.delete(sessionRowKey(r)); }
  return next;
}

export type BulkResult = { done: { projectId: string; kind: SessionKind; sessionId: string }[]; skipped: { projectId: string; kind: SessionKind; sessionId: string; reason: string }[] };

// "Deleted 5 sessions. Skipped 2: 1 it is running, 1 Devin sessions can only be archived."
export function bulkNotice(action: 'archive' | 'unarchive' | 'delete', r: BulkResult): string {
  const verb = action === 'delete' ? 'Deleted' : action === 'archive' ? 'Archived' : 'Unarchived';
  const n = r.done.length;
  const head = `${verb} ${n} session${n === 1 ? '' : 's'}.`;
  if (r.skipped.length === 0) return head;
  const why = new Map<string, number>();
  for (const s of r.skipped) why.set(s.reason, (why.get(s.reason) ?? 0) + 1);
  return `${head} Skipped ${r.skipped.length}: ${[...why].map(([reason, c]) => `${c} ${reason}`).join(', ')}.`;
}

// ---- Open tabs: which listed sessions have a tab, and which tabs aren't listed yet
//
// The list itself stays flat and ordered by activity (model: web.SessionList
// rule "flat"): opening or closing a tab never moves a row, it only toggles
// the row's "open" mark.

// The slice of a Tab this needs (web/src/types.ts Tab).
export type SessionTabLike = { id: string; type: string; resumeId?: string; title?: string; parentSessionId?: string };

export type PendingTab = {
  tabId: string;
  kind: SessionKind;
  title: string;
  // The session the tab names, when the list has none by that id (deleted
  // outside this app, or not listed yet); absent for a tab not started.
  sessionId?: string;
};
export type OpenTabs = {
  // sessionRowKey → the open tab showing it (the first one, if several).
  tabOf: Map<string, string>;
  // Session tabs with no listed session yet (a fresh tab before its first
  // reply, or the list hasn't caught up), in tab order.
  pending: PendingTab[];
};

function tabKind(t: SessionTabLike): SessionKind | null {
  if (t.type === 'devin') return 'devin';
  if (t.type === 'session' || t.type === 'claude-sdk') return 'claude';
  return null;
}

export function openSessionTabs(input: {
  projectId: string;
  // Every listed row, before filtering (archived ones too).
  allRows: readonly SessionRow[];
  tabs: readonly SessionTabLike[];
}): OpenTabs {
  const { projectId, allRows, tabs } = input;
  const listed = new Set(allRows.map(sessionRowKey));
  const tabOf = new Map<string, string>();
  const pending: PendingTab[] = [];
  for (const t of tabs) {
    const kind = tabKind(t);
    if (!kind) continue;
    const key = t.resumeId ? sessionRowKey({ projectId, kind, sessionId: t.resumeId }) : null;
    if (key && listed.has(key)) {
      if (!tabOf.has(key)) tabOf.set(key, t.id);
      continue;
    }
    pending.push({ tabId: t.id, kind, title: t.title || (kind === 'devin' ? 'New Devin session' : 'New session'), ...(t.resumeId ? { sessionId: t.resumeId } : {}) });
  }
  return { tabOf, pending };
}

// Pure: the sessions not started yet in the tabs of the other projects. The
// server knows nothing of them, so without this a new session with a message
// half written is gone from the list as soon as another project is on screen.
export type PendingElsewhere = PendingTab & { projectId: string };
export function unstartedElsewhere(projectId: string, projects: readonly { projectId: string; tabs: readonly SessionTabLike[] }[]): PendingElsewhere[] {
  return projects.filter((p) => p.projectId !== projectId).flatMap((p) => (
    openSessionTabs({ projectId: p.projectId, allRows: [], tabs: p.tabs.filter((t) => !t.resumeId) })
      .pending.map((t) => ({ ...t, projectId: p.projectId }))
  ));
}

// ---- child sessions (model: Session.parent) ----
//
// A child session is a full session opened under another one ("New child
// session"). In the list it sits under its parent instead of at the top
// level — as long as the parent is listed; an orphan stays where it was.

export type ChildItem = {
  // null: the child's tab is open but claude hasn't named the session yet.
  row: SessionRow | null;
  // The open tab showing it in this project, if any.
  tabId: string | null;
  title: string;
};
export type ChildIndex = {
  // Parent session id → its children, oldest activity first, unstarted last.
  childrenOf: Map<string, ChildItem[]>;
  // What to leave out of the top level.
  childRowKeys: Set<string>;
  childTabIds: Set<string>;
};

export function childSessions(input: {
  // The project `tabs` belong to.
  projectId: string;
  // Every listed row a child or parent may be among.
  rows: readonly SessionRow[];
  tabs: readonly SessionTabLike[];
}): ChildIndex {
  const { projectId, rows, tabs } = input;
  const claude = rows.filter((r) => r.kind === 'claude');
  const parentKey = (pid: string, sid: string) => `${pid}:${sid}`;
  const listed = new Set(claude.map((r) => parentKey(r.projectId, r.sessionId)));
  const childrenOf = new Map<string, ChildItem[]>();
  const childRowKeys = new Set<string>();
  const childTabIds = new Set<string>();
  const add = (parent: string, item: ChildItem) => childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), item]);
  for (const r of [...claude].sort((a, b) => a.updatedAt - b.updatedAt)) {
    if (!r.parentId || !listed.has(parentKey(r.projectId, r.parentId))) continue;
    const tab = r.projectId === projectId ? tabs.find((t) => tabKind(t) === 'claude' && t.resumeId === r.sessionId) : undefined;
    add(r.parentId, { row: r, tabId: tab?.id ?? null, title: r.title });
    childRowKeys.add(sessionRowKey(r));
    if (tab) childTabIds.add(tab.id);
  }
  for (const t of tabs) {
    if (tabKind(t) !== 'claude' || t.resumeId || !t.parentSessionId || !listed.has(parentKey(projectId, t.parentSessionId))) continue;
    add(t.parentSessionId, { row: null, tabId: t.id, title: t.title?.trim() || 'New child session' });
    childTabIds.add(t.id);
  }
  return { childrenOf, childRowKeys, childTabIds };
}

// ---- child groups (model: SessionMeta.groups) ----
//
// Children their parent's agent opened as one batch share a label; the tree
// nests them under it with a done/total count. Order follows the children:
// a group sits where its first member would.

export type ChildGroupNode =
  | { kind: 'child'; item: ChildItem }
  | { kind: 'group'; label: string; items: ChildItem[]; total: number; running: number };

export function groupChildren(children: readonly ChildItem[]): ChildGroupNode[] {
  const out: ChildGroupNode[] = [];
  const byLabel = new Map<string, Extract<ChildGroupNode, { kind: 'group' }>>();
  for (const item of children) {
    const label = item.row?.group?.trim();
    if (!label) { out.push({ kind: 'child', item }); continue; }
    let g = byLabel.get(label);
    if (!g) { g = { kind: 'group', label, items: [], total: 0, running: 0 }; byLabel.set(label, g); out.push(g); }
    g.items.push(item);
    g.total++;
    if (item.row?.state === 'running' || item.row?.state === 'awaiting') g.running++;
  }
  return out;
}

// ---- project sections (model: web.SessionList rule "by project") ----
//
// The list shows every project at once: one foldable section per project, in
// the project list's order, each holding that project's sessions. A section's
// counts tell what is going on inside it while it is folded.

export type ProjectSection = {
  projectId: string;
  name: string;
  // This project's rows, in the order they were given.
  rows: SessionRow[];
  // Sessions working now, waiting on the user, and not looked at yet.
  running: number;
  awaiting: number;
  unread: number;
};

export function sessionsByProject(input: {
  // Project id → name, in the project list's order.
  projects: ReadonlyMap<string, string>;
  rows: readonly SessionRow[];
  unread: ReadonlySet<string>;
  // These projects' sections are kept even when they have no rows.
  keepEmpty?: readonly string[];
}): ProjectSection[] {
  const { projects, rows, unread, keepEmpty } = input;
  const byId = new Map<string, ProjectSection>();
  const section = (projectId: string): ProjectSection => {
    let s = byId.get(projectId);
    if (!s) {
      s = { projectId, name: projects.get(projectId) ?? 'Unknown project', rows: [], running: 0, awaiting: 0, unread: 0 };
      byId.set(projectId, s);
    }
    return s;
  };
  // Listed projects first, in their order; a row of a project that isn't
  // listed (just removed) lands in a section after them.
  for (const id of projects.keys()) section(id);
  for (const r of rows) {
    const s = section(r.projectId);
    s.rows.push(r);
    if (needsUser(r)) s.awaiting++;
    else if (r.state === 'running') s.running++;
    if (unread.has(sessionRowKey(r))) s.unread++;
  }
  return [...byId.values()].filter((s) => s.rows.length > 0 || (projects.has(s.projectId) && !!keepEmpty?.includes(s.projectId)));
}

// ---- status groups (model: web.SessionList rule "by status") ----
//
// The other way to lay the list out: every project's sessions together, in
// one group per what they need — the user first, then what is working, then
// what has a result to look at, then the rest. Inside a group the rows keep
// the order they were given (newest first).

export type StatusGroupId = 'needs-you' | 'working' | 'ready' | 'other';

export const STATUS_GROUPS: ReadonlyArray<{ id: StatusGroupId; label: string }> = [
  { id: 'needs-you', label: 'Needs you' },
  { id: 'working', label: 'Working' },
  { id: 'ready', label: 'Ready to review' },
  { id: 'other', label: 'Done' },
];

export function statusGroupOf(tone: SessionTone): StatusGroupId {
  if (tone === 'awaiting') return 'needs-you';
  if (tone === 'running' || tone === 'background' || tone === 'watching') return 'working';
  if (tone === 'ready' || tone === 'unread') return 'ready';
  return 'other';
}

function groupOfRow(r: SessionRow, unread: ReadonlySet<string>, now: number): StatusGroupId {
  return statusGroupOf(sessionStatus(r, unread.has(sessionRowKey(r)), now).tone);
}

// The number on each chip: how many sessions picking it would list, with the
// other filters as they are (not the search).
export function statusCounts(rows: readonly SessionRow[], f: SessionFilter, unread: ReadonlySet<string>, now: number): Record<StatusGroupId, number> {
  const out: Record<StatusGroupId, number> = { 'needs-you': 0, working: 0, ready: 0, other: 0 };
  for (const r of filterSessions(rows, { ...f, query: '', status: 'all' }, unread, now)) out[groupOfRow(r, unread, now)]++;
  return out;
}

// The rows not looked at yet: what the server keeps, plus the alerts this page
// has just been told of (they arrive before the list is fetched again).
export function unreadRowKeys(rows: readonly SessionRow[], alerts: ReadonlySet<string>): Set<string> {
  const out = new Set(alerts);
  for (const r of rows) if (r.unread) out.add(sessionRowKey(r));
  return out;
}

// ---- "Earlier" (model: web.SessionList rule "earlier") ----
//
// Finished sessions the user has seen and nobody touched for a while fold
// away under one "Earlier (N)" line at the end of their section. A session
// that needs the user, works, waits, is not looked at yet or has an open tab
// (`keep`) stays, and so does one with such a session under it.

export const EARLIER_MS = 3 * DAY;

export function splitEarlier(rows: readonly SessionRow[], o: {
  unread: ReadonlySet<string>;
  now: number;
  // Row keys that stay whatever their age.
  keep: ReadonlySet<string>;
  // The sessions listed under a row, which go wherever it goes.
  under?: (r: SessionRow) => readonly SessionRow[];
}): { recent: SessionRow[]; earlier: SessionRow[] } {
  const old = (r: SessionRow) => (
    groupOfRow(r, o.unread, o.now) === 'other' && !o.unread.has(sessionRowKey(r)) && !o.keep.has(sessionRowKey(r)) && o.now - r.updatedAt >= EARLIER_MS
  );
  const recent: SessionRow[] = [];
  const earlier: SessionRow[] = [];
  for (const r of rows) (old(r) && (o.under?.(r) ?? []).every(old) ? earlier : recent).push(r);
  return { recent, earlier };
}

export type StatusSection = { id: StatusGroupId; label: string; rows: SessionRow[] };

// Empty groups are left out.
export function sessionsByStatus(input: {
  rows: readonly SessionRow[];
  unread: ReadonlySet<string>;
  now: number;
}): StatusSection[] {
  const { rows, unread, now } = input;
  const byId = new Map<StatusGroupId, SessionRow[]>(STATUS_GROUPS.map((g) => [g.id, []]));
  for (const r of rows) byId.get(statusGroupOf(sessionStatus(r, unread.has(sessionRowKey(r)), now).tone))!.push(r);
  return STATUS_GROUPS.map((g) => ({ ...g, rows: byId.get(g.id)! })).filter((s) => s.rows.length > 0);
}
