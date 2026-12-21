import type { FastifyInstance, FastifyRequest } from 'fastify';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { getUserId } from './auth.js';
import { addProject, getSettings, type Project } from './store.js';

// Model: server.GitHub — pick GitHub repositories for a project (like
// Antigravity's and Devin's "Add Resource → GitHub"). The user connects their
// GitHub account once through an OAuth App (web flow); the token is kept per
// user on this server. Chosen repositories are cloned under the clone folder
// (Settings.githubCloneDir, default ~/Code) — one already there is reused —
// and become one project: the first repository the primary folder, the rest
// its other folders (entity Project.extraPaths).

const CONFIG_DIR = process.env.REMOTE_IDE_CONFIG_DIR || path.join(os.homedir(), '.config', 'remote-ide');
// The OAuth App: {"clientId": "...", "clientSecret": "..."}, mode 600.
export const OAUTH_APP_FILE = path.join(CONFIG_DIR, 'github-oauth.json');
const GITHUB_WEB = () => process.env.AIE_GITHUB_WEB || 'https://github.com';
const GITHUB_API = () => process.env.AIE_GITHUB_API || 'https://api.github.com';
// What the token may do: list and clone private repositories (repo), and see
// the repositories of the organizations the user is in (read:org).
export const OAUTH_SCOPE = 'repo read:org';
const STATE_TTL_MS = 10 * 60_000;
const REPOS_TTL_MS = 60_000;
const MAX_REPO_PAGES = 10;
export const DEFAULT_CLONE_DIR = '~/Code';

type OAuthApp = { clientId: string; clientSecret: string };
type Token = { token: string; login: string; scope: string; connectedAt: number };

export type RepoInfo = {
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  description: string | null;
  defaultBranch: string;
  pushedAt: string | null;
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
  state: 'running' | 'done' | 'error';
  repos: CloneRepoState[];
  project?: Project;
  error?: string;
  createdAt: number;
};

// ----- pure helpers ----------------------------------------------------------

const FULL_NAME_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
export function isFullName(s: unknown): s is string {
  return typeof s === 'string' && FULL_NAME_RE.test(s) && !s.endsWith('/.') && !s.endsWith('/..');
}

// Pure: does a git remote URL point at github.com/<fullName>? https or ssh,
// with or without .git, case-insensitive as GitHub is.
export function remoteMatches(url: string, fullName: string): boolean {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(url.trim());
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

// Pure: the URL this server's OAuth callback is reached at, as the browser
// sees it. AIE_PUBLIC_URL wins; else the (forwarded) host of the request.
export function callbackUrl(headers: Record<string, string | string[] | undefined>, publicUrl = process.env.AIE_PUBLIC_URL): string {
  if (publicUrl) return `${publicUrl.replace(/\/+$/, '')}/api/github/callback`;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.split(',')[0].trim();
  const host = one(headers['x-forwarded-host']) || one(headers.host) || 'localhost';
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  const proto = one(headers['x-forwarded-proto']) || (local ? 'http' : 'https');
  return `${proto}://${host}/api/github/callback`;
}

export function authorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, scope: OAUTH_SCOPE, state, allow_signup: 'false' });
  return `${GITHUB_WEB()}/login/oauth/authorize?${q}`;
}

// Pure: the last progress line git wrote ("Receiving objects:  45% (…)").
export function lastProgress(stderr: string): string | undefined {
  const parts = stderr.split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean);
  return parts.length ? parts[parts.length - 1].slice(0, 160) : undefined;
}

// ----- storage ---------------------------------------------------------------

async function readOAuthApp(): Promise<OAuthApp | null> {
  try {
    const j = JSON.parse(await fs.readFile(OAUTH_APP_FILE, 'utf8'));
    if (typeof j?.clientId === 'string' && j.clientId && typeof j?.clientSecret === 'string' && j.clientSecret) return j;
  } catch {}
  return null;
}

const tokenFile = (uid: string) => path.join(CONFIG_DIR, 'users', uid, 'github.json');

async function readToken(uid: string): Promise<Token | null> {
  try {
    const j = JSON.parse(await fs.readFile(tokenFile(uid), 'utf8'));
    if (typeof j?.token === 'string' && j.token) return j;
  } catch {}
  return null;
}

async function writeToken(uid: string, t: Token): Promise<void> {
  const file = tokenFile(uid);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid}.${randomUUID()}`;
  await fs.writeFile(tmp, JSON.stringify(t), { mode: 0o600 });
  await fs.rename(tmp, file);
}

async function dropToken(uid: string): Promise<void> {
  await fs.unlink(tokenFile(uid)).catch(() => {});
  repoCache.delete(uid);
}

// ----- GitHub API ------------------------------------------------------------

class GitHubAuthError extends Error {}

async function gh(token: string, pathAndQuery: string): Promise<{ body: any; link: string | null }> {
  const r = await fetch(`${GITHUB_API()}${pathAndQuery}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'aie-studio' },
  });
  if (r.status === 401) throw new GitHubAuthError('GitHub no longer accepts this connection; connect again');
  if (!r.ok) throw new Error(`GitHub ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return { body: await r.json(), link: r.headers.get('link') };
}

const repoCache = new Map<string, { at: number; repos: any[] }>();

async function listRemoteRepos(uid: string, token: string, fresh: boolean): Promise<any[]> {
  const hit = repoCache.get(uid);
  if (!fresh && hit && Date.now() - hit.at < REPOS_TTL_MS) return hit.repos;
  const all: any[] = [];
  for (let page = 1; page <= MAX_REPO_PAGES; page++) {
    const { body, link } = await gh(token, `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
    if (!Array.isArray(body)) break;
    all.push(...body);
    if (!link || !/rel="next"/.test(link)) break;
  }
  repoCache.set(uid, { at: Date.now(), repos: all });
  return all;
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

// What is at `dir`: nothing, a clone of `fullName`, or something else.
export async function localState(dir: string, fullName: string): Promise<'cloned' | 'conflict' | null> {
  const st = await fs.stat(dir).catch(() => null);
  if (!st) return null;
  if (!st.isDirectory()) return 'conflict';
  const r = await run('git', ['-C', dir, 'remote', 'get-url', 'origin']);
  return r.code === 0 && remoteMatches(r.out, fullName) ? 'cloned' : 'conflict';
}

// The token goes to git as an HTTP header through environment config, so it
// is neither on the command line (ps) nor written into .git/config.
function gitAuthEnv(token: string): NodeJS.ProcessEnv {
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${GITHUB_WEB()}/.extraheader`,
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

async function runCloneJob(job: CloneJob, token: string, name?: string) {
  try {
    for (const r of job.repos) {
      const local = await localState(r.dir, r.fullName);
      if (local === 'cloned') { r.state = 'reused'; continue; }
      if (local === 'conflict') throw Object.assign(new Error(`${r.dir} already exists and is not a clone of ${r.fullName}`), { repo: r });
      r.state = 'cloning';
      await fs.mkdir(path.dirname(r.dir), { recursive: true });
      const res = await run('git', ['clone', '--progress', `${GITHUB_WEB()}/${r.fullName}.git`, r.dir], {
        env: gitAuthEnv(token),
        onErr: (s) => { r.progress = lastProgress(s); },
      });
      if (res.code !== 0) throw Object.assign(new Error(`git clone ${r.fullName} failed: ${lastProgress(res.err) ?? `exit ${res.code}`}`), { repo: r });
      r.state = 'done';
      r.progress = undefined;
    }
    job.project = await addProject(job.uid, { paths: job.repos.map((r) => r.dir), name });
    job.state = 'done';
  } catch (e: any) {
    if (e?.repo) { e.repo.state = 'error'; e.repo.error = e.message; }
    job.state = 'error';
    job.error = String(e?.message ?? e);
  }
}

// ----- routes ----------------------------------------------------------------

const states = new Map<string, { uid: string; redirectUri: string; exp: number }>();

function redirectHome(reply: any, q: Record<string, string>) {
  return reply.redirect(`/?${new URLSearchParams(q)}`);
}

export function registerGitHubRoutes(app: FastifyInstance) {
  // Model: web.GitHubRepoPicker — what the picker shows first.
  app.get('/api/github/status', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const oauth = await readOAuthApp();
    const t = await readToken(uid);
    return {
      configured: !!oauth,
      connected: !!t,
      login: t?.login ?? null,
      cloneDir: await cloneRootOf(uid),
      // "Missing a repository?": the page where the user grants this app
      // access to an organization's repositories.
      manageUrl: oauth ? `${GITHUB_WEB()}/settings/connections/applications/${oauth.clientId}` : null,
    };
  });

  app.get('/api/github/connect', async (req: FastifyRequest, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const oauth = await readOAuthApp();
    if (!oauth) return redirectHome(reply, { github: 'error', reason: 'GitHub is not set up on this server' });
    const now = Date.now();
    for (const [k, v] of states) if (v.exp < now) states.delete(k);
    const state = randomBytes(24).toString('hex');
    const redirectUri = callbackUrl(req.headers);
    states.set(state, { uid, redirectUri, exp: now + STATE_TTL_MS });
    return reply.redirect(authorizeUrl(oauth.clientId, redirectUri, state));
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string; error_description?: string } }>('/api/github/callback', async (req, reply) => {
    const { code, state, error, error_description } = req.query;
    const s = state ? states.get(state) : undefined;
    if (state) states.delete(state);
    if (error) return redirectHome(reply, { github: 'error', reason: error_description || error });
    if (!s || s.exp < Date.now() || !code) return redirectHome(reply, { github: 'error', reason: 'The GitHub sign-in expired or was not started here; try again' });
    const oauth = await readOAuthApp();
    if (!oauth) return redirectHome(reply, { github: 'error', reason: 'GitHub is not set up on this server' });
    try {
      const r = await fetch(`${GITHUB_WEB()}/login/oauth/access_token`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'aie-studio' },
        body: JSON.stringify({ client_id: oauth.clientId, client_secret: oauth.clientSecret, code, redirect_uri: s.redirectUri }),
      });
      const j: any = await r.json().catch(() => ({}));
      if (!r.ok || !j.access_token) throw new Error(j.error_description || j.error || `HTTP ${r.status}`);
      const { body: user } = await gh(j.access_token, '/user');
      await writeToken(s.uid, { token: j.access_token, login: String(user?.login ?? ''), scope: String(j.scope ?? ''), connectedAt: Date.now() });
      repoCache.delete(s.uid);
      return redirectHome(reply, { github: 'connected' });
    } catch (e: any) {
      req.log.warn({ err: e?.message }, 'github oauth exchange failed');
      return redirectHome(reply, { github: 'error', reason: `GitHub sign-in failed: ${e?.message ?? e}` });
    }
  });

  app.post('/api/github/disconnect', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    await dropToken(uid);
    return { ok: true };
  });

  app.get<{ Querystring: { fresh?: string } }>('/api/github/repos', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const t = await readToken(uid);
    if (!t) return reply.code(409).send({ error: 'GitHub is not connected', connected: false });
    let raw: any[];
    try { raw = await listRemoteRepos(uid, t.token, req.query.fresh === '1'); }
    catch (e: any) {
      if (e instanceof GitHubAuthError) { await dropToken(uid); return reply.code(409).send({ error: e.message, connected: false }); }
      return reply.code(502).send({ error: String(e?.message ?? e) });
    }
    const root = await cloneRootOf(uid);
    const repos: RepoInfo[] = await Promise.all(raw.filter((r) => isFullName(r?.full_name)).map(async (r) => {
      const dir = path.join(root, String(r.name));
      return {
        fullName: r.full_name,
        name: r.name,
        owner: r.owner?.login ?? r.full_name.split('/')[0],
        private: !!r.private,
        description: r.description ?? null,
        defaultBranch: r.default_branch ?? 'main',
        pushedAt: r.pushed_at ?? null,
        dir,
        local: await localState(dir, r.full_name),
      };
    }));
    return { login: t.login, cloneDir: root, repos };
  });

  // Clone (or reuse) the chosen repositories, then add them as one project.
  // Runs in the background: the picker polls the job.
  app.post<{ Body: { repos?: unknown; name?: unknown } }>('/api/github/clone', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const t = await readToken(uid);
    if (!t) return reply.code(409).send({ error: 'GitHub is not connected', connected: false });
    const list = req.body?.repos;
    if (!Array.isArray(list) || !list.length || !list.every(isFullName)) return reply.code(400).send({ error: 'repos must be a non-empty list of owner/name' });
    if (new Set(list.map((x) => x.toLowerCase())).size !== list.length) return reply.code(400).send({ error: 'a repository is listed twice' });
    let plan;
    try { plan = planClones(await cloneRootOf(uid), list); }
    catch (e: any) { return reply.code(400).send({ error: e.message }); }
    pruneJobs();
    const job: CloneJob = { id: randomUUID(), uid, state: 'running', createdAt: Date.now(), repos: plan.map((p) => ({ ...p, state: 'queued' })) };
    jobs.set(job.id, job);
    const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : undefined;
    void runCloneJob(job, t.token, name);
    return publicJob(job);
  });

  app.get<{ Params: { id: string } }>('/api/github/clone/:id', async (req, reply) => {
    const uid = getUserId(req);
    if (!uid) return reply.code(401).send({ error: 'unauthorized' });
    const job = jobs.get(req.params.id);
    if (!job || job.uid !== uid) return reply.code(404).send({ error: 'no such clone job' });
    return publicJob(job);
  });
}

function publicJob(j: CloneJob) {
  const { uid: _uid, ...rest } = j;
  return rest;
}
