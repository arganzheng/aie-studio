import type { FastifyInstance, FastifyRequest } from 'fastify';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getUserId } from './auth.js';
import { addProject, getSettings, type Project } from './store.js';

// Model: server.GitHosts — pick repositories from a code host (GitHub,
// GitCode) for a project, like Antigravity's and Devin's "Add Resource →
// GitHub". The user connects their account on the host once through an
// OAuth app (web flow); the token is kept per user on this server. Chosen
// repositories are cloned under the clone folder (Settings.githubCloneDir,
// default ~/Code) — one already there is reused — and become one project:
// the first repository the primary folder, the rest its other folders
// (entity Project.extraPaths).
//
// What differs between hosts (URLs, the token exchange, listing
// repositories) is a GitHost; the flow, storage and clone jobs are shared.
// Each host has its own routes under /api/<host id>/.

export const CONFIG_DIR = process.env.REMOTE_IDE_CONFIG_DIR || path.join(os.homedir(), '.config', 'remote-ide');
const STATE_TTL_MS = 10 * 60_000;
const REPOS_TTL_MS = 60_000;
// Refresh an expiring token this long before it runs out.
const REFRESH_AHEAD_MS = 24 * 60 * 60_000;
export const DEFAULT_CLONE_DIR = '~/Code';

export type OAuthApp = { clientId: string; clientSecret: string };
// What a token exchange or refresh gives back.
export type Grant = { token: string; refreshToken?: string; expiresIn?: number; scope?: string };
type Token = { token: string; login: string; scope: string; connectedAt: number; refreshToken?: string; expiresAt?: number };

// A repository as a host lists it, already in our shape.
export type RemoteRepo = {
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  pushedAt: string | null;
};

export class HostAuthError extends Error {}

export type GitHost = {
  id: string;
  label: string;
  web: () => string;
  hostname: string;
  // Where the OAuth app's {"clientId", "clientSecret"} are kept, mode 600.
  oauthFile: string;
  authorizeUrl: (clientId: string, redirectUri: string, state: string) => string;
  exchange: (app: OAuthApp, code: string, redirectUri: string) => Promise<Grant>;
  // Hosts whose tokens expire.
  refresh?: (app: OAuthApp, refreshToken: string) => Promise<Grant>;
  login: (token: string) => Promise<string>;
  // Throws HostAuthError when the host no longer takes the token.
  listRepos: (token: string) => Promise<RemoteRepo[]>;
  // The user name git sends with the token (HTTP basic auth).
  gitUser: string;
  // Where the user manages what this app may see on the host, if anywhere.
  manageUrl: (clientId: string) => string | null;
};

export type RepoInfo = RemoteRepo & {
  // Where it would be cloned, and whether a clone of it is already there.
  dir: string;
  local: 'cloned' | 'conflict' | null;
};

export type CloneRepoState = {
  fullName: string;
  dir: string;
  state: 'queued' | 'cloning' | 'done' | 'reused' | 'error';
  progress?: string;
  error?: string;
};
export type CloneJob = {
  id: string;
  uid: string;
  host: string;
  state: 'running' | 'done' | 'error';
  repos: CloneRepoState[];
  project?: Project;
  error?: string;
  createdAt: number;
};

// ----- pure helpers ----------------------------------------------------------

const SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;
export function isFullName(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const parts = s.split('/');
  return parts.length === 2 && parts.every((p) => SEGMENT_RE.test(p) && p !== '.' && p !== '..');
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Pure: does a git remote URL point at <hostname>/<fullName>? https or ssh,
// with or without .git, case-insensitive.
export function remoteMatches(url: string, fullName: string, hostname: string): boolean {
  const h = escapeRe(hostname);
  const re = new RegExp(`^(?:https?://(?:[^@/]+@)?${h}/|git@${h}:|ssh://git@${h}/)([^/]+/[^/]+?)(?:\\.git)?/?$`, 'i');
  const m = re.exec(url.trim());
  return !!m && m[1].toLowerCase() === fullName.toLowerCase();
}

export function expandHome(p: string, home = os.homedir()): string {
  const t = p.trim();
  if (t === '~') return home;
  if (t.startsWith('~/')) return path.join(home, t.slice(2));
  return path.resolve(t);
}

// Pure: where each repository goes — <root>/<repo name>. Two chosen
// repositories with the same name would land in the same folder: refused.
export function planClones(root: string, fullNames: readonly string[]): { fullName: string; dir: string }[] {
  const seen = new Map<string, string>();
  return fullNames.map((fullName) => {
    const name = fullName.split('/')[1];
    const key = name.toLowerCase();
    const other = seen.get(key);
    if (other) throw new Error(`${other} and ${fullName} would both be cloned to ${path.join(root, name)}; add them to separate projects`);
    seen.set(key, fullName);
    return { fullName, dir: path.join(root, name) };
  });
}

// Pure: the URL a host's OAuth callback is reached at, as the browser sees
// it. AIE_PUBLIC_URL wins; else the (forwarded) host of the request.
export function callbackUrl(hostId: string, headers: Record<string, string | string[] | undefined>, publicUrl = process.env.AIE_PUBLIC_URL): string {
  const p = `/api/${hostId}/callback`;
  if (publicUrl) return `${publicUrl.replace(/\/+$/, '')}${p}`;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0].trim();
  const host = one(headers['x-forwarded-host']) || one(headers.host) || 'localhost';
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const proto = one(headers['x-forwarded-proto']) || (local ? 'http' : 'https');
  return `${proto}://${host}${p}`;
}

// Pure: a project's default name from its repositories, in the order picked,
// joined with "+" (like Antigravity): repository names when they share one
// owner, owner/name otherwise. One repository: its name.
export function defaultProjectName(fullNames: readonly string[]): string {
  const owners = new Set(fullNames.map((f) => f.split('/')[0].toLowerCase()));
  return fullNames.map((f) => (owners.size > 1 ? f : f.split('/')[1])).join('+');
}

// Pure: the last progress line git wrote ("Receiving objects:  45% (…)").
export function lastProgress(stderr: string): string | undefined {
  const parts = stderr.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1].slice(0, 160) : undefined;
}

// Pure: is a stored token due for a refresh?
export function needsRefresh(t: { expiresAt?: number }, now = Date.now()): boolean {
  return typeof t.expiresAt === 'number' && t.expiresAt - now < REFRESH_AHEAD_MS;
}

// ----- storage ---------------------------------------------------------------

async function readOAuthApp(host: GitHost): Promise<OAuthApp | null> {
  try {
    const j = JSON.parse(await fs.readFile(host.oauthFile, 'utf8'));
    if (typeof j?.clientId === 'string' && j.clientId && typeof j?.clientSecret === 'string' && j.clientSecret) return j;
  } catch {}
  return null;
}

const tokenFile = (host: GitHost, uid: string) => path.join(CONFIG_DIR, 'users', uid, `${host.id}.json`);

async function readToken(host: GitHost, uid: string): Promise<Token | null> {
  try {
    const j = JSON.parse(await fs.readFile(tokenFile(host, uid), 'utf8'));
    if (typeof j?.token === 'string' && j.token) return j;
  } catch {}
  return null;
}

async function writeToken(host: GitHost, uid: string, t: Token): Promise<void> {
  const file = tokenFile(host, uid);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${randomUUID()}`;
  await fs.writeFile(tmp, JSON.stringify(t), { mode: 0o600 });
  await fs.rename(tmp, file);
}

const repoCache = new Map<string, { at: number; repos: RemoteRepo[] }>();
const cacheKey = (host: GitHost, uid: string) => `${host.id}:${uid}`;

async function dropToken(host: GitHost, uid: string): Promise<void> {
  await fs.unlink(tokenFile(host, uid)).catch(() => {});
  repoCache.delete(cacheKey(host, uid));
}

const tokenFromGrant = (g: Grant, login: string, prev?: Token): Token => ({
  token: g.token,
  login,
  scope: g.scope ?? prev?.scope ?? '',
  connectedAt: prev?.connectedAt ?? Date.now(),
  ...(g.refreshToken ?? prev?.refreshToken ? { refreshToken: g.refreshToken ?? prev?.refreshToken } : {}),
  ...(g.expiresIn ? { expiresAt: Date.now() + g.expiresIn * 1000 } : {}),
});

// One refresh at a time per user and host: refresh tokens are single-use.
const refreshing = new Map<string, Promise<Token | null>>();

// The user's token, refreshed first when it is about to run out. null: not
// connected, or the connection is gone (expired and could not be renewed).
async function usableToken(host: GitHost, uid: string): Promise<Token | null> {
  const t = await readToken(host, uid);
  if (!t || !needsRefresh(t)) return t;
  const key = cacheKey(host, uid);
  let p = refreshing.get(key);
  if (!p) {
    p = (async () => {
      const app = await readOAuthApp(host);
      if (app && host.refresh && t.refreshToken) {
        try {
          const next = tokenFromGrant(await host.refresh(app, t.refreshToken), t.login, t);
          await writeToken(host, uid, next);
          return next;
        } catch {}
      }
      // Could not renew: still good until it actually runs out.
      if (t.expiresAt! > Date.now()) return t;
      await dropToken(host, uid);
      return null;
    })().finally(() => refreshing.delete(key));
    refreshing.set(key, p);
  }
  return p;
}

async function listRemoteRepos(host: GitHost, uid: string, token: string, fresh: boolean): Promise<RemoteRepo[]> {
  const key = cacheKey(host, uid);
  const hit = repoCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < REPOS_TTL_MS) return hit.repos;
  const repos = await host.listRepos(token);
  repoCache.set(key, { at: Date.now(), repos });
  return repos;
}

// ----- git -------------------------------------------------------------------

function run(cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; onErr?: (s: string) => void } = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; if (err.length > 64_000) err = err.slice(-32_000); opts.onErr?.(err); });
    p.on('error', (e) => resolve({ code: -1, out, err: err + String(e.message) }));
    p.on('close', (code) => resolve({ code: code ?? -1, out, err }));
  });
}

// What is at `dir`: nothing, a clone of `fullName` on `hostname`, or
// something else.
export async function localState(dir: string, fullName: string, hostname: string): Promise<'cloned' | 'conflict' | null> {
  const st = await fs.stat(dir).catch(() => null);
  if (!st) return null;
  if (!st.isDirectory()) return 'conflict';
  const r = await run('git', ['-C', dir, 'remote', 'get-url', 'origin']);
  return r.code === 0 && remoteMatches(r.out, fullName, hostname) ? 'cloned' : 'conflict';
}

// The token goes to git as an HTTP header through environment config, so it
// is neither on the command line (ps) nor written into .git/config.
function gitAuthEnv(host: GitHost, token: string): NodeJS.ProcessEnv {
  const basic = Buffer.from(`${host.gitUser}:${token}`).toString('base64');
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${host.web()}/.extraheader`,
    GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
  };
}

async function cloneRootOf(uid: string): Promise<string> {
  const s = await getSettings(uid);
  return expandHome(s.githubCloneDir?.trim() || DEFAULT_CLONE_DIR);
}

// ----- clone jobs ------------------------------------------------------------

const jobs = new Map<string, CloneJob>();
const JOB_TTL_MS = 60 * 60_000;

function pruneJobs() {
  const cut = Date.now() - JOB_TTL_MS;
  for (const [id, j] of jobs) if (j.state !== 'running' && j.createdAt < cut) jobs.delete(id);
}

async function runCloneJob(host: GitHost, job: CloneJob, token: string, name?: string) {
  try {
    for (const r of job.repos) {
      const local = await localState(r.dir, r.fullName, host.hostname);
      if (local === 'cloned') { r.state = 'reused'; continue; }
      if (local === 'conflict') throw Object.assign(new Error(`${r.dir} already exists and is not a clone of ${r.fullName}`), { repo: r });
      r.state = 'cloning';
      await fs.mkdir(path.dirname(r.dir), { recursive: true });
      const res = await run('git', ['clone', '--progress', `${host.web()}/${r.fullName}.git`, r.dir], {
        env: gitAuthEnv(host, token),
        onErr: (s) => { r.progress = lastProgress(s); },
      });
      if (res.code !== 0) throw Object.assign(new Error(`git clone ${r.fullName} failed: ${lastProgress(res.err) ?? `exit ${res.code}`}`), { repo: r });
      r.state = 'done';
      r.progress = undefined;
    }
    job.project = await addProject(job.uid, { paths: job.repos.map((r) => r.dir), name: name ?? defaultProjectName(job.repos.map((r) => r.fullName)) });
    job.state = 'done';
  } catch (e: any) {
    if (e?.repo) { e.repo.state = 'error'; e.repo.error = e.message; }
    job.state = 'error';
    job.error = String(e?.message ?? e);
  }
}

// ----- routes ----------------------------------------------------------------

const states = new Map<string, { uid: string; host: string; redirectUri: string; exp: number }>();

// Back to the app: ?<host id>=connected, or ?<host id>=error&reason=….
function redirectHome(reply: any, q: Record<string, string>) {
  return reply.redirect(`/?${new URLSearchParams(q)}`);
}

export function registerGitHostRoutes(app: FastifyInstance, host: GitHost) {
  const base = `/api/${host.id}`;
  const notSetUp = `${host.label} is not set up on this server`;
  const notConnected = `${host.label} is not connected`;

  // Model: web.RepoPicker — what the picker shows first.
  app.get(`${base}/status`, async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const oauth = await readOAuthApp(host);
    const t = await usableToken(host, uid);
    return {
      configured: !!oauth,
      connected: !!t,
      login: t?.login ?? null,
      cloneDir: await cloneRootOf(uid),
      // "Missing a repository?": where the user grants this app access to
      // more repositories, on hosts that have such a page.
      manageUrl: oauth ? host.manageUrl(oauth.clientId) : null,
    };
  });

  app.get(`${base}/connect`, async (req: FastifyRequest, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const oauth = await readOAuthApp(host);
    if (!oauth) return redirectHome(reply, { [host.id]: 'error', reason: notSetUp });
    const now = Date.now();
    for (const [k, v] of states) if (v.exp < now) states.delete(k);
    const state = randomBytes(24).toString('hex');
    const redirectUri = callbackUrl(host.id, req.headers);
    states.set(state, { uid, host: host.id, redirectUri, exp: now + STATE_TTL_MS });
    return reply.redirect(host.authorizeUrl(oauth.clientId, redirectUri, state));
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string; error_description?: string } }>(`${base}/callback`, async (req, reply) => {
    const { code, state, error, error_description } = req.query;
    const s = state ? states.get(state) : undefined;
    if (state && s?.host === host.id) states.delete(state);
    if (error) return redirectHome(reply, { [host.id]: 'error', reason: error_description || error });
    if (!s || s.host !== host.id || s.exp < Date.now() || !code) return redirectHome(reply, { [host.id]: 'error', reason: `The ${host.label} sign-in expired or was not started here; try again` });
    const oauth = await readOAuthApp(host);
    if (!oauth) return redirectHome(reply, { [host.id]: 'error', reason: notSetUp });
    try {
      const g = await host.exchange(oauth, code, s.redirectUri);
      const login = await host.login(g.token);
      await writeToken(host, s.uid, tokenFromGrant(g, login));
      repoCache.delete(cacheKey(host, s.uid));
      return redirectHome(reply, { [host.id]: 'connected' });
    } catch (e: any) {
      req.log.warn({ err: e?.message, host: host.id }, 'oauth exchange failed');
      return redirectHome(reply, { [host.id]: 'error', reason: `${host.label} sign-in failed: ${e?.message ?? e}` });
    }
  });

  app.post(`${base}/disconnect`, async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    await dropToken(host, uid);
    return { ok: true };
  });

  app.get<{ Querystring: { fresh?: string } }>(`${base}/repos`, async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const t = await usableToken(host, uid);
    if (!t) return reply.code(409).send({ error: notConnected, connected: false });
    let raw: RemoteRepo[];
    try { raw = await listRemoteRepos(host, uid, t.token, req.query.fresh === '1'); }
    catch (e: any) {
      if (e instanceof HostAuthError) { await dropToken(host, uid); return reply.code(409).send({ error: e.message, connected: false }); }
      return reply.code(502).send({ error: String(e?.message ?? e) });
    }
    const root = await cloneRootOf(uid);
    const repos: RepoInfo[] = await Promise.all(raw.filter((r) => isFullName(r.fullName)).map(async (r) => {
      const dir = path.join(root, r.fullName.split('/')[1]);
      return { ...r, dir, local: await localState(dir, r.fullName, host.hostname) };
    }));
    return { login: t.login, cloneDir: root, repos };
  });

  // Clone (or reuse) the chosen repositories, then add them as one project.
  // Runs in the background: the picker polls the job.
  app.post<{ Body: { repos?: unknown; name?: unknown } }>(`${base}/clone`, async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const t = await usableToken(host, uid);
    if (!t) return reply.code(409).send({ error: notConnected, connected: false });
    const list = req.body?.repos;
    if (!Array.isArray(list) || !list.length || !list.every(isFullName)) return reply.code(400).send({ error: 'repos must be a non-empty list of owner/name' });
    if (new Set(list.map((x) => x.toLowerCase())).size !== list.length) return reply.code(400).send({ error: 'a repository is listed twice' });
    let plan;
    try { plan = planClones(await cloneRootOf(uid), list); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
    pruneJobs();
    const job: CloneJob = { id: randomUUID(), uid, host: host.id, state: 'running', createdAt: Date.now(), repos: plan.map((p) => ({ ...p, state: 'queued' })) };
    jobs.set(job.id, job);
    const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : undefined;
    void runCloneJob(host, job, t.token, name);
    return publicJob(job);
  });

  app.get<{ Params: { id: string } }>(`${base}/clone/:id`, async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const job = jobs.get(req.params.id);
    if (!job || job.uid !== uid || job.host !== host.id) return reply.code(404).send({ error: 'no such clone job' });
    return publicJob(job);
  });
}

function publicJob(j: CloneJob) {
  const { uid: _uid, host: _host, ...rest } = j;
  return rest;
}

// Shared by hosts: fetch JSON from a host's API, 401 → HostAuthError.
export async function hostFetch(label: string, url: string, init: RequestInit): Promise<{ body: any; headers: Headers }> {
  const r = await fetch(url, init);
  if (r.status === 401) throw new HostAuthError(`${label} no longer accepts this connection; connect again`);
  if (!r.ok) throw new Error(`${label} ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { body: await r.json(), headers: r.headers };
}
