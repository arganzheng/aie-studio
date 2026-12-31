import fs from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { deleteSession, renameSession } from '@anthropic-ai/claude-agent-sdk';
import { listProjectSessions, removeWorktreeIfClean, sessionLookupDir } from './worktrees.js';
import { getUserId } from './auth.js';
import { moveAutomations } from './automations.js';
import { inbox } from './inbox.js';
import { moveNotifications } from './notify.js';
import { isMoving, moveTranscripts, rememberMoved, transcriptsQuiet, whileMoving } from './session-move.js';
import { NO_PROJECT_ID, getProject, getSessionMeta, listProjects, putSessionMeta, type Project, type SessionMeta } from './store.js';
import { cancelWatches, moveWatches, watchesOf } from './watch-service.js';
import type { Watch } from './watches.js';
import { liveBridge, type LiveState } from './live-sessions.js';
import { cliLiveState, stopCliSession } from './session.js';
import { forgetSdkSession, sdkLiveDetail, sdkLiveState, sdkSessionBusy, stopSdkSession, userRenamedSdkSession } from './sdk-session.js';
import { countSubagents } from './subagents.js';
import { sessionLibrary } from './session-library-service.js';
import { claudeLastActivity } from './session-activity.js';
import type { SessionStatus } from './session-status.js';
import { devinLiveState, listDevinSessionsInDb, stopDevinSession } from './devin.js';

// Model: server.ListAllSessions — one list of every AI session, Claude and
// Devin, for one project or all of them (web.SessionList). The per-kind
// resume lists stay as they are; this adds what a manager needs: live state,
// archive, rename, stop, delete.

export type SessionKind = 'claude' | 'devin';

export type SessionRow = {
  kind: SessionKind;
  sessionId: string;
  projectId: string;
  title: string;
  // ms since epoch of the last activity.
  updatedAt: number;
  // Which bridge holds a process for it right now; null = not running.
  live: 'cli' | 'sdk' | 'devin' | null;
  state: LiveState | null;
  archived: boolean;
  // Claude: the subagents it has spawned (absent for Devin). `running` is
  // only known while the SDK bridge holds the session.
  subagents?: { total: number; running: number };
  // The session this one was opened under as a child, if any.
  parentId?: string;
  // The batch label its parent's agent gave it (children opened together).
  group?: string;
  // Claude: the git worktree it runs in (a name under .claude/worktrees),
  // absent when it runs in the project directory.
  worktree?: string;
  // That worktree was removed: the conversation can be read, renamed,
  // archived and deleted, but not carried on.
  worktreeGone?: boolean;
  // Claude on the SDK bridge: the tool call its running turn last made.
  activity?: string;
  // Claude on the SDK bridge: background commands still at work after its
  // turn ended (it is woken when they end).
  background?: number;
  // What its agent said it is waiting for when its last turn ended.
  status?: SessionStatus;
  // Claude: what the server is watching for on its behalf (Session.watches).
  watches?: { id: string; label: string }[];
  // Its newest notification (server.Inbox) is unread: it finished, or asked
  // something, and the user has not looked since.
  unread?: boolean;
};

// Pure: each row with whether the user has yet to look at it. `unread` holds
// inbox session keys (inbox.sessionKey).
export function applyUnread(rows: SessionRow[], unread: ReadonlySet<string>): SessionRow[] {
  return rows.map((r) => (unread.has(`${r.projectId}:${r.kind}:${r.sessionId}`) ? { ...r, unread: true } : r));
}

function unreadSessions(uid: string): Set<string> {
  try { return inbox()?.unreadSessions(uid) ?? new Set(); } catch (e) { console.error('[inbox] unread failed:', e); return new Set(); }
}

// Pure: each Claude row with the watches it is waiting on.
export function applyWatches(rows: SessionRow[], watches: readonly Watch[]): SessionRow[] {
  const by = new Map<string, { id: string; label: string }[]>();
  for (const w of watches) by.set(w.sessionId, [...(by.get(w.sessionId) ?? []), { id: w.id, label: w.label }]);
  return rows.map((r) => (r.kind === 'claude' && by.has(r.sessionId) ? { ...r, watches: by.get(r.sessionId) } : r));
}

export const MAX_TITLE_LENGTH = 200;

export function sessionKey(kind: SessionKind, sessionId: string): string {
  return `${kind}:${sessionId}`;
}

// Pure: lay the user's archive flags and title overrides over the raw rows,
// newest first.
export function applySessionMeta(rows: readonly Omit<SessionRow, 'archived' | 'parentId' | 'group' | 'status'>[], meta: SessionMeta): SessionRow[] {
  const archived = new Set(meta.archived);
  return rows
    .map((r) => {
      const key = sessionKey(r.kind, r.sessionId);
      const parentId = meta.parents[key];
      const group = parentId ? meta.groups[key] : undefined;
      const status = meta.status[key];
      return { ...r, title: meta.titles[key] ?? r.title, archived: archived.has(key), ...(parentId ? { parentId } : {}), ...(group ? { group } : {}), ...(status ? { status } : {}) };
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

// Pure: the meta after archiving / unarchiving one session.
export function setArchived(meta: SessionMeta, key: string, archived: boolean): SessionMeta {
  const rest = meta.archived.filter((k) => k !== key);
  return { ...meta, archived: archived ? [...rest, key] : rest };
}

// Pure: the meta after forgetting a session altogether (it was deleted).
export function forgetSession(meta: SessionMeta, key: string): SessionMeta {
  const { [key]: _gone, ...titles } = meta.titles;
  // Its own link goes, and so do the links of its children: they stay, as
  // top-level sessions.
  const id = key.slice(key.indexOf(':') + 1);
  const parents = Object.fromEntries(Object.entries(meta.parents).filter(([k, v]) => k !== key && v !== id));
  return {
    archived: meta.archived.filter((k) => k !== key), titles, parents,
    agentSpawned: meta.agentSpawned.filter((k) => k in parents),
    groups: Object.fromEntries(Object.entries(meta.groups).filter(([k]) => k in parents)),
    status: Object.fromEntries(Object.entries(meta.status).filter(([k]) => k !== key)),
    ...(meta.moved ? { moved: Object.fromEntries(Object.entries(meta.moved).filter(([k]) => k !== key)) } : {}),
  };
}

export function cleanTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_LENGTH);
  return t || null;
}

async function claudeRows(project: Project): Promise<Omit<SessionRow, 'archived'>[]> {
  let list: Awaited<ReturnType<typeof listProjectSessions>> = [];
  try { list = await listProjectSessions(project.path); } catch {}
  return Promise.all(list.map(async (s) => {
    const live = liveBridge(s.sessionId);
    return {
      kind: 'claude' as const,
      sessionId: s.sessionId,
      projectId: project.id,
      title: s.summary?.trim() || s.sessionId.slice(0, 8),
      // The last message, not the file's mtime: resuming appends bookkeeping records.
      updatedAt: await claudeLastActivity(s.cwd || project.path, s.sessionId, s.lastModified),
      live,
      state: live === 'sdk' ? sdkLiveState(s.sessionId) : live === 'cli' ? cliLiveState(s.sessionId) : null,
      subagents: await countSubagents(s.cwd || project.path, s.sessionId),
      ...(s.worktree ? { worktree: s.worktree } : {}),
      ...(s.worktreeGone ? { worktreeGone: true } : {}),
      ...(live === 'sdk' ? sdkLiveDetail(s.sessionId) : {}),
    };
  }));
}

function devinRows(project: Project): Omit<SessionRow, 'archived'>[] {
  return listDevinSessionsInDb(project.path).map((s) => {
    const state = devinLiveState(s.sessionId);
    return {
      kind: 'devin' as const,
      sessionId: s.sessionId,
      projectId: project.id,
      title: s.title?.trim() || s.sessionId,
      updatedAt: s.updatedAt ? Date.parse(s.updatedAt) || 0 : 0,
      live: state ? ('devin' as const) : null,
      state,
    };
  });
}

async function rowsFor(project: Project): Promise<Omit<SessionRow, 'archived'>[]> {
  return [...(await claudeRows(project)), ...devinRows(project)];
}

function stopLive(kind: SessionKind, sessionId: string, uid: string, opts: { silent?: boolean } = {}): boolean {
  if (kind === 'devin') return stopDevinSession(sessionId, uid);
  // One of the two Claude bridges holds it, at most.
  return stopSdkSession(sessionId, uid, opts) || stopCliSession(sessionId, uid);
}

// Pure: every session under `sessionId` in the tree (children, their
// children, …), nearest first. A link cycle is walked once.
export function descendantIds(parents: Readonly<Record<string, string>>, kind: SessionKind, sessionId: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([sessionId]);
  for (let layer = [sessionId]; layer.length > 0;) {
    const next: string[] = [];
    for (const [k, v] of Object.entries(parents)) {
      const id = k.slice(k.indexOf(':') + 1);
      if (!k.startsWith(`${kind}:`) || !layer.includes(v) || seen.has(id)) continue;
      seen.add(id);
      next.push(id);
    }
    out.push(...next);
    layer = next;
  }
  return out;
}

export const MAX_BULK = 500;
type BulkItem = { projectId: string; kind: SessionKind; sessionId: string };

// Pure: why a bulk action leaves this session alone, or null when it goes
// ahead. Deleting skips a session that is at work or waiting for the user
// (stop it first — one stray tick must not end a running session) and Devin
// sessions, which are not ours to delete.
export function bulkVerdict(action: 'archive' | 'unarchive' | 'delete', row: Pick<SessionRow, 'kind' | 'state'> & { background?: number }): string | null {
  if (action !== 'delete') return null;
  if (row.kind === 'devin') return 'Devin sessions can only be archived';
  if (row.state === 'running' || row.state === 'awaiting') return 'it is running';
  if ((row.background ?? 0) > 0) return 'it has background work running';
  return null;
}

// Pure: why a session can't be moved out of No Project, or null when it can
// (model: server.MoveSession). `family`: its row and those of the sessions
// under it, which go along; `busy`: which of them are doing something.
export function moveRefusal(o: { from: string; to: Pick<Project, 'id' | 'archived'>; row: Pick<SessionRow, 'kind' | 'sessionId'>; parentId?: string; family: readonly { sessionId: string; worktree?: string }[]; busy: ReadonlySet<string> }): string | null {
  if (o.from !== NO_PROJECT_ID) return 'only a session in No Project can be moved';
  if (o.row.kind !== 'claude') return 'Devin sessions cannot be moved';
  if (o.to.id === NO_PROJECT_ID) return 'pick a project to move it to';
  if (o.to.archived) return 'that project is archived';
  if (o.parentId) return 'it is a child session: move the session it is under, and it goes along';
  if (o.family.some((r) => r.worktree)) return 'it or a session under it works in a git worktree';
  if (o.busy.has(o.row.sessionId)) return 'it is working: wait for it to finish, or stop it first';
  if (o.busy.size > 0) return 'a session under it is working: wait for it to finish, or stop it first';
  return null;
}

type Target = { projectId?: string; kind?: string; sessionId?: string; withChildren?: boolean };

export function registerSessionIndexRoutes(app: FastifyInstance) {
  // The session named by a mutating request, checked against the caller's own
  // project: nothing here acts on a session id taken on faith.
  async function resolveTarget(uid: string, body: Target | undefined) {
    const kind = body?.kind;
    const sessionId = body?.sessionId;
    if ((kind !== 'claude' && kind !== 'devin') || typeof sessionId !== 'string' || !sessionId) {
      throw Object.assign(new Error('kind and sessionId required'), { code: 400 });
    }
    const project = body?.projectId ? await getProject(uid, body.projectId) : null;
    if (!project) throw Object.assign(new Error('project not found'), { code: 404 });
    const rows = kind === 'claude' ? await claudeRows(project) : devinRows(project);
    const row = rows.find((r) => r.sessionId === sessionId);
    if (!row) throw Object.assign(new Error('session not found in this project'), { code: 404 });
    return { kind: kind as SessionKind, sessionId, project, row };
  }

  app.get<{ Querystring: { project?: string } }>('/api/sessions', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    let projects: Project[];
    if (!req.query.project || req.query.project === 'all') {
      projects = (await listProjects(uid)).filter((p) => !p.archived);
    } else {
      const p = await getProject(uid, req.query.project);
      if (!p) return reply.code(404).send({ error: 'project not found' });
      projects = [p];
    }
    const rows = (await Promise.all(projects.map(rowsFor))).flat();
    return { sessions: applyUnread(applyWatches(applySessionMeta(rows, await getSessionMeta(uid)), await watchesOf(uid)), unreadSessions(uid)) };
  });

  // Model: server.ArchiveSession — hide from the list; nothing is deleted.
  app.post<{ Body: Target & { archived?: boolean } }>('/api/sessions/archive', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    try {
      const t = await resolveTarget(uid, req.body);
      await putSessionMeta(uid, setArchived(await getSessionMeta(uid), sessionKey(t.kind, t.sessionId), req.body?.archived !== false));
      return { ok: true };
    } catch (e: any) {
      return reply.code(e.code ?? 500).send({ error: e.message });
    }
  });

  // Model: server.RenameSession. Claude: the session's own custom title (the
  // SDK writes it to the jsonl; open tabs pick it up). Devin: a display name
  // kept on our side — Devin's store is not ours to write.
  app.post<{ Body: Target & { title?: string } }>('/api/sessions/rename', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const title = cleanTitle(req.body?.title);
    if (!title) return reply.code(400).send({ error: 'title required' });
    try {
      const t = await resolveTarget(uid, req.body);
      if (t.kind === 'claude') {
        await renameSession(t.sessionId, title, { dir: await sessionLookupDir(t.project.path, t.sessionId) });
        userRenamedSdkSession(t.sessionId, title);
      } else {
        const meta = await getSessionMeta(uid);
        await putSessionMeta(uid, { ...meta, titles: { ...meta.titles, [sessionKey(t.kind, t.sessionId)]: title } });
      }
      return { ok: true, title };
    } catch (e: any) {
      return reply.code(e.code ?? 500).send({ error: e.message });
    }
  });

  // Model: server.StopSession — end the process a bridge holds for it.
  app.post<{ Body: Target }>('/api/sessions/stop', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    try {
      const t = await resolveTarget(uid, req.body);
      // "Stop with child sessions": the children go first and quietly, so
      // none of them reports to a parent that is about to stop too.
      let children = 0;
      if (req.body?.withChildren === true) {
        const meta = await getSessionMeta(uid);
        for (const id of descendantIds(meta.parents, t.kind, t.sessionId)) if (stopLive(t.kind, id, uid, { silent: true })) children++;
      }
      return { ok: true, stopped: stopLive(t.kind, t.sessionId, uid), children };
    } catch (e: any) {
      return reply.code(e.code ?? 500).send({ error: e.message });
    }
  });

  // Model: server.MoveSession — a session that began in No Project goes on in
  // a project, with the sessions under it. The conversation and its id stay;
  // the files it made in the No Project folder are not moved.
  app.post<{ Body: Target & { toProjectId?: string } }>('/api/sessions/move', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    try {
      const t = await resolveTarget(uid, req.body);
      const to = req.body?.toProjectId ? await getProject(uid, req.body.toProjectId) : null;
      if (!to) return reply.code(404).send({ error: 'project not found' });
      if (!await fs.stat(to.path).then((s) => s.isDirectory(), () => false)) return reply.code(400).send({ error: `${to.path} is not there` });
      const meta = await getSessionMeta(uid);
      const under = new Set(t.kind === 'claude' ? descendantIds(meta.parents, 'claude', t.sessionId) : []);
      const family = t.kind === 'claude' ? [t.row, ...(await claudeRows(t.project)).filter((r) => under.has(r.sessionId))] : [t.row];
      const ids = family.map((r) => r.sessionId);
      const busyNow = () => new Set(ids.filter((id) => sdkSessionBusy(id) || (cliLiveState(id) ?? 'idle') !== 'idle'));
      const parent = meta.parents[sessionKey(t.kind, t.sessionId)];
      const no = isMoving(ids) ? 'it is being moved already' : moveRefusal({ from: t.project.id, to, row: t.row, parentId: parent, family, busy: busyNow() });
      if (no) return reply.code(409).send({ error: no });
      await whileMoving(ids, async () => {
        const wasLive = ids.filter((id) => liveBridge(id));
        // One of the two Claude bridges holds it, at most.
        for (const id of wasLive) if (!stopSdkSession(id, uid, { silent: true, movedTo: to.name })) stopCliSession(id, uid);
        if (wasLive.length > 0 && !await transcriptsQuiet(ids, t.project.path)) throw Object.assign(new Error('it is still being written to: try again in a moment'), { code: 409 });
        if (ids.some((id) => liveBridge(id))) throw Object.assign(new Error('it could not be stopped: try again in a moment'), { code: 409 });
        await moveTranscripts(ids, t.project.path, to.path, async () => { await putSessionMeta(uid, rememberMoved(await getSessionMeta(uid), ids, to.id)); });
      });
      // It has moved: what only points at it must not make that fail.
      await moveWatches(uid, ids, { projectId: to.id, projectPath: to.path }).catch((e) => req.log.error(e));
      await moveAutomations(uid, ids, to.id).catch((e) => req.log.error(e));
      moveNotifications(uid, ids, t.project.id, to.id);
      return { ok: true, projectId: to.id, sessionIds: ids };
    } catch (e: any) {
      return reply.code(typeof e.code === 'number' ? e.code : 500).send({ error: e.message });
    }
  });

  // Remove one Claude session for good (the caller has checked it may go).
  async function deleteClaude(uid: string, project: Project, row: SessionRow | Omit<SessionRow, 'archived'>) {
    await deleteSession(row.sessionId, { dir: await sessionLookupDir(project.path, row.sessionId) });
    // For good: the kept text goes too.
    sessionLibrary()?.forget(row.sessionId);
    await putSessionMeta(uid, forgetSession(await getSessionMeta(uid), sessionKey('claude', row.sessionId)));
    await cancelWatches(uid, row.sessionId);
    forgetSdkSession(uid, row.sessionId);
    // Its worktree goes with it when nothing would be lost (no uncommitted
    // files, branch merged) and no other session lives there.
    let worktree: { name: string; removed: boolean; reason?: string } | undefined;
    if (row.worktree && !row.worktreeGone) {
      const shared = (await listProjectSessions(project.path).catch(() => [])).some((s) => s.worktree === row.worktree);
      worktree = { name: row.worktree, ...(shared ? { removed: false, reason: 'another session uses it' } : await removeWorktreeIfClean(project.path, row.worktree, project.extraPaths ?? [])) };
    }
    return worktree;
  }

  // Model: server.DeleteSession — Claude only: stop it, then remove its
  // transcript for good. Devin sessions live in Devin's own database; they
  // can be archived here but not deleted.
  app.post<{ Body: Target }>('/api/sessions/delete', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    try {
      const t = await resolveTarget(uid, req.body);
      if (t.kind !== 'claude') return reply.code(400).send({ error: 'Devin sessions cannot be deleted here — archive it instead' });
      if (t.row.live && !stopLive(t.kind, t.sessionId, uid)) {
        return reply.code(409).send({ error: 'session is running and could not be stopped' });
      }
      return { ok: true, worktree: await deleteClaude(uid, t.project, t.row) };
    } catch (e: any) {
      return reply.code(e.code ?? 500).send({ error: e.message });
    }
  });

  // Model: server.BulkSessions — archive, unarchive or delete many sessions
  // in one call (web.SessionList select mode). Each one is judged on its own
  // (bulkVerdict): what can't be done is skipped with its reason, the rest
  // goes ahead.
  app.post<{ Body: { action?: string; targets?: Target[] } }>('/api/sessions/bulk', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const action = req.body?.action;
    if (action !== 'archive' && action !== 'unarchive' && action !== 'delete') return reply.code(400).send({ error: 'action must be archive, unarchive or delete' });
    const targets = Array.isArray(req.body?.targets) ? req.body!.targets! : [];
    if (targets.length === 0 || targets.length > MAX_BULK) return reply.code(400).send({ error: `between 1 and ${MAX_BULK} sessions` });
    const done: BulkItem[] = [];
    const skipped: (BulkItem & { reason: string })[] = [];
    const rowsOf = new Map<string, { project: Project; rows: Omit<SessionRow, 'archived'>[] } | null>();
    const picked: { item: BulkItem; project: Project; row: Omit<SessionRow, 'archived'> }[] = [];
    const seen = new Set<string>();
    for (const t of targets) {
      const item: BulkItem = { projectId: String(t?.projectId ?? ''), kind: t?.kind === 'devin' ? 'devin' : 'claude', sessionId: String(t?.sessionId ?? '') };
      const key = `${item.projectId}|${sessionKey(item.kind, item.sessionId)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!rowsOf.has(item.projectId)) {
        const project = item.projectId ? await getProject(uid, item.projectId) : null;
        rowsOf.set(item.projectId, project ? { project, rows: await rowsFor(project) } : null);
      }
      const p = rowsOf.get(item.projectId);
      const row = p?.rows.find((r) => r.kind === item.kind && r.sessionId === item.sessionId);
      const no = (t?.kind !== 'claude' && t?.kind !== 'devin') || !p || !row ? 'not found' : bulkVerdict(action, row);
      if (no) skipped.push({ ...item, reason: no });
      else picked.push({ item, project: p!.project, row: row! });
    }
    if (action !== 'delete') {
      // One write for all of them.
      let meta = await getSessionMeta(uid);
      for (const { item } of picked) meta = setArchived(meta, sessionKey(item.kind, item.sessionId), action === 'archive');
      if (picked.length > 0) await putSessionMeta(uid, meta);
      done.push(...picked.map((x) => x.item));
    } else {
      for (const { item, project, row } of picked) {
        try {
          if (row.live && !stopLive('claude', item.sessionId, uid, { silent: true })) { skipped.push({ ...item, reason: 'could not be stopped' }); continue; }
          await deleteClaude(uid, project, row);
          done.push(item);
        } catch (e) { skipped.push({ ...item, reason: String((e as Error).message) }); }
      }
    }
    return { ok: true, done, skipped };
  });
}
