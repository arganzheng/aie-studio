import type { HistoryPage, HistoryStretch } from './lib/history';
import type { Project, Workspace, ProjectWorkspace, ResumableSession, ResumableSdkSession, ResumableDevinSession, Settings } from './types';
import type { SessionRow } from './lib/sessionList';
import type { ObservationResponse, WireRecord } from './lib/observe';
import type { InboxItem } from './lib/inbox';
import { parseShownPages, type ShownPage } from './lib/sidePanel';

export type AuthStatus = {
  required: boolean;
  authenticated: boolean;
  configured?: boolean;
  username?: string;
};

export async function getAuthStatus(): Promise<AuthStatus> {
  const r = await fetch('/api/auth/status', { credentials: 'include' });
  return r.json();
}

export async function login(username: string, password: string): Promise<boolean> {
  const r = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  return r.ok;
}

export async function logout(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
}

// Model: server.ListDir (auc-072).
export type FsEntry = { name: string; path: string; isDir: boolean; mime?: string };
export async function listDir(projectId: string, path: string): Promise<FsEntry[]> {
  const r = await fetch(
    `/api/fs/list?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}`,
  );
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  const j = await r.json();
  return j.items ?? [];
}

// Model: server.BrowseDirs — server-side folder picker for "Add project".
export type BrowseResult = { path: string; parent: string | null; home: string; dirs: string[] };
export async function browseDirs(path?: string): Promise<BrowseResult> {
  const r = await fetch(`/api/fs/browse?path=${encodeURIComponent(path ?? '')}`);
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

// Model: server.BrowseMakeDir — "+ New folder" in the server folder picker.
// `path` is absolute (or ~/…); one level only.
export async function makeServerDir(path: string): Promise<{ path: string }> {
  const r = await fetch('/api/fs/browse/mkdir', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

// Model: web.FileTree rule-411 / rule-412 → server.MoveEntry (auc-126).
// Rename and move share this: a rename is a move within the same parent.
export async function moveEntry(
  projectId: string,
  from: string,
  to: string,
): Promise<{ from: string; to: string }> {
  const r = await fetch('/api/fs/move', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: projectId, from, to }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

// Model: server.StatFile (auc-074).
export type FsStat = { path: string; size: number; isDir: boolean; mime: string; mtimeMs: number };
export async function statFile(projectId: string, path: string): Promise<FsStat> {
  const r = await fetch(
    `/api/fs/stat?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}`,
  );
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new ApiError(r.status, j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

// Model: server.ReadFile (auc-073) — text body.
export async function readFileText(projectId: string, path: string): Promise<string> {
  const r = await fetch(
    `/api/fs/file?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}`,
  );
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new ApiError(r.status, j.error || `HTTP ${r.status}`);
  }
  return r.text();
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

// Model: web.EditorPanel → server.WriteFile (auc-128). Pass baseMtimeMs to
// get a 409 when the file changed underneath; omit it to overwrite.
export async function writeFile(
  projectId: string,
  path: string,
  content: string,
  baseMtimeMs?: number,
): Promise<{ path: string; size: number; mtimeMs: number }> {
  const r = await fetch('/api/fs/file', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: projectId, path, content, baseMtimeMs }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new ApiError(r.status, j.error || `HTTP ${r.status}`, j);
  }
  return r.json();
}

// Model: web.FileTree rule-412 → server.MakeDir (auc-127).
// Model: web.FileTree rule-453 → server.UploadFile (auc-133). Raw bytes via
// XHR so the caller gets upload progress; fetch cannot report it.
export type FsUploadResult = { path: string; size: number; mtimeMs: number };
export function uploadFile(
  projectId: string,
  dir: string,
  file: File,
  // attach: a session attachment (server.SessionAttachments) — `dir` is
  // ignored and the returned path is absolute.
  opts: { overwrite?: boolean; attach?: boolean; onProgress?: (sent: number, total: number) => void } = {},
): Promise<FsUploadResult> {
  return new Promise((resolve, reject) => {
    const q = new URLSearchParams({ project: projectId, dir, name: file.name });
    if (opts.overwrite) q.set('overwrite', '1');
    if (opts.attach) q.set('attach', '1');
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/fs/upload?${q.toString()}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded, e.total);
    };
    xhr.onerror = () => reject(new ApiError(0, 'network error'));
    xhr.onload = () => {
      let j: any = {};
      try { j = JSON.parse(xhr.responseText); } catch { /* non-JSON error body */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(j);
      else reject(new ApiError(xhr.status, j.error || `HTTP ${xhr.status}`));
    };
    xhr.send(file);
  });
}

// Model: web.FileTree rule-459 → server.DeleteEntry (auc-134). Files and
// empty directories only; a non-empty directory comes back as a 409.
export async function deleteEntry(projectId: string, path: string): Promise<{ path: string }> {
  const r = await fetch(
    `/api/fs/entry?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}`,
    { method: 'DELETE' },
  );
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new ApiError(r.status, j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

export async function makeDir(projectId: string, path: string): Promise<{ path: string }> {
  const r = await fetch('/api/fs/mkdir', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ project: projectId, path }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

export async function listProjects(): Promise<Project[]> {
  const r = await fetch('/api/projects');
  return r.json();
}

// `paths`: a project of several folders, the first the primary.
export async function addProject(input: { path?: string; paths?: string[]; name?: string }): Promise<Project> {
  const r = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!r.ok) throw new Error((await r.json()).error || 'failed');
  return r.json();
}

// Model: web.ArchiveProject → server.UpdateProject.
export async function updateProject(id: string, patch: { archived?: boolean; name?: string; extraPaths?: string[] }): Promise<Project> {
  const r = await fetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

// Model: web.ReorderProjects → server.ReorderProjects. `ids` = full new order.
export async function reorderProjects(ids: string[]): Promise<Project[]> {
  const r = await fetch('/api/projects/order', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

export async function deleteProject(id: string): Promise<void> {
  await fetch(`/api/projects/${id}`, { method: 'DELETE' });
}

export async function getWorkspace(): Promise<Workspace> {
  const r = await fetch('/api/workspace');
  return r.json();
}

export async function putWorkspace(ws: Workspace): Promise<Workspace> {
  const r = await fetch('/api/workspace', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ws),
  });
  return r.json();
}

export async function putProjectWorkspace(
  projectId: string,
  pw: ProjectWorkspace,
): Promise<ProjectWorkspace> {
  const r = await fetch(`/api/workspace/projects/${encodeURIComponent(projectId)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(pw),
  });
  return r.json();
}

export async function listResumableSessions(projectId: string): Promise<ResumableSession[]> {
  const r = await fetch(`/api/projects/${projectId}/sessions`);
  const j = await r.json();
  return j.sessions ?? [];
}

// Model: server.ListSdkSessions / web.SdkSessionPicker.
export async function listSdkSessions(projectId: string): Promise<ResumableSdkSession[]> {
  const r = await fetch(`/api/projects/${projectId}/sdk-sessions`);
  if (!r.ok) return [];
  const data = await r.json();
  return Array.isArray(data?.sessions) ? data.sessions : [];
}

// Model: server.RenameSession / web.RenameSdkSession.
export async function renameSdkSession(projectId: string, sessionId: string, title: string): Promise<void> {
  const r = await fetch(`/api/projects/${projectId}/sdk-sessions/${sessionId}/rename`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title }),
  });
  if (!r.ok) {
    const body = await r.json().catch(() => ({}));
    throw new Error(body?.error ?? `HTTP ${r.status}`);
  }
}

export async function listDevinSessions(projectId: string): Promise<ResumableDevinSession[]> {
  const r = await fetch(`/api/projects/${projectId}/devin-sessions`);
  const j = await r.json();
  return j.sessions ?? [];
}

// Fetch a single Devin session's metadata (title, updatedAt) from the
// server, which reads Devin's own sessions.db. Returns null on 404.
export async function getDevinSession(
  projectId: string,
  slug: string,
): Promise<ResumableDevinSession | null> {
  const r = await fetch(
    `/api/projects/${projectId}/devin-sessions/${encodeURIComponent(slug)}`,
  );
  if (!r.ok) return null;
  return r.json();
}

export type AieSkill = { name: string; description: string; source: string };
export type AieAgent = { name: string; description: string; tools: string; source: string };
export type AieProjectMeta = {
  name: string;
  overviewSummary: string;
  hasTasks: boolean;
  hasLog: boolean;
  hasDesign: boolean;
};

export async function listAieSkills(projectId: string): Promise<AieSkill[]> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/aie/skills`);
  const j = await r.json();
  return j.skills ?? [];
}

export async function listAieAgents(projectId: string): Promise<AieAgent[]> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/aie/agents`);
  const j = await r.json();
  return j.agents ?? [];
}

export async function listAieProjects(projectId: string): Promise<AieProjectMeta[]> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/aie/projects`);
  const j = await r.json();
  return j.projects ?? [];
}

export async function getSettings(): Promise<Settings> {
  const r = await fetch('/api/settings');
  return r.json();
}

export async function putSettings(s: Settings): Promise<Settings> {
  const r = await fetch('/api/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(s),
  });
  return r.json();
}

export type ClaudeModel = {
  id: string;
  name: string;
  short_name?: string;
  description?: string;
  section: 'main' | 'overflow' | 'alias' | string;
  min_claude_code_version?: string;
  thinking: { type: 'effort' | 'none' | string; options: string[]; default: string | null };
};

export type ClaudeModelsResponse = {
  aliases: ClaudeModel[];
  models: ClaudeModel[];
  cliVersion: string | null;
  catalogVersion: number | null;
  catalogFetchedAt: number | null;
  fetchError: string | null;
  cliError: string | null;
};

export async function listClaudeModels(): Promise<ClaudeModelsResponse> {
  const r = await fetch('/api/models');
  return r.json();
}

export type DevinVersion = { version: string; current: boolean };
export async function listDevinVersions(): Promise<{ versions: DevinVersion[]; versionsDir: string }> {
  const r = await fetch('/api/devin/versions');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export type DevinQuota = { remainingPercent: number; resetAt: string | null };
export type DevinUsage =
  | {
      ok: true;
      planName: string | null;
      planEnd: string | null;
      daily: DevinQuota | null;
      weekly: DevinQuota | null;
      overageBalance: number | null;
      acu: { consumed: number; limit: number | null } | null;
      fetchedAt: string;
    }
  | { ok: false; error: string };

export async function getDevinUsage(refresh = false): Promise<DevinUsage> {
  const r = await fetch(`/api/devin/usage${refresh ? '?refresh=1' : ''}`);
  if (!r.ok && r.status !== 502) return { ok: false, error: `HTTP ${r.status}` };
  return r.json();
}

export type ClaudeQuotaWindow = { key: string; label: string; short: string; usedPercent: number; resetAt: string | null };
export type ClaudeUsage =
  | { ok: true; plan: string | null; windows: ClaudeQuotaWindow[]; fetchedAt: string }
  | { ok: false; error: string };

export async function getClaudeUsage(refresh = false): Promise<ClaudeUsage> {
  const r = await fetch(`/api/claude/usage${refresh ? '?refresh=1' : ''}`);
  if (!r.ok && r.status !== 502) return { ok: false, error: `HTTP ${r.status}` };
  return r.json();
}

// ─── AIE Test tab ────────────────────────────────────────────
export type AieTestCase = {
  slug: string;
  name: string;
  description: string;
  created: string;
  criteriaCount: number;
  source: string;
};
export type AieTestVerdict = 'passed' | 'failed' | 'skipped';
export type AieTestReportSummary = {
  file: string;
  timestamp: string;
  caseSlug: string;
  caseName: string;
  verdict: AieTestVerdict;
  severity: string | null;
  fixRound: number | null;
  durationMs: number | null;
  commitSha: string | null;
};
// Full report JSON as written by /aie-test (schema: .claude/skills/aie-test/SKILL.md §4.5).
export type AieTestReport = {
  case_slug: string;
  case_name: string;
  target?: string;
  target_root?: string;
  target_commit_sha?: string | null;
  timestamp: string;
  duration_ms?: number;
  prompt?: string;
  response?: string;
  criteria?: string[] | string;
  forbidden_reads?: string[] | null;
  judge_hints?: string | null;
  judge_verdict?: { passed: boolean; reasoning: string; severity: string } | null;
  skipped?: boolean;
  skip_reason?: string | null;
  fix_round?: number | null;
};

async function throwIfNotOk(r: Response): Promise<void> {
  if (r.ok) return;
  let msg = `${r.status}`;
  try {
    const j = await r.json();
    if (j?.error) msg = j.error;
  } catch {
    /* ignore */
  }
  throw new Error(msg);
}

export async function listAieTestCases(projectId: string): Promise<AieTestCase[]> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/aie/tests`);
  await throwIfNotOk(r);
  const j = await r.json();
  return j.cases ?? [];
}

export async function readAieTestCase(projectId: string, slug: string): Promise<string> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/aie/tests/${encodeURIComponent(slug)}`);
  await throwIfNotOk(r);
  const j = await r.json();
  return j.text ?? '';
}

export async function writeAieTestCase(
  projectId: string,
  slug: string,
  text: string,
  opts: { create?: boolean } = {},
): Promise<void> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/aie/tests/${encodeURIComponent(slug)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, create: !!opts.create }),
  });
  await throwIfNotOk(r);
}

export async function deleteAieTestCase(projectId: string, slug: string): Promise<void> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/aie/tests/${encodeURIComponent(slug)}`, {
    method: 'DELETE',
  });
  await throwIfNotOk(r);
}

export async function listAieTestReports(projectId: string): Promise<AieTestReportSummary[]> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/aie/test-reports`);
  await throwIfNotOk(r);
  const j = await r.json();
  return j.reports ?? [];
}

export async function readAieTestReport(projectId: string, file: string): Promise<AieTestReport> {
  const r = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/aie/test-reports/${encodeURIComponent(file)}`,
  );
  await throwIfNotOk(r);
  return r.json();
}

// Model: web.ObserveTab → server.AssembleObservation.
// GET /api/projects/:id/observe/:kind/:sid with If-None-Match: the server
// answers 304 while the transcript / subagents / wire files are unchanged, so
// the 3s poll costs a few stat() calls and no reassembly.
export type ObservationFetch =
  | { status: 'ok'; data: ObservationResponse }
  | { status: 'unchanged' }
  | { status: 'error'; code: number; message: string };

export async function getObservation(projectId: string, kind: string, sid: string, etag?: string | null): Promise<ObservationFetch> {
  const headers: Record<string, string> = {};
  if (etag) headers['If-None-Match'] = etag;
  const r = await fetch(
    `/api/projects/${encodeURIComponent(projectId)}/observe/${encodeURIComponent(kind)}/${encodeURIComponent(sid)}`,
    { headers },
  );
  if (r.status === 304) return { status: 'unchanged' };
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    return { status: 'error', code: r.status, message: j.error || `HTTP ${r.status}` };
  }
  return { status: 'ok', data: await r.json() };
}

// Model: web.ObserveTab → server.ServeWireRecord. One full wire record (request
// headers + body, response headers, every SSE event) by request_id or seq-<n>.
export function wireRecordUrl(projectId: string, sid: string, key: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/observe/session/${encodeURIComponent(sid)}/wire/${encodeURIComponent(key)}`;
}

export async function getWireRecord(projectId: string, sid: string, key: string): Promise<WireRecord> {
  const r = await fetch(wireRecordUrl(projectId, sid, key));
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return r.json();
}

// Model: web.SessionList → server.ListAllSessions and its mutations.
async function postSessionAction(action: string, body: unknown): Promise<any> {
  const r = await fetch(`/api/sessions/${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
type SessionTarget = Pick<SessionRow, 'projectId' | 'kind' | 'sessionId'>;
const target = (t: SessionTarget) => ({ projectId: t.projectId, kind: t.kind, sessionId: t.sessionId });

// `scope`: a project id, or 'all' for every (non-archived) project.
export async function listAllSessions(scope: string): Promise<SessionRow[]> {
  const r = await fetch(`/api/sessions?project=${encodeURIComponent(scope)}`);
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `HTTP ${r.status}`);
  }
  return (await r.json()).sessions ?? [];
}
export async function archiveSession(t: SessionTarget, archived: boolean): Promise<void> {
  await postSessionAction('archive', { ...target(t), archived });
}
// Model: server.MoveSession — out of No Project into a project. Returns every
// session that went (the ones under it go along).
export async function moveSessionTo(t: SessionTarget, toProjectId: string): Promise<string[]> {
  return (await postSessionAction('move', { ...target(t), toProjectId })).sessionIds;
}
export async function renameAnySession(t: SessionTarget, title: string): Promise<string> {
  return (await postSessionAction('rename', { ...target(t), title })).title;
}
// Model: server.BulkSessions — one action on many sessions; what could not
// be done comes back in `skipped` with its reason.
export async function bulkSessions(action: 'archive' | 'unarchive' | 'delete', targets: readonly SessionTarget[]): Promise<import('./lib/sessionList').BulkResult> {
  const r = await postSessionAction('bulk', { action, targets: targets.map(target) });
  return { done: r.done ?? [], skipped: r.skipped ?? [] };
}
// `withChildren`: also stop every child session under it (quietly — a
// stopped child then doesn't report to its parent).
export async function stopSession(t: SessionTarget, opts: { withChildren?: boolean } = {}): Promise<boolean> {
  const r = await postSessionAction('stop', { ...target(t), ...(opts.withChildren ? { withChildren: true } : {}) });
  return !!r.stopped || (r.children ?? 0) > 0;
}
// `worktree`: what became of the session's own git worktree, if it had one —
// removed only when nothing would be lost.
export async function deleteSessionForever(t: SessionTarget): Promise<{ worktree?: { name: string; removed: boolean; reason?: string } }> {
  return { worktree: (await postSessionAction('delete', target(t))).worktree };
}
// Model: server.CreateWorktree — a new git worktree (own branch) under the
// project, for a child session to work in.
export async function createWorktree(projectId: string, title: string): Promise<{ name: string; branch: string; path: string }> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/worktrees`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// Model: Claude Session.subagents (server/src/subagents.ts) — the child
// agents a Claude session spawned through its Agent tool.
export type SubagentStatus = 'running' | 'done' | 'failed' | 'stopped';
export type SubagentInfo = {
  agentId: string;
  parentAgentId: string | null;
  // 0 = spawned by the session itself; 1+ = by another subagent.
  depth: number;
  agentType: string;
  description: string;
  status: SubagentStatus;
  background: boolean;
  model: string | null;
  startedAt: number;
  updatedAt: number;
  totalTokens: number | null;
  toolUses: number | null;
  lastTool: string | null;
  canStop: boolean;
  // The session's Agent tool call that spawned it.
  toolUseId: string | null;
};
const subagentsUrl = (projectId: string, sessionId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/sdk-sessions/${encodeURIComponent(sessionId)}/subagents`;
// Model: web.History (server/src/session-library-service.ts).
export async function searchHistory(o: { q?: string; who: 'me' | 'all'; short?: boolean; project?: string; session?: string; before?: string; limit?: number }): Promise<HistoryPage> {
  const p = new URLSearchParams({ who: o.who });
  if (o.q?.trim()) p.set('q', o.q.trim());
  if (!o.short) p.set('short', '0');
  if (o.project) p.set('project', o.project);
  if (o.session) p.set('session', o.session);
  if (o.before) p.set('before', o.before);
  if (o.limit) p.set('limit', String(o.limit));
  return jsonOrThrow(await fetch(`/api/library/search?${p}`));
}
export async function readHistory(sessionId: string, o: { around: number } | { before: string } | { after: string }): Promise<HistoryStretch> {
  const p = new URLSearchParams(Object.entries(o).map(([k, v]) => [k, String(v)]));
  return jsonOrThrow(await fetch(`/api/library/sessions/${encodeURIComponent(sessionId)}?${p}`));
}
export async function historyText(id: number): Promise<string> {
  return (await jsonOrThrow(await fetch(`/api/library/messages/${id}`))).text;
}
export async function forgetHistory(sessionId: string): Promise<void> {
  await jsonOrThrow(await fetch('/api/library/forget', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId }) }));
}

async function jsonOrThrow(r: Response) {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
export async function listSubagents(projectId: string, sessionId: string): Promise<SubagentInfo[]> {
  return (await jsonOrThrow(await fetch(subagentsUrl(projectId, sessionId)))).subagents ?? [];
}
// `after`: how many events the caller already has (a poll fetches the tail).
export async function getSubagentTranscript(projectId: string, sessionId: string, agentId: string, after = 0): Promise<{ events: any[]; startIndex: number; total: number; info: SubagentInfo | null }> {
  return jsonOrThrow(await fetch(`${subagentsUrl(projectId, sessionId)}/${encodeURIComponent(agentId)}/transcript?after=${after}`));
}
export async function stopSubagent(projectId: string, sessionId: string, agentId: string): Promise<void> {
  await jsonOrThrow(await fetch(`${subagentsUrl(projectId, sessionId)}/${encodeURIComponent(agentId)}/stop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
}

// Model: server.SummarizeSession — a brief of a Claude session for a new
// session that has not seen it (web.NewChildSession). Takes a few seconds.
export async function summarizeSession(projectId: string, sessionId: string): Promise<{ summary: string; title: string }> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sdk-sessions/${encodeURIComponent(sessionId)}/summary`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// Model: web.NewChildSession "with compacted context" — fork the parent's whole
// conversation into a child and compact it there. Returns the child's id;
// the compaction is still running when this returns.
export async function forkChildSession(projectId: string, sessionId: string): Promise<{ sessionId: string; title: string }> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sdk-sessions/${encodeURIComponent(sessionId)}/fork-child`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// Model: web.TabContextMenu "Duplicate" — copy the conversation so far into a
// new session that goes its own way.
export async function duplicateSdkSession(projectId: string, sessionId: string): Promise<{ sessionId: string; title: string }> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/sdk-sessions/${encodeURIComponent(sessionId)}/duplicate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// Model: server.Inbox — the notification history.
export async function listNotifications(opts: { unread?: boolean; before?: number; limit?: number } = {}): Promise<{ items: InboxItem[]; unread: number }> {
  const q = new URLSearchParams();
  if (opts.unread) q.set('unread', '1');
  if (opts.before !== undefined) q.set('before', String(opts.before));
  if (opts.limit !== undefined) q.set('limit', String(opts.limit));
  return jsonOrThrow(await fetch(`/api/notifications?${q}`, { credentials: 'include' }));
}
export async function markNotificationsRead(target: { ids?: string[]; sessions?: Array<{ projectId: string; tabType: string; sessionId: string }>; all?: boolean }): Promise<void> {
  await jsonOrThrow(await fetch('/api/notifications/read', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target) }));
}
export async function deleteNotifications(target: { ids?: string[]; all?: boolean }): Promise<void> {
  await jsonOrThrow(await fetch('/api/notifications/delete', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(target) }));
}

// Model: web.ChangesView (server/src/changes.ts) — what a checkout changed
// since its branch left the main branch (scope 'base') or since HEAD.
export type DiffLine = { t: '+' | '-' | ' ' | '\\'; text: string; oldNo?: number; newNo?: number };
export type DiffHunk = { header: string; lines: DiffLine[] };
export type DiffFile = {
  path: string;
  oldPath?: string;
  status: 'added' | 'deleted' | 'modified' | 'renamed' | 'untracked';
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  truncated?: boolean;
  newLines?: number;
  // Session scopes: the checkout (its directory) and whether the session edited the file.
  repo?: string;
  touched?: boolean;
};
export type CheckoutSummary = {
  worktree: string | null;
  // One of the project's other folders (entity Project.extraPaths).
  folder?: string;
  branch: string;
  base: string | null;
  mergeBase: string | null;
  ahead: number;
  dirty: number;
};
// base / uncommitted: one checkout's git state. all / turn / seen: what the
// session changed (in every checkout it worked in) since it began, since the
// user's last message, since they last marked the changes seen.
export type BranchScope = 'base' | 'uncommitted';
export type SessionScope = 'all' | 'turn' | 'seen';
export type ChangesScope = BranchScope | SessionScope;
export type SessionPoints = { start: number | null; turn: number | null; seen: number | null };
export type SessionChangesResult = {
  session: true;
  scope: SessionScope;
  worktree: string | null;
  // No snapshot yet: the session has not been written to since this existed.
  none: boolean;
  points: SessionPoints;
  repos: Array<{ root: string; name: string; files: DiffFile[]; error?: string }>;
};
export type ChangesResult =
  | { git: false; worktree: string | null }
  | ({ git: true; scope: BranchScope; files: DiffFile[] } & CheckoutSummary);

// Which checkout: a worktree by name, else the one a session runs in, else the project.
// `folder`: one of the project's other folders (entity Project.extraPaths).
export async function fetchChanges(projectId: string, q: { worktree?: string | null; session?: string | null; folder?: string | null; scope: BranchScope }, signal?: AbortSignal): Promise<ChangesResult>;
export async function fetchChanges(projectId: string, q: { worktree?: string | null; session?: string | null; folder?: string | null; scope: SessionScope }, signal?: AbortSignal): Promise<SessionChangesResult>;
export async function fetchChanges(projectId: string, q: { worktree?: string | null; session?: string | null; folder?: string | null; scope: ChangesScope }, signal?: AbortSignal): Promise<ChangesResult | SessionChangesResult> {
  const p = new URLSearchParams({ scope: q.scope });
  if (q.folder) p.set('folder', q.folder);
  if (q.worktree) p.set('worktree', q.worktree);
  if (q.session) p.set('session', q.session);
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/changes?${p}`, { signal });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// Model: server.ListProjectFiles — every file of a checkout (same checkout
// choice as fetchChanges), as paths relative to it.
export async function listProjectFiles(projectId: string, q: { worktree?: string | null; session?: string | null } = {}): Promise<{ files: string[]; truncated: boolean }> {
  const p = new URLSearchParams();
  if (q.worktree) p.set('worktree', q.worktree);
  if (q.session) p.set('session', q.session);
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/files?${p}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return { files: Array.isArray(j.files) ? j.files : [], truncated: j.truncated === true };
}

// The new version of a changed file (same checkout choice as fetchChanges),
// to open the unchanged lines between hunks.
export async function fetchChangedFile(projectId: string, q: { worktree?: string | null; session?: string | null; folder?: string | null; path: string; repo?: string }): Promise<string> {
  const p = new URLSearchParams({ path: q.path });
  if (q.folder) p.set('folder', q.folder);
  if (q.repo) p.set('repo', q.repo);
  if (q.worktree) p.set('worktree', q.worktree);
  if (q.session) p.set('session', q.session);
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/changes/file?${p}`);
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); }
  return r.text();
}

// "Mark all changes as seen" for a session.
export async function markChangesSeen(projectId: string, session: string): Promise<void> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/changes/seen?session=${encodeURIComponent(session)}`, { method: 'POST' });
  if (!r.ok) { const j = await r.json().catch(() => ({})); throw new Error(j.error || `HTTP ${r.status}`); }
}

export async function fetchChangeTargets(projectId: string): Promise<{ git: boolean; targets: CheckoutSummary[] }> {
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/changes/targets`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// Model: web.ChangesView "pull request" (server/src/changes-pr.ts) — the pull
// request of the branch a checkout is on, and its CI checks.
export type PrCheckState = 'pass' | 'fail' | 'pending' | 'skipped';
export type PrCheck = { name: string; workflow: string; state: PrCheckState; url: string | null };
export type PrInfo = {
  number: number;
  title: string;
  url: string;
  state: 'open' | 'draft' | 'merged' | 'closed';
  review: 'approved' | 'changes-requested' | 'review-required' | '';
  mergeable: 'yes' | 'conflicts' | 'unknown';
  base: string;
  head: string;
  checks: PrCheck[];
};
export type PrStatus = { pr: PrInfo | null; branch?: string | null; unavailable?: string };

export async function fetchPrStatus(projectId: string, q: { worktree?: string | null; session?: string | null; folder?: string | null; fresh?: boolean }, signal?: AbortSignal): Promise<PrStatus> {
  const p = new URLSearchParams();
  if (q.folder) p.set('folder', q.folder);
  if (q.worktree) p.set('worktree', q.worktree);
  if (q.session) p.set('session', q.session);
  if (q.fresh) p.set('fresh', '1');
  const r = await fetch(`/api/projects/${encodeURIComponent(projectId)}/changes/pr?${p}`, { signal });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}

// Model: Automation (server/src/automations.ts).
export type ConditionKind = 'pr_merged' | 'pr_checks' | 'deployed';
export type AutomationTrigger =
  | { kind: 'schedule'; cron: string }
  | { kind: 'webhook'; token: string }
  | { kind: 'condition'; on: ConditionKind; repo?: string; pr?: number; commit?: string; timeoutHours: number; armedAt: number };
export type AutomationAction =
  | { kind: 'new-session'; projectId: string; model?: string; worktree?: boolean }
  | { kind: 'message'; projectId: string; sessionId: string };
export type Automation = {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  action: AutomationAction;
  prompt: string;
  createdAt: number;
  // From the server: the schedule in words, and when it runs next; a
  // condition in words, and what was seen of it last.
  schedule?: string | null;
  nextRunAt?: number | null;
  condition?: string | null;
  lastSeen?: string | null;
};
// A condition as the editor holds it (the PR as typed).
export type ConditionDraft = { kind: 'condition'; on: ConditionKind; ref: string; commit?: string; timeoutHours: number };
export type AutomationDraft = Omit<Automation, 'id' | 'createdAt' | 'trigger'> & { trigger: { kind: 'schedule'; cron: string } | { kind: 'webhook' } | ConditionDraft };
export type AutomationRun = {
  id: string; automationId: string; name: string; at: number; source: 'schedule' | 'webhook' | 'manual' | 'condition' | 'watch';
  ok: boolean; projectId: string; sessionId: string | null; error?: string;
};

async function automationJson(r: Response) {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const jsonInit = (method: string, body?: unknown): RequestInit => ({ method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
// Model: Session.watches — what sessions' agents are waiting on.
export type WatchItem = { id: string; sessionId: string; projectId: string; label: string; then: string; createdAt: number; deadline: number; lastSeen: string };
export async function cancelWatch(sessionId: string, id: string): Promise<void> {
  await automationJson(await fetch(`/api/watches/${encodeURIComponent(sessionId)}/${encodeURIComponent(id)}`, jsonInit('DELETE')));
}
export async function listAutomations(): Promise<{ automations: Automation[]; runs: AutomationRun[]; watches: WatchItem[] }> {
  return automationJson(await fetch('/api/automations'));
}
export async function saveAutomation(id: string | null, draft: AutomationDraft): Promise<Automation> {
  return automationJson(await fetch(id ? `/api/automations/${encodeURIComponent(id)}` : '/api/automations', jsonInit(id ? 'PUT' : 'POST', draft)));
}
export async function deleteAutomation(id: string): Promise<void> {
  await automationJson(await fetch(`/api/automations/${encodeURIComponent(id)}`, jsonInit('DELETE')));
}
export async function runAutomationNow(id: string): Promise<AutomationRun> {
  return automationJson(await fetch(`/api/automations/${encodeURIComponent(id)}/run`, jsonInit('POST', {})));
}
export async function rotateAutomationToken(id: string): Promise<Automation> {
  return automationJson(await fetch(`/api/automations/${encodeURIComponent(id)}/rotate-token`, jsonInit('POST', {})));
}

// Model: web.PreviewView (server/src/preview.ts) — dev servers listening on
// this machine; those started inside the project first.
// Only ports that serve a web page (the server probes them); title = its <title>.
export type ListeningPort = { port: number; pid: number; command: string; cwd: string | null; inProject: boolean; title?: string };
export async function fetchPreviewPorts(projectId: string): Promise<ListeningPort[]> {
  const r = await fetch(`/api/preview/ports?project=${encodeURIComponent(projectId)}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j.ports ?? [];
}
// Every session's pages from show_preview whose server is still up, by session id.
export async function fetchShownPages(): Promise<Record<string, ShownPage[]>> {
  const r = await fetch('/api/preview/shown');
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  if (!j.sessions || typeof j.sessions !== 'object') throw new Error('bad answer');
  return Object.fromEntries(Object.entries(j.sessions).map(([sid, pages]) => [sid, parseShownPages(pages)]));
}

// ----- Model: server.GitHosts — repositories from the user's code host account ----

// The code hosts a project can come from (server.GitHub, server.GitCode).
export type GitHostId = 'github' | 'gitcode';
export const GIT_HOSTS: { id: GitHostId; label: string }[] = [
  { id: 'github', label: 'GitHub' },
  { id: 'gitcode', label: 'GitCode' },
];

export type GitHostStatus = { configured: boolean; connected: boolean; login: string | null; cloneDir: string; manageUrl: string | null };
export type HostRepo = {
  fullName: string; name: string; owner: string; private: boolean; description: string | null;
  defaultBranch: string; pushedAt: string | null; dir: string; local: 'cloned' | 'conflict' | null;
};
export type HostCloneJob = {
  id: string; state: 'running' | 'done' | 'error'; error?: string; project?: Project;
  repos: { fullName: string; dir: string; state: 'queued' | 'cloning' | 'done' | 'reused' | 'error'; progress?: string; error?: string }[];
};

// Like jsonOrThrow, keeping the server's `connected: false` on the error.
async function hostJson<T>(r: Response): Promise<T> {
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `HTTP ${r.status}`), { connected: j.connected });
  return j as T;
}

export async function fetchHostStatus(host: GitHostId): Promise<GitHostStatus> {
  return hostJson(await fetch(`/api/${host}/status`));
}

export async function fetchHostRepos(host: GitHostId, fresh = false): Promise<{ login: string; cloneDir: string; repos: HostRepo[] }> {
  return hostJson(await fetch(`/api/${host}/repos${fresh ? '?fresh=1' : ''}`));
}

export async function disconnectHost(host: GitHostId): Promise<void> {
  await hostJson(await fetch(`/api/${host}/disconnect`, { method: 'POST' }));
}

export async function startHostClone(host: GitHostId, repos: string[], name?: string): Promise<HostCloneJob> {
  return hostJson(await fetch(`/api/${host}/clone`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repos, name }),
  }));
}

export async function fetchHostCloneJob(host: GitHostId, id: string): Promise<HostCloneJob> {
  return hostJson(await fetch(`/api/${host}/clone/${encodeURIComponent(id)}`));
}
